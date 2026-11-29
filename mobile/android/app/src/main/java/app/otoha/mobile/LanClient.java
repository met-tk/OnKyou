package app.otoha.mobile;

import android.net.Uri;

import org.json.JSONObject;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

final class LanClient {
    private static final Pattern IPV4 = Pattern.compile("(?:[0-9]{1,3}\\.){3}[0-9]{1,3}");
    private static final Pattern FINGERPRINT = Pattern.compile("[0-9a-fA-F]{64}");
    private static final Pattern API_PATH = Pattern.compile("/v1/(?:library|works/[A-Za-z0-9_-]+/(?:entries|cover|tracks/[A-Za-z0-9_-]+(?:/subtitles)?|videos/[A-Za-z0-9_-]+|images/[A-Za-z0-9_-]+(?:/thumb)?|subtitles/[A-Za-z0-9_-]+))");
    private final JSONObject pairing;
    private final OkHttpClient client;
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
        client = new OkHttpClient.Builder()
                .sslSocketFactory(tls.getSocketFactory(), trust)
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
        baseUrl = "https://" + host + ":" + port;
    }

    static JSONObject parseQr(String raw) throws Exception {
        Uri uri = Uri.parse(raw);
        if (!"otoha".equals(uri.getScheme()) || !"pair".equals(uri.getHost())) throw new IllegalArgumentException("这不是音羽配对二维码");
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

    String url(String path) {
        if (!validPath(path)) throw new IllegalArgumentException("Invalid library path");
        return baseUrl + path;
    }

    OkHttpClient mediaClient() { return client; }
    String token() { return pairing.optString("token", ""); }

    String pair(String code, String deviceName) throws Exception {
        JSONObject payload = new JSONObject().put("code", code).put("deviceName", deviceName);
        Request request = new Request.Builder().url(baseUrl + "/v1/pair")
                .post(RequestBody.create(payload.toString(), MediaType.get("application/json; charset=utf-8")))
                .build();
        try (Response response = client.newCall(request).execute()) {
            if (!response.isSuccessful()) throw new IOException("配对码已失效，请重新在电脑上生成二维码（" + response.code() + "）");
            if (response.body() == null) throw new IOException("电脑未返回配对结果");
            return response.body().string();
        }
    }

    Response get(String path) throws IOException {
        if (!validPath(path)) throw new IllegalArgumentException("Invalid library path");
        Request request = new Request.Builder().url(baseUrl + path)
                .header("Authorization", "Bearer " + token())
                .get().build();
        Response response = client.newCall(request).execute();
        if (!response.isSuccessful()) {
            int status = response.code();
            response.close();
            throw new IOException("电脑请求失败（" + status + "）");
        }
        return response;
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
