package com.primestream.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "LocalStreamProxy")
public class LocalStreamProxyPlugin extends Plugin {

    private ServerSocket serverSocket;
    private int proxyPort = 0;
    private ExecutorService pool;

    @Override
    public void load() {
        startServer();
    }

    @Override
    protected void handleOnDestroy() {
        stopServer();
    }

    @PluginMethod
    public void getProxyPort(PluginCall call) {
        if (proxyPort <= 0) {
            startServer();
        }
        JSObject ret = new JSObject();
        ret.put("port", proxyPort);
        call.resolve(ret);
    }

    private synchronized void startServer() {
        if (serverSocket != null && !serverSocket.isClosed()) {
            return;
        }
        try {
            serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
            proxyPort = serverSocket.getLocalPort();
            pool = Executors.newCachedThreadPool();
            Thread acceptThread = new Thread(() -> {
                while (serverSocket != null && !serverSocket.isClosed()) {
                    try {
                        Socket client = serverSocket.accept();
                        pool.submit(() -> handleClient(client));
                    } catch (Exception ignored) {
                        break;
                    }
                }
            }, "PrimeStream-LocalProxy");
            acceptThread.setDaemon(true);
            acceptThread.start();
        } catch (Exception ignored) {
            proxyPort = 0;
        }
    }

    private synchronized void stopServer() {
        try {
            if (serverSocket != null) {
                serverSocket.close();
            }
        } catch (Exception ignored) {
        }
        if (pool != null) {
            pool.shutdownNow();
        }
    }

