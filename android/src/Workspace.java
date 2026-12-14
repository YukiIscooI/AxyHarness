package app.axyharness.mobile;

import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.webkit.MimeTypeMap;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** All document IDs come from the picker or child queries, never from a UI path. */
final class Workspace {
    private final ContentResolver resolver;
    private final SharedPreferences roots;
    private static final String[] COLUMNS = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
        Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE};
    private static final int LIMIT = 8 * 1024 * 1024;
    private static final Set<String> SKIP = new HashSet<>(Arrays.asList("node_modules", "vendor", "target", "dist",
        "build", "out", "bin", "obj", "coverage", "venv", "__pycache__", "secrets", "credentials", "id_rsa",
        "id_ed25519", "id_dsa", "id_ecdsa", "local.properties", "desktop.ini", "thumbs.db"));
    Workspace(Context context) {
        resolver = context.getContentResolver();
        roots = context.getSharedPreferences("trees", Context.MODE_PRIVATE);
    }

    private static final class Entry {
        final String id, name;
        final boolean directory;
        final long size;
        Entry(Cursor c) {
            id = c.getString(0); name = c.getString(1);
            directory = Document.MIME_TYPE_DIR.equals(c.getString(2));
            size = c.getLong(3);
        }
    }

    JSONObject remember(Intent intent) throws Exception {
        Uri tree = intent.getData();
        if (tree == null || !DocumentsContract.isTreeUri(tree) || !"content".equals(tree.getScheme()))
            throw new IOException("Select a document tree.");
        int flags = intent.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        resolver.takePersistableUriPermission(tree, flags);
        Uri root = doc(tree, DocumentsContract.getTreeDocumentId(tree));
        try (Cursor c = resolver.query(root, COLUMNS, null, null, null)) {
            if (c == null || !c.moveToFirst()) throw new IOException("Cannot open selected folder.");
            Entry folder = new Entry(c);
            if (!folder.directory) throw new IOException("Not a folder.");
            if (!roots.edit().putBoolean(tree.toString(), true).commit()) throw new IOException("Cannot save workspace.");
            return new JSONObject().put("root", tree.toString()).put("name", folder.name);
        }
    }

    private Uri granted(String root, boolean writing) throws IOException {
        if (roots.getBoolean(root, false)) {
            for (UriPermission p : resolver.getPersistedUriPermissions()) {
                if (root.equals(p.getUri().toString()) && p.isReadPermission() && (!writing || p.isWritePermission())) return p.getUri();
            }
        }
        throw new IOException("Folder access unavailable. Select the folder again.");
    }

    private static boolean allowed(String name) {
        if (name == null || name.trim().isEmpty() || !name.equals(name.trim()) || name.startsWith(".") || name.endsWith(".") ||
            name.indexOf('/') >= 0 || name.indexOf('\\') >= 0 || name.indexOf(':') >= 0 || name.indexOf('\0') >= 0) return false;
        String n = name.toLowerCase(Locale.ROOT);
        return !SKIP.contains(n) && !n.equals("google-services.json") && !n.equals("netrc")
            && !n.matches(".*%(00|25|2e|2f|5c).*") && !n.matches(".*[\\p{Cntrl}].*")
            && !n.matches(".*\\.(env|pem|key|p12|pfx|jks|keystore|kdbx|ppk|der|crt|apk|aab|zip|jar|class|exe|dll|so|gz|7z|mp4|mov|webm|mp3|woff2?|ttf|png|jpe?g|gif|webp|pdf|db|sqlite3?)$")
            && !n.matches("(credentials?|secrets?|service[-_]?account|client[-_]?secret|private[-_]?key|id_(rsa|dsa|ecdsa|ed25519))([._-].*)?");
    }

    static String mime(String name) {
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return type == null ? "application/octet-stream" : type;
    }

    private static Uri doc(Uri tree, String id) { return DocumentsContract.buildDocumentUriUsingTree(tree, id); }
    private List<Entry> children(Uri tree, String parent) throws IOException {
        Uri uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        List<Entry> list = new ArrayList<>();
        try (Cursor c = resolver.query(uri, COLUMNS, null, null, null)) {
            if (c == null) throw new IOException("Cannot list folder.");
            while (c.moveToNext()) {
                Entry item = new Entry(c);
                if (allowed(item.name)) list.add(item);
                if (list.size() > 50000) throw new IOException("Folder too large.");
            }
        }
        return list;
    }

    private void collect(Uri tree, String parent, String prefix, List<String> files, Set<String> seen, int depth) throws IOException {
        if (!seen.add(parent)) return;
        if (depth > 64 || seen.size() > 10000) throw new IOException("Select a smaller workspace.");
        for (Entry e : children(tree, parent)) {
            if (e.directory) collect(tree, e.id, prefix + e.name + "/", files, seen, depth + 1);
            else if (e.size <= LIMIT) files.add(prefix + e.name);
            if (files.size() > 50000) throw new IOException("Select a smaller workspace.");
        }
    }

    private Uri resolve(Uri tree, String path, boolean create) throws Exception {
        String[] parts = path.split("/", -1);
        if (parts.length > 65) throw new IOException("Path too deep.");
        for (String part : parts) if (!allowed(part)) throw new IOException("Invalid or excluded workspace path.");
        String current = DocumentsContract.getTreeDocumentId(tree);
        for (int i = 0; i < parts.length; i++) {
            boolean directory = i < parts.length - 1;
            Entry found = null;
            for (Entry e : children(tree, current)) {
                if (!parts[i].equals(e.name)) continue;
                if (found != null) throw new IOException("Ambiguous file name.");
                found = e;
            }
            if (found == null && create) {
                Uri added = DocumentsContract.createDocument(resolver, doc(tree, current), directory ? Document.MIME_TYPE_DIR : mime(parts[i]), parts[i]);
                if (added == null) throw new IOException("Cannot create document.");
                current = DocumentsContract.getDocumentId(added);
            } else {
                if (found == null) throw new FileNotFoundException("File not found");
                if (found.directory != directory) throw new IOException("Invalid file or directory.");
                current = found.id;
            }
        }
        return doc(tree, current);
    }

    Object perform(String op, JSONObject args) throws Exception {
        Uri tree = granted(args.getString("root"), op.equals("write") || op.equals("delete"));
        if (op.equals("files")) {
            List<String> paths = new ArrayList<>();
            collect(tree, DocumentsContract.getTreeDocumentId(tree), "", paths, new HashSet<>(), 0);
            Collections.sort(paths);
            return new JSONArray(paths);
        }
        Uri file = resolve(tree, args.getString("path"), op.equals("write"));
        if (op.equals("read")) {
            try (InputStream in = resolver.openInputStream(file)) {
                if (in == null) throw new IOException("Cannot open file.");
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int count;
                while ((count = in.read(buf)) != -1) {
                    if (bytes.size() + count > LIMIT) throw new IOException("File exceeds 8 MiB.");
                    bytes.write(buf, 0, count);
                }
                return bytes.toString("UTF-8");
            }
        }
        if (op.equals("write")) return write(file, args.getString("content"));
        if (!op.equals("delete") || !DocumentsContract.deleteDocument(resolver, file)) throw new IOException("Cannot delete file.");
        return true;
    }

    boolean write(Uri file, String content) throws IOException {
        try (OutputStream out = resolver.openOutputStream(file, "wt")) {
            if (out == null) throw new IOException("Cannot open file for writing.");
            out.write(content.getBytes(StandardCharsets.UTF_8));
        }
        return true;
    }
}
