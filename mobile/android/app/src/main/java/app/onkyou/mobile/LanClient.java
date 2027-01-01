package app.onkyou.mobile;

import android.net.Uri;

import androidx.annotation.Nullable;

import org.json.JSONObject;

import java.io.EOFException;
import java.io.IOException;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.ConnectionPool;
import okhttp3.Dispatcher;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

final class LanClient {
    static final class HttpStatusException extends IOException {
        final int status;
        HttpStatusException(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static final class DiscoveryResult {
        final String host;
        final int port;
        DiscoveryResult(String host, int port) {
            this.host = host;
            this.port = port;
        }
    }

    private static final int DISCOVERY_PORT = 38272;
    private static final Pattern IPV4 = Pattern.compile("(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}");
    private static final Pattern FINGERPRINT = Pattern.compile("[0-9a-fA-F]{64}");
    private static final Pattern API_PATH = Pattern.compile(
            "/v1/(?:library|live-subtitles/status|power/(?:status|shutdown|cancel)"
            + "|playlists(?:/[A-Za-z0-9_-]{1,64}(?:/works(?:/[0-9a-fA-F]{24})?)?)?"
            + "|works/[A-Za-z0-9_-]+/(?:entries|cover|tracks/[A-Za-z0-9_-]+(?:/subtitles|/live-subtitles(?:/focus|\\?afterSeq=[0-9]{1,12})?)?"
            + "|videos/[A-Za-z0-9_-]+|images/[A-Za-z0-9_-]+(?:/thumb)?|subtitles/[A-Za-z0-9_-]+))");
    private static final Pattern MEDIA_STREAM_PATH = Pattern.compile("/v1/works/[A-Za-z0-9_-]+/"
            + "(?:tracks/[A-Za-z0-9_-]+|videos/[A-Za-z0-9_-]+(?:/smooth/"
            + "(?:(?:480p|720p|1080p|1080p60|1440p|2160p)/)?(?:index\\.m3u8|(?:0|[1-9][0-9]{0,4})\\.ts))?)");
    private final JSONObject pairing;
    private final OkHttpClient client;
    private final OkHttpClient mediaClient;
    private final OkHttpClient smoothClient;
    private final OkHttpClient noRetryClient;
    private final OkHttpClient powerClient;
    private final String baseUrl;

    LanClient(JSONObject pairing) throws Exception {
        this.pairing = pairing;
        String host = pairing.getString("host");
        int port = pairing.getInt("port");
        String fingerprint = pairing.getString("fingerprint");
        validateHost(host);
        if (port < 1 || port > 65535 || !FINGERPRINT.matcher(fingerprint).matches()) throw new IllegalArgumentException("Invalid pairing address");
        byte[] expected = hexBytes(fingerprint);
        X509TrustManager trust = new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("Client certificates are not supported");
            }
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                try {
                    if (chain == null || chain.length == 0) throw new CertificateException("Missing server certificate");
                    chain[0].checkValidity();
                    byte[] actual = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                    if (!MessageDigest.isEqual(expected, actual)) throw new CertificateException("Computer certificate fingerprint changed");
                } catch (CertificateException failure) { throw failure; }
                catch (Exception failure) { throw new CertificateException("Unable to verify computer identity", failure); }
            }
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{trust}, null);
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequests(64);
        dispatcher.setMaxRequestsPerHost(16);
        client = new OkHttpClient.Builder()
                .dispatcher(dispatcher)
                .connectionPool(new ConnectionPool(8, 45, TimeUnit.SECONDS))
                .protocols(Collections.singletonList(Protocol.HTTP_1_1))
                .sslSocketFactory(tls.getSocketFactory(), trust)
                .hostnameVerifier((hostname, session) -> {
                    if (hostname == null || !isPrivateOrLoopbackHost(hostname)) return false;
                    try {
                        Certificate[] certs = session.getPeerCertificates();
                        if (certs == null || certs.length == 0) return false;
                        byte[] actual = MessageDigest.getInstance("SHA-256").digest(certs[0].getEncoded());
                        return MessageDigest.isEqual(expected, actual);
                    } catch (Exception failure) {
                        return false;
                    }
                })
                .retryOnConnectionFailure(true)
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
        mediaClient = client.newBuilder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(8, TimeUnit.SECONDS)
                .build();
        // A cold request may probe for 10s and transcode for another 30s before the first byte.
        smoothClient = mediaClient.newBuilder().readTimeout(45, TimeUnit.SECONDS).build();
        noRetryClient = client.newBuilder().retryOnConnectionFailure(false).build();
        powerClient = noRetryClient.newBuilder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(12, TimeUnit.SECONDS)
                .writeTimeout(8, TimeUnit.SECONDS)
                .build();
        baseUrl = "https://" + host + ":" + port;
    }

    static JSONObject parseQr(String raw) throws Exception {
        Uri uri = Uri.parse(raw);
        if (!"onkyou".equals(uri.getScheme()) || !"pair".equals(uri.getHost())) throw new IllegalArgumentException("这不是音境配对二维码");
        String host = uri.getQueryParameter("host");
        String fingerprint = uri.getQueryParameter("fingerprint");
        String code = uri.getQueryParameter("code");
        String portValue = uri.getQueryParameter("port");
        validateHost(host);
        int port;
        try { port = Integer.parseInt(portValue); } catch (Exception ignored) { throw new IllegalArgumentException("二维码端口无效"); }
        if (port < 1 || port > 65535 || fingerprint == null || !FINGERPRINT.matcher(fingerprint).matches() || code == null || code.length() < 8 || code.length() > 256) {
            throw new IllegalArgumentException("二维码内容不完整");
        }
        JSONObject pairing = new JSONObject();
        pairing.put("host", host).put("port", port).put("fingerprint", fingerprint.toLowerCase(Locale.ROOT));
        pairing.put("code", code);
        return pairing;
    }

    static boolean validPath(String path) { return path != null && API_PATH.matcher(path).matches(); }

    static boolean validMediaStreamPath(String path) { return path != null && MEDIA_STREAM_PATH.matcher(path).matches(); }

    String mediaUrl(String path) {
        if (!validMediaStreamPath(path)) throw new IllegalArgumentException("Invalid media path");
        return baseUrl + path;
    }

    VideoQuality.Options videoQualities(VideoSource video) throws Exception {
        if (video == null || !"lan".equals(video.source)) throw new IllegalArgumentException("Invalid LAN video");
        Request.Builder request = new Request.Builder().header("Authorization", "Bearer " + token());
        try (Response response = mediaClient.newCall(request.url(baseUrl + "/v1/video-capabilities").build()).execute()) {
            if (response.isSuccessful()) {
                return VideoQuality.Options.parse(new JSONObject(response.peekBody(4096).string()));
            }
            if (response.code() != 404) return new VideoQuality.Options(VideoQuality.failure(response.code()));
        }
        // 1.0.28 supported one HLS rendition but did not advertise capabilities. Probe just the
        // playlist, leaving the player's original stream untouched on older or unavailable PCs.
        String path = "/v1/works/" + video.workId + "/videos/" + video.entryId + "/smooth/index.m3u8";
        try (Response response = client.newCall(request.url(mediaUrl(path)).build()).execute()) {
            return VideoQuality.Options.legacy(response.code(),
                    response.isSuccessful() && response.peekBody(7).string().equals("#EXTM3U"));
        }
    }

    String url(String path) {
        if (!validPath(path)) throw new IllegalArgumentException("Invalid library path");
        return baseUrl + path;
    }

    OkHttpClient mediaClient() { return mediaClient; }
    OkHttpClient smoothClient() { return smoothClient; }
    String token() { return pairing.optString("token", ""); }
    String fingerprint() { return pairing.optString("fingerprint", ""); }
    String deviceId() { return pairing.optString("deviceId", ""); }

    boolean sameIdentity(LanClient other) {
        return other != null
                && fingerprint().equals(other.fingerprint())
                && deviceId().equals(other.deviceId())
                && token().equals(other.token());
    }

    void evictConnections() {
        try { client.connectionPool().evictAll(); } catch (Exception ignored) {}
    }

    void close() {
        try { client.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
        evictConnections();
    }

    String pair(String code, String deviceName) throws Exception {
        JSONObject payload = new JSONObject().put("code", code).put("deviceName", deviceName);
        Request request = new Request.Builder().url(baseUrl + "/v1/pair")
                .post(RequestBody.create(payload.toString(), MediaType.get("application/json; charset=utf-8")))
                .build();
        try (Response response = noRetryClient.newCall(request).execute()) {
            if (!response.isSuccessful()) throw new IOException("配对码已失效，请重新在电脑上生成二维码（" + response.code() + "）");
            if (response.body() == null) throw new IOException("电脑未返回配对结果");
            return response.body().string();
        }
    }

    static boolean isVirtualInterfaceName(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.startsWith("tun") || lower.startsWith("tap") || lower.startsWith("ppp")
                || lower.startsWith("wg") || lower.startsWith("utun") || lower.contains("vpn")
                || lower.contains("docker") || lower.contains("veth") || lower.contains("virbr");
    }

    static String describeFailure(@Nullable Throwable error) {
        if (error == null) return "网络连接异常";
        Throwable cur = error;
        for (int depth = 0; cur != null && depth < 16; depth++, cur = cur.getCause()) {
            if (cur instanceof SocketTimeoutException) return "连接电脑超时";
            if (cur instanceof ConnectException) return "连接被拒绝或电脑未开启后台同步";
            if (cur instanceof NoRouteToHostException) return "局域网路由不可达";
            if (cur instanceof UnknownHostException) return "无法解析电脑地址";
            if (cur instanceof SSLException) return "电脑安全证书校验失败，请重新扫码配对";
            if (cur instanceof EOFException) return "网络连接被提前中断";
            if (cur instanceof SocketException) {
                String raw = cur.getMessage();
                if (raw != null && raw.toLowerCase(Locale.ROOT).contains("eperm")) return "后台网络被系统限制";
                return "网络连接中断";
            }
        }
        return "局域网通信失败（" + error.getClass().getSimpleName() + "）";
    }

    Response get(String path) throws IOException {
        return get(path, null);
    }

    Response get(String path, @Nullable String ifNoneMatch) throws IOException {
        if (!validPath(path)) throw new IllegalArgumentException("Invalid library path");
        Request.Builder builder = new Request.Builder().url(baseUrl + path)
                .header("Authorization", "Bearer " + token())
                .get();
        boolean conditional = false;
        if (ifNoneMatch != null && !ifNoneMatch.isEmpty() && ifNoneMatch.length() <= 128) {
            boolean safe = true;
            for (int i = 0; i < ifNoneMatch.length(); i++) {
                char c = ifNoneMatch.charAt(i);
                if (c < 0x20 || c >= 0x7f) { safe = false; break; }
            }
            if (safe) {
                builder.header("If-None-Match", ifNoneMatch);
                conditional = true;
            }
        }
        Response response = client.newCall(builder.build()).execute();
        if (conditional && response.code() == 304) {
            return response;
        }
        if (!response.isSuccessful()) {
            int status = response.code();
            response.close();
            throw new HttpStatusException(status, "电脑请求失败（" + status + "）");
        }
        return response;
    }

    Response requestJson(String method, String path, JSONObject body) throws IOException {
        if (!validPath(path)) throw new IllegalArgumentException("Invalid library path");
        RequestBody requestBody = body == null
                ? null
                : RequestBody.create(body.toString(), MediaType.get("application/json; charset=utf-8"));
        Request.Builder builder = new Request.Builder().url(baseUrl + path)
                .header("Authorization", "Bearer " + token());
        if ("POST".equals(method)) {
            builder.post(requestBody != null ? requestBody : RequestBody.create("", MediaType.get("application/json; charset=utf-8")));
        } else if ("PATCH".equals(method)) {
            builder.patch(requestBody != null ? requestBody : RequestBody.create("", MediaType.get("application/json; charset=utf-8")));
        } else if ("DELETE".equals(method)) {
            builder.delete(requestBody);
        } else {
            throw new IllegalArgumentException("Unsupported method: " + method);
        }
        OkHttpClient targetClient = path.startsWith("/v1/power/") ? powerClient : noRetryClient;
        Response response = targetClient.newCall(builder.build()).execute();
        if (!response.isSuccessful()) {
            int status = response.code();
            String message = "电脑请求失败（" + status + "）";
            try {
                if (response.body() != null) {
                    String errRaw = response.peekBody(4096).string();
                    String parsed = new JSONObject(errRaw).optString("error", "");
                    if (!parsed.isEmpty()) message = parsed;
                }
            } catch (Exception ignored) { }
            response.close();
            throw new HttpStatusException(status, message);
        }
        return response;
    }

    static DiscoveryResult discover(String expectedFingerprint) {
        if (expectedFingerprint == null || !FINGERPRINT.matcher(expectedFingerprint).matches()) return null;
        String normalized = expectedFingerprint.toLowerCase(Locale.ROOT);
        byte[] expectedBytes = hexBytes(normalized);
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            socket.setSoTimeout(350);
            byte[] probe = new JSONObject()
                    .put("type", "onkyou-discover")
                    .put("fingerprint", normalized)
                    .toString()
                    .getBytes(StandardCharsets.UTF_8);
            Set<InetAddress> targets = new LinkedHashSet<>();
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (!iface.isUp() || iface.isLoopback() || iface.isPointToPoint() || isVirtualInterfaceName(iface.getName())) continue;
                for (InterfaceAddress addr : iface.getInterfaceAddresses()) {
                    InetAddress broadcast = addr.getBroadcast();
                    if (broadcast instanceof Inet4Address) targets.add(broadcast);
                }
            }
            targets.add(InetAddress.getByName("255.255.255.255"));
            for (InetAddress target : targets) {
                try {
                    socket.send(new DatagramPacket(probe, probe.length, target, DISCOVERY_PORT));
                } catch (IOException ignored) { /* Continue to other interfaces */ }
            }
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(1200);
            byte[] buffer = new byte[1024];
            while (System.nanoTime() < deadline) {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                    String raw = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8);
                    JSONObject reply = new JSONObject(raw);
                    if (!"onkyou-here".equals(reply.optString("type"))) continue;
                    String replyFp = reply.optString("fingerprint", "").toLowerCase(Locale.ROOT);
                    if (!FINGERPRINT.matcher(replyFp).matches()) continue;
                    if (!MessageDigest.isEqual(expectedBytes, hexBytes(replyFp))) continue;
                    String host = reply.optString("host", "");
                    int port = reply.optInt("port", -1);
                    if (port < 1 || port > 65535) continue;
                    validateHost(host);
                    return new DiscoveryResult(host, port);
                } catch (SocketTimeoutException timeout) {
                    // Continue polling until deadline.
                } catch (Exception ignored) {
                    // Ignore malformed replies.
                }
            }
        } catch (Exception ignored) {
            return null;
        }
        return null;
    }

    private static boolean isPrivateOrLoopbackHost(String host) {
        if (host == null || !IPV4.matcher(host).matches()) return false;
        try {
            InetAddress address = InetAddress.getByName(host);
            return address instanceof Inet4Address && (address.isSiteLocalAddress() || address.isLoopbackAddress());
        } catch (Exception failure) {
            return false;
        }
    }

    private static void validateHost(String host) throws Exception {
        if (host == null || !IPV4.matcher(host).matches()) throw new IllegalArgumentException("二维码中的电脑地址无效");
        InetAddress address = InetAddress.getByName(host);
        if (!(address instanceof Inet4Address) || !address.isSiteLocalAddress()) throw new IllegalArgumentException("只允许连接私有局域网电脑");
    }

    private static byte[] hexBytes(String hex) {
        byte[] result = new byte[hex.length() / 2];
        for (int index = 0; index < result.length; index++) result[index] = (byte) Integer.parseInt(hex.substring(index * 2, index * 2 + 2), 16);
        return result;
    }
}