    private void handleClient(Socket socket) {
        try (
            Socket s = socket;
            BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
            OutputStream out = s.getOutputStream()
        ) {
            String requestLine = in.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase();
            String pathAndQuery = parts[1];

            String rangeHeader = null;
            String line;
            while ((line = in.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    String name = line.substring(0, idx).trim();
                    if ("Range".equalsIgnoreCase(name)) {
                        rangeHeader = line.substring(idx + 1).trim();
                    }
                }
            }

            if ("OPTIONS".equals(method)) {
                String preflight = "HTTP/1.1 204 No Content\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                    + "Access-Control-Allow-Headers: *\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(preflight.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if (!pathAndQuery.startsWith("/proxy")) {
                writeSimpleResponse(out, 404, "Not found");
                return;
            }

            Map<String, String> query = parseQuery(pathAndQuery);
            String targetUrl = query.get("url");
            if (targetUrl == null || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
                writeSimpleResponse(out, 400, "Invalid url");
                return;
            }

            HttpURLConnection conn = null;
            InputStream bodyStream = null;
            try {
                conn = (HttpURLConnection) new URL(targetUrl).openConnection();
                conn.setRequestMethod("HEAD".equals(method) ? "HEAD" : "GET");
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(25000);

                String rawHeaders = query.get("headers");
                if (rawHeaders != null && !rawHeaders.isEmpty()) {
                    try {
                        JSONObject obj = new JSONObject(rawHeaders);
                        Iterator<String> keys = obj.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String lower = k.toLowerCase();
                            if ("host".equals(lower) || "content-length".equals(lower) || "connection".equals(lower)) {
                                continue;
                            }
                            String v = obj.optString(k, "");
                            if (!v.isEmpty()) {
                                conn.setRequestProperty(k, v);
                            }
                        }
                    } catch (Exception ignored) {
                    }
                }

                if (rangeHeader != null && !rangeHeader.isEmpty()) {
                    conn.setRequestProperty("Range", rangeHeader);
                }

                int status = conn.getResponseCode();
                String contentType = conn.getContentType();
                if (contentType == null || contentType.isEmpty()) {
                    contentType = "application/octet-stream";
                }
                URL finalUrl = conn.getURL();
                String lowerCt = contentType.toLowerCase();
                String lowerUrl = (finalUrl != null ? finalUrl.toString() : targetUrl).toLowerCase();
                boolean isExplicitPlaylist =
                    !"HEAD".equals(method) &&
                    status >= 200 &&
                    status < 300 &&
                    (lowerCt.contains("mpegurl") ||
                        lowerUrl.contains(".m3u8") ||
                        targetUrl.toLowerCase().contains(".m3u8"));
                long contentLen = conn.getContentLengthLong();
                boolean shouldSniffPlaylist =
                    !isExplicitPlaylist &&
                    !"HEAD".equals(method) &&
                    status >= 200 &&
                    status < 300 &&
                    status != 206 &&
                    !lowerCt.startsWith("video/") &&
                    !lowerCt.startsWith("audio/") &&
                    (contentLen < 0 || contentLen <= 4 * 1024 * 1024);

                if (isExplicitPlaylist) {
                    bodyStream = conn.getInputStream();
                    byte[] rawBytes = readBoundedBytes(bodyStream, 4 * 1024 * 1024);
                    String text = new String(rawBytes, StandardCharsets.UTF_8);
                    boolean isM3u = text.contains("#EXTM3U");
                    byte[] outBytes = isM3u
                        ? rewriteM3u8(text, finalUrl != null ? finalUrl : new URL(targetUrl), rawHeaders)
                            .getBytes(StandardCharsets.UTF_8)
                        : rawBytes;
                    String outCt = isM3u
                        ? "application/vnd.apple.mpegurl; charset=utf-8"
                        : contentType;

                    StringBuilder respHead = new StringBuilder();
                    respHead.append("HTTP/1.1 ").append(status).append(" OK\r\n");
                    respHead.append("Content-Type: ").append(outCt).append("\r\n");
                    respHead.append("Content-Length: ").append(outBytes.length).append("\r\n");
                    respHead.append("Access-Control-Allow-Origin: *\r\n");
                    respHead.append("Access-Control-Expose-Headers: *\r\n");
                    respHead.append("Cache-Control: no-cache\r\n");
                    respHead.append("Connection: close\r\n\r\n");
                    out.write(respHead.toString().getBytes(StandardCharsets.US_ASCII));
                    out.write(outBytes);
                    out.flush();
                    return;
                }

                if (shouldSniffPlaylist) {
                    bodyStream = conn.getInputStream();
                    PushbackInputStream pbis = new PushbackInputStream(bodyStream, 512);
                    byte[] peek = new byte[512];
                    int readPeek = 0;
                    while (readPeek < peek.length) {
                        int n = pbis.read(peek, readPeek, peek.length - readPeek);
                        if (n < 0) break;
                        readPeek += n;
                    }
                    if (readPeek > 0) {
                        pbis.unread(peek, 0, readPeek);
                        String headStr = new String(peek, 0, readPeek, StandardCharsets.UTF_8)
                            .replace("\uFEFF", "")
                            .trim();
                        if (headStr.startsWith("#EXTM3U")) {
                            byte[] rawBytes = readBoundedBytes(pbis, 4 * 1024 * 1024);
                            String text = new String(rawBytes, StandardCharsets.UTF_8);
                            byte[] outBytes = rewriteM3u8(
                                text,
                                finalUrl != null ? finalUrl : new URL(targetUrl),
                                rawHeaders
                            ).getBytes(StandardCharsets.UTF_8);

                            StringBuilder respHead = new StringBuilder();
                            respHead.append("HTTP/1.1 ").append(status).append(" OK\r\n");
                            respHead.append("Content-Type: application/vnd.apple.mpegurl; charset=utf-8\r\n");
                            respHead.append("Content-Length: ").append(outBytes.length).append("\r\n");
                            respHead.append("Access-Control-Allow-Origin: *\r\n");
                            respHead.append("Access-Control-Expose-Headers: *\r\n");
                            respHead.append("Cache-Control: no-cache\r\n");
                            respHead.append("Connection: close\r\n\r\n");
                            out.write(respHead.toString().getBytes(StandardCharsets.US_ASCII));
                            out.write(outBytes);
                            out.flush();
                            return;
                        }
                    }
                    bodyStream = pbis;
                }

                StringBuilder respHead = new StringBuilder();
                respHead.append("HTTP/1.1 ").append(status).append(" OK\r\n");
                respHead.append("Content-Type: ").append(contentType).append("\r\n");
                respHead.append("Access-Control-Allow-Origin: *\r\n");
                respHead.append("Access-Control-Expose-Headers: *\r\n");
                respHead.append("Connection: close\r\n");

                boolean hasAcceptRanges = false;
                for (String hName : new String[] { "Content-Length", "Content-Range", "Accept-Ranges" }) {
                    String hVal = conn.getHeaderField(hName);
                    if (hVal != null && !hVal.isEmpty()) {
                        if ("Accept-Ranges".equalsIgnoreCase(hName)) {
                            hasAcceptRanges = true;
                        }
                        respHead.append(hName).append(": ").append(hVal).append("\r\n");
                    }
                }
                if (!hasAcceptRanges) {
                    respHead.append("Accept-Ranges: bytes\r\n");
                }
                respHead.append("\r\n");
                out.write(respHead.toString().getBytes(StandardCharsets.US_ASCII));

                if (!"HEAD".equals(method)) {
                    if (bodyStream == null) {
                        bodyStream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    }
                    if (bodyStream != null) {
                        byte[] buf = new byte[65536];
                        int read;
                        while ((read = bodyStream.read(buf)) != -1) {
                            out.write(buf, 0, read);
                        }
                    }
                }
                out.flush();
            } finally {
                if (bodyStream != null) {
                    try {
                        bodyStream.close();
                    } catch (Exception ignored) {
                    }
                }
                if (conn != null) {
                    conn.disconnect();
                }
            }
        } catch (Exception ignored) {
        }
    }

    private byte[] readBoundedBytes(InputStream in, int maxBytes) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int total = 0;
        int read;
        while ((read = in.read(buf)) != -1) {
            total += read;
            if (total > maxBytes) {
                baos.write(buf, 0, read - (total - maxBytes));
                break;
            }
            baos.write(buf, 0, read);
        }
        return baos.toByteArray();
    }

