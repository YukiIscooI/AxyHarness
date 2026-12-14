package app.axyharness.mobile;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import android.widget.FrameLayout;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String PAGE = ORIGIN + "/index.html";
    private static final String CHANNEL = "activity";
    private static final int PICK = 1, SAVE = 2, VOICE = 3, ATTACH = 4, NOTIFY = 5;
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private final ExecutorService network = Executors.newFixedThreadPool(6);
    private final ExecutorService cancellation = Executors.newSingleThreadExecutor();
    private final Map<String, HttpCall> calls = new ConcurrentHashMap<>();
    private final AtomicBoolean served = new AtomicBoolean();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final String token = nonce();
    private final String cspNonce = nonce();
    private WebView view;
    private Workspace workspace;
    private Vault vault;
    private volatile boolean closed;
    private boolean ready;
    private String shared, pendingId, exportText, notifyId;
    private JSONObject notification;
    private ValueCallback<Uri[]> attachments;

    private static String nonce() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.NO_WRAP | Base64.URL_SAFE);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        workspace = new Workspace(this);
        vault = new Vault(this);
        FrameLayout host = new FrameLayout(this);
        host.setBackgroundColor(Color.rgb(9, 9, 11));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            host.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        view = new WebView(this);
        host.addView(view, new FrameLayout.LayoutParams(-1, -1));
        setContentView(host);
        view.setBackgroundColor(Color.rgb(9, 9, 11));
        WebSettings settings = view.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setSupportMultipleWindows(true);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return resource(r); }
            @Override public void onPageFinished(WebView v, String url) {
                if (PAGE.equals(url)) { ready = true; deliverShare(); }
            }
        });
        // Default WebChromeClient implements native alert/confirm/prompt dialogs.
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (attachments != null || pendingId != null) { result.onReceiveValue(null); return true; }
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                attachments = result;
                try { startActivityForResult(pick, ATTACH); }
                catch (ActivityNotFoundException ex) { attachments = null; result.onReceiveValue(null); }
                return true;
            }
        });
        view.addJavascriptInterface(new NativePort(), "_axyPort");
        receiveShare(getIntent());
        view.loadUrl(PAGE);
    }

    private static WebResourceResponse denied() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse resource(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!"GET".equals(request.getMethod()) || !"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getEncodedAuthority())) return denied();
        String path = uri.getPath();
        if (path == null || !path.matches("/[a-zA-Z0-9_./@-]+") || path.contains("..")) return denied();
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("X-Frame-Options", "DENY");
        headers.put("Content-Security-Policy", "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'; " +
            "frame-src 'self' about:; script-src 'self' 'nonce-" + cspNonce + "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src blob: data:; worker-src blob:; connect-src 'none'");
        try {
            String mime;
            InputStream data;
            if (request.isForMainFrame()) {
                if (!PAGE.equals(uri.toString()) || !served.compareAndSet(false, true)) return denied();
                StringBuilder html = new StringBuilder();
                try (Reader r = new InputStreamReader(getAssets().open("index.html"), StandardCharsets.UTF_8)) {
                    char[] buffer = new char[8192]; int n;
                    while ((n = r.read(buffer)) != -1) html.append(buffer, 0, n);
                }
                // The nonce is only delivered to this single main-frame document. No asset, iframe,
                // fetch, or subsequent navigation can request the bootstrap or recover it from the DOM.
                String bootstrap = "<script nonce=\"" + cspNonce + "\">(()=>{document.currentScript.remove();const key='" + token + "',p=window._axyPort;" +
                    "Object.defineProperty(window,'axy',{value:Object.freeze({postMessage:data=>p.send(key,data)})});})();</script>";
                int head = html.indexOf("<head>");
                html.insert(head < 0 ? 0 : head + 6, bootstrap);
                data = new ByteArrayInputStream(html.toString().getBytes(StandardCharsets.UTF_8));
                mime = "text/html";
            } else {
                if (!path.startsWith("/assets/")) return denied();
                String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
                switch (ext) {
                    case "js": case "mjs": mime = "application/javascript"; break;
                    case "css": mime = "text/css"; break;
                    case "woff2": case "woff": case "ttf": mime = "font/" + ext; break;
                    case "svg": mime = "image/svg+xml"; break;
                    case "png": case "gif": case "webp": case "jpeg": mime = "image/" + ext; break;
                    case "jpg": mime = "image/jpeg"; break;
                    default: return denied();
                }
                data = getAssets().open(path.substring(1));
            }
            return new WebResourceResponse(mime, mime.startsWith("text/") || mime.contains("javascript") ? "UTF-8" : null, 200, "OK", headers, data);
        } catch (IOException ex) { return denied(); }
    }

    public final class NativePort {
        @JavascriptInterface public void send(String proof, String payload) {
            if (closed || !token.equals(proof) || payload == null) return;
            String id = null;
            try {
                JSONObject message = new JSONObject(payload);
                id = message.getString("id");
                dispatch(id, message.getString("op"), message.getJSONObject("args"));
            } catch (Exception e) { if (id != null) error(id, e); }
        }
    }

    private static String quote(String value) {
        return JSONObject.quote(value).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }
    private void script(String code) {
        if (!closed) main.post(() -> {
            if (!closed && PAGE.equals(view.getUrl())) view.evaluateJavascript(code, null);
        });
    }
    private void reply(String id, String key, Object value) {
        try {
            JSONObject result = new JSONObject().put("id", id).put(key, value == null ? JSONObject.NULL : value);
            script("window.__axy(JSON.parse(" + quote(result.toString()) + "))");
        } catch (JSONException invalid) { throw new IllegalArgumentException(invalid); }
    }
    private void done(String id, Object result) { reply(id, "result", result); }
    private void error(String id, Exception ex) {
        String text = ex.getMessage();
        reply(id, "error", text == null || text.isEmpty() ? ex.getClass().getSimpleName() : text);
    }
    private void work(String id, Callable<Object> task) {
        files.execute(() -> {
            try { done(id, task.call()); } catch (Exception e) { error(id, e); }
        });
    }
    private void dispatch(String id, String op, JSONObject args) throws Exception {
        switch (op) {
            case "secretGet": work(id, () -> vault.get(args.getString("key"))); break;
            case "secretSet": work(id, () -> vault.put(args.getString("key"), args.isNull("value") ? null : args.getString("value"))); break;
            case "files": case "read": case "write": case "delete": work(id, () -> workspace.perform(op, args)); break;
            case "request": {
                HttpCall call = new HttpCall();
                if (calls.putIfAbsent(id, call) != null) throw new IOException("Duplicate request ID.");
                network.execute(() -> {
                    try { done(id, call.run(args, chunk -> reply(id, "chunk", chunk))); }
                    catch (Exception e) { error(id, e); }
                    finally { calls.remove(id); }
                });
                break;
            }
            case "cancel": {
                HttpCall call = calls.get(args.getString("id"));
                if (call != null) cancellation.execute(call::cancel);
                done(id, true);
                break;
            }
            default: main.post(() -> {
                if (closed) return;
                try { device(id, op, args); } catch (Exception e) { error(id, e); }
            });
        }
    }

    private void device(String id, String op, JSONObject args) throws Exception {
        if (op.equals("haptic")) { done(id, view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)); return; }
        if (op.equals("notify")) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                if (notifyId != null) throw new IOException("Notification permission pending.");
                notifyId = id; notification = args;
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY);
            } else done(id, postNotification(args));
            return;
        }
        if (pendingId != null || attachments != null) throw new IOException("Another picker is open.");
        Intent intent;
        int code;
        switch (op) {
            case "pick":
                code = PICK;
                intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION |
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                break;
            case "saveAs":
                code = SAVE;
                intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(Workspace.mime(args.getString("name")))
                    .putExtra(Intent.EXTRA_TITLE, args.getString("name"));
                exportText = args.getString("content");
                break;
            case "dictate":
                code = VOICE;
                intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                break;
            default: throw new IOException("Unknown operation.");
        }
        try { startActivityForResult(intent, code); pendingId = id; }
        catch (ActivityNotFoundException e) { exportText = null; throw new IOException("No compatible app installed."); }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        boolean ok = result == RESULT_OK && data != null;
        if (code == ATTACH) {
            if (attachments == null) return;
            List<Uri> values = new ArrayList<>();
            if (ok) {
                ClipData clip = data.getClipData();
                if (clip == null) values.add(data.getData());
                else for (int i = 0; i < clip.getItemCount(); i++) values.add(clip.getItemAt(i).getUri());
            }
            values.removeIf(uri -> uri == null || !"content".equals(uri.getScheme()));
            ValueCallback<Uri[]> callback = attachments;
            attachments = null;
            callback.onReceiveValue(values.isEmpty() ? null : values.toArray(new Uri[0]));
            return;
        }
        String id = pendingId, content = exportText;
        pendingId = null; exportText = null;
        if (id == null) return;
        if (code == VOICE) {
            ArrayList<String> items = ok ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            done(id, items == null || items.isEmpty() ? "" : items.get(0));
        } else if (!ok || data.getData() == null) {
            done(id, code == PICK ? null : Boolean.FALSE);
        } else if (code == PICK) work(id, () -> workspace.remember(data));
        else if (code == SAVE) work(id, () -> {
            if (!"content".equals(data.getData().getScheme())) throw new IOException("Invalid document.");
            return workspace.write(data.getData(), content);
        });
    }

    private boolean postNotification(JSONObject args) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "AxyHarness activity", NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        manager.notify(1, new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.notification).setAutoCancel(true)
            .setContentIntent(open).setContentTitle(args.optString("title", "AxyHarness")).setContentText(args.optString("body")).build());
        return true;
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == NOTIFY && notifyId != null) {
            done(notifyId, results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && postNotification(notification));
            notifyId = null; notification = null;
        }
    }
    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); receiveShare(intent); }
    private void receiveShare(Intent intent) {
        if (!Intent.ACTION_SEND.equals(intent.getAction()) || !"text/plain".equals(intent.getType())) return;
        CharSequence value = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (value != null) { shared = value.toString(); deliverShare(); }
    }
    private void deliverShare() {
        if (ready && shared != null) {
            script("(text=>{if(typeof window.__sharedText==='function')window.__sharedText(text);else window.pendingShare=text})(" + quote(shared) + ")");
            shared = null;
        }
    }
    @Override protected void onDestroy() {
        closed = true;
        for (HttpCall call : calls.values()) cancellation.execute(call::cancel);
        network.shutdownNow(); files.shutdownNow(); cancellation.shutdown();
        main.removeCallbacksAndMessages(null);
        view.removeJavascriptInterface("_axyPort");
        ((ViewGroup)view.getParent()).removeView(view);
        view.destroy();
        super.onDestroy();
    }
}
