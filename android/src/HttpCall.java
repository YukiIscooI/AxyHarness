package app.axyharness.mobile;

import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.Consumer;

final class HttpCall {
    private volatile boolean cancelled;
    private volatile HttpURLConnection active;

    void cancel() {
        cancelled = true;
        HttpURLConnection c = active;
        if (c != null) c.disconnect();
    }
    private void check() throws IOException {
        if (cancelled || Thread.currentThread().isInterrupted()) throw new IOException("Cancelled");
    }

    private static URL endpoint(String value) throws Exception {
        URI uri = new URI(value);
        String host = uri.getHost();
        boolean loopback = "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host) || "[::1]".equals(host) || "10.0.2.2".equals(host);
        if (host == null || uri.getRawUserInfo() != null || uri.getRawFragment() != null ||
            !("https".equalsIgnoreCase(uri.getScheme()) || (loopback && "http".equalsIgnoreCase(uri.getScheme()))))
            throw new IOException("Use HTTPS or a local HTTP endpoint, without embedded credentials.");
        return uri.toURL();
    }

    JSONObject run(JSONObject args, Consumer<String> chunk) throws Exception {
        check();
        HttpURLConnection c = (HttpURLConnection) endpoint(args.getString("url")).openConnection();
        active = c;
        try {
            check();
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(180000);
            String method = args.getString("method").toUpperCase(Locale.ROOT);
            c.setRequestMethod(method);
            JSONObject headers = args.getJSONObject("headers");
            for (Iterator<String> keys = headers.keys(); keys.hasNext(); ) {
                String key = keys.next(), value = headers.getString(key);
                if (key.indexOf('\r') >= 0 || key.indexOf('\n') >= 0 || value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0)
                    throw new IOException("Invalid header.");
                if (!key.equalsIgnoreCase("Host") && !key.equalsIgnoreCase("Transfer-Encoding") && !key.equalsIgnoreCase("Content-Length"))
                    c.setRequestProperty(key, value);
            }
            if (!args.isNull("body")) {
                if (method.equals("GET") || method.equals("HEAD")) throw new IOException("Unexpected request body.");
                byte[] body = args.getString("body").getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = c.getOutputStream()) { out.write(body); }
            }
            check();
            int status = c.getResponseCode();
            JSONObject responseHeaders = new JSONObject();
            for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                if (e.getKey() != null) responseHeaders.put(e.getKey().toLowerCase(Locale.ROOT), String.join(", ", e.getValue()));
            }
            boolean streaming = args.optBoolean("stream") && status >= 200 && status < 300;
            StringBuilder body = new StringBuilder();
            InputStream stream = status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (stream != null) {
                try (Reader input = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
                    char[] chars = new char[8192];
                    int n;
                    while ((n = input.read(chars)) != -1) {
                        check();
                        if (streaming) chunk.accept(new String(chars, 0, n));
                        else {
                            if (body.length() + n > 16 * 1024 * 1024) throw new IOException("HTTP response too large.");
                            body.append(chars, 0, n);
                        }
                    }
                }
            }
            check();
            return new JSONObject().put("status", status).put("body", body.toString()).put("headers", responseHeaders);
        } finally {
            active = null;
            c.disconnect();
        }
    }
}