    private String buildProxyUrl(String targetUrl, String rawHeaders) {
        try {
            StringBuilder sb = new StringBuilder();
            sb.append("http://127.0.0.1:").append(proxyPort)
                .append("/proxy?url=").append(URLEncoder.encode(targetUrl, "UTF-8"));
            if (rawHeaders != null && !rawHeaders.isEmpty()) {
                sb.append("&headers=").append(URLEncoder.encode(rawHeaders, "UTF-8"));
            }
            return sb.toString();
        } catch (Exception ignored) {
            return targetUrl;
        }
    }

    private String rewriteUriAttributes(String line, URL baseUrl, String rawHeaders) {
        StringBuilder out = new StringBuilder(line.length() + 64);
        int pos = 0;
        while (true) {
            int idx = line.indexOf("URI=\"", pos);
            if (idx < 0) {
                out.append(line.substring(pos));
                break;
            }
            out.append(line, pos, idx + 5);
            int endQuote = line.indexOf('"', idx + 5);
            if (endQuote < 0) {
                out.append(line.substring(idx + 5));
                break;
            }
            String rawUri = line.substring(idx + 5, endQuote);
            String absUrl = rawUri;
            try {
                absUrl = new URL(baseUrl, rawUri).toString();
            } catch (Exception ignored) {
            }
            out.append(buildProxyUrl(absUrl, rawHeaders)).append('"');
            pos = endQuote + 1;
        }
        return out.toString();
    }

    private String rewriteM3u8(String playlist, URL baseUrl, String rawHeaders) {
        String[] lines = playlist.split("\\r?\\n", -1);
        StringBuilder out = new StringBuilder(playlist.length() + 512);
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                out.append(line);
            } else if (trimmed.startsWith("#")) {
                if (trimmed.contains("URI=\"")) {
                    out.append(rewriteUriAttributes(line, baseUrl, rawHeaders));
                } else {
                    out.append(line);
                }
            } else {
                String absUrl = trimmed;
                try {
                    absUrl = new URL(baseUrl, trimmed).toString();
                } catch (Exception ignored) {
                }
                out.append(buildProxyUrl(absUrl, rawHeaders));
            }
            if (i + 1 < lines.length) {
                out.append('\n');
            }
        }
        return out.toString();
    }

    private void writeSimpleResponse(OutputStream out, int code, String msg) {
        try {
            String resp = "HTTP/1.1 " + code + " Error\r\n"
                + "Content-Type: text/plain\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Connection: close\r\n\r\n"
                + msg;
            out.write(resp.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Exception ignored) {
        }
    }

    private Map<String, String> parseQuery(String pathAndQuery) {
        Map<String, String> map = new HashMap<>();
        int qIdx = pathAndQuery.indexOf('?');
        if (qIdx < 0 || qIdx + 1 >= pathAndQuery.length()) return map;
        String qs = pathAndQuery.substring(qIdx + 1);
        for (String pair : qs.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                try {
                    String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                    String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                    map.put(k, v);
                } catch (Exception ignored) {
                }
            }
        }
        return map;
    }
}
