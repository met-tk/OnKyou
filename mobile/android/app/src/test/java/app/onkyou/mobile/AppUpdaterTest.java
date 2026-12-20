package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

import static org.junit.Assert.*;

public class AppUpdaterTest {
    private static final String ROOT = "https://github.com/met-tk/OnKyou/releases";
    private static final String HASH = "be469ca95297f4f8afc2320b60b329f9e5f9f443f80bcbb3df13b87b8d4bfb2b";
    private static final String APK = BuildConfig.DEBUG ? "-android-debug.apk" : "-android-release.apk";

    private static JSONObject asset(String version, String suffix) throws Exception {
        String name = "OnKyou-" + version + suffix;
        return new JSONObject().put("name", name).put("state", "uploaded")
                .put("browser_download_url", ROOT + "/download/v" + version + "/" + name);
    }

    private static JSONObject release(String version, JSONObject... assets) throws Exception {
        JSONArray list = new JSONArray();
        for (JSONObject asset : assets) list.put(asset);
        return new JSONObject().put("tag_name", "v" + version)
                .put("html_url", ROOT + "/tag/v" + version).put("assets", list);
    }

    private static Response.Builder response(Request request, int code, String body) {
        return new Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(code).message("test").body(ResponseBody.create(body, null));
    }

    @Test public void releaseAssetFallbackHandlesRateLimitsAndConnectionFailure() throws Exception {
        String manifest = new JSONArray().put(release("0.18.0",
                asset("0.18.0", APK).put("digest", "sha256:" + HASH))).toString();
        for (int code : new int[]{403, 429, 0}) {
            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request request = chain.request();
                String url = request.url().toString();
                if (AppUpdater.RELEASES_API_URL.equals(url)) {
                    if (code == 0) throw new UnknownHostException("api.github.com");
                    return response(request, code, "").build();
                }
                if (AppUpdater.RELEASES_FALLBACK_URL.equals(url)) {
                    return response(request, 302, "").header("Location", "https://release-assets.githubusercontent.com/file").build();
                }
                assertEquals("https://release-assets.githubusercontent.com/file", url);
                return response(request, 200, manifest).build();
            }).build();
            assertEquals("0.18.0", AppUpdater.checkForUpdates("0.16.0", new AtomicReference<>(), client).latestVersion);
            assertNull(AppUpdater.checkForUpdates("0.18.0", new AtomicReference<>(), client));
        }
    }

    @Test public void missingMalformedOrUnsafeFallbackPreservesApiError() {
        for (String body : new String[]{"404", "redirect", "not json", "[]", "[{}]", "x".repeat(2 * 1024 * 1024 + 1)}) {
            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request request = chain.request();
                if (AppUpdater.RELEASES_API_URL.equals(request.url().toString())) return response(request, 403, "").build();
                assertEquals(AppUpdater.RELEASES_FALLBACK_URL, request.url().toString());
                if ("404".equals(body)) return response(request, 404, "").build();
                if ("redirect".equals(body)) return response(request, 302, "").header("Location", "https://example.com/").build();
                return response(request, 200, body).build();
            }).build();
            IOException error = assertThrows(IOException.class, () -> AppUpdater.checkForUpdates("0.16.0", null, client));
            assertTrue(error.getMessage().contains("403"));
            assertEquals(1, error.getSuppressed().length);
        }
    }

    @Test public void otherHttpStatusesDoNotTryFallback() {
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            assertEquals(AppUpdater.RELEASES_API_URL, chain.request().url().toString());
            return response(chain.request(), 500, "").build();
        }).build();
        IOException error = assertThrows(IOException.class, () -> AppUpdater.checkForUpdates("0.16.0", null, client));
        assertTrue(error.getMessage().contains("500"));
    }

    @Test public void newestAndroidReleaseMayFollowADesktopOnlyRelease() throws Exception {
        JSONArray releases = new JSONArray()
                .put(release("0.17.0", asset("0.17.0", "-setup-win-x64.exe")))
                .put(release("0.9.0", asset("0.9.0", APK), asset("0.9.0", "-SHA256SUMS.txt")))
                .put(release("0.16.0", asset("0.16.0", APK).put("digest", "sha256:" + HASH)))
                .put(release("0.18.0", asset("0.18.0", APK).put("digest", "sha256:" + HASH))
                        .put("prerelease", true))
                .put(release("0.19.0", asset("0.19.0", APK).put("digest", "sha256:" + HASH))
                        .put("draft", true));
        AppUpdater.UpdateInfo found = AppUpdater.selectUpdate("0.8.0", releases);
        assertEquals("0.16.0", found.latestVersion);
        assertEquals(HASH, found.assetSha256);
        assertNull(found.checksumUrl);
        assertNull(AppUpdater.selectUpdate("0.16.0", releases));
    }

    @Test public void supportsLegacyChecksumManifestsForTheSelectedFileOnly() throws Exception {
        String version = "0.16.0";
        JSONObject sums = asset(version, "-SHA256SUMS.txt");
        JSONArray releases = new JSONArray().put(release(version, asset(version, APK), sums));
        AppUpdater.UpdateInfo found = AppUpdater.selectUpdate("0.15.0", releases);
        assertNull(found.assetSha256);
        assertEquals(sums.getString("browser_download_url"), found.checksumUrl);
        assertNull(AppUpdater.parseSha256Sums(HASH + "  other.apk", found.assetName));
        assertEquals(HASH, AppUpdater.parseSha256Sums(HASH + "  " + found.assetName, found.assetName));
    }

    @Test public void rejectsWrongVersionOrChannelUntrustedUrlsAndMissingIntegrityData() throws Exception {
        String version = "0.18.0";
        JSONObject sums = asset(version, "-SHA256SUMS.txt");
        String otherChannel = BuildConfig.DEBUG ? "-android-release.apk" : "-android-debug.apk";
        JSONArray releases = new JSONArray()
                .put(release(version, asset("0.17.0", APK), sums))
                .put(release(version, asset(version, otherChannel), sums))
                .put(release(version, asset(version, APK).put("browser_download_url",
                        "https://github.com/other/OnKyou/releases/download/v0.18.0/app.apk"), sums))
                .put(release(version, asset(version, APK).put("state", "starter"), sums))
                .put(release(version, asset(version, APK).put("digest", "sha256:bad")));
        assertNull(AppUpdater.selectUpdate("0.16.0", releases));
    }

    @Test public void mirrorValidationApexAndDynamicParsingEnforceSecurityBoundaries() throws Exception {
        assertEquals(8, AppUpdater.BUILT_IN_MIRRORS.size());
        assertEquals(3, AppUpdater.MIRRORHUB_LIST_URLS.size());
        assertEquals("gh-proxy.org", AppUpdater.mirrorApex("hk.gh-proxy.org"));
        assertEquals("example.com.cn", AppUpdater.mirrorApex("a.b.example.com.cn"));
        assertEquals("foo.eu.org", AppUpdater.mirrorApex("sub.foo.eu.org"));
        assertEquals("https://hk.gh-proxy.org", AppUpdater.validateMirrorBase("https://hk.gh-proxy.org/"));

        for (String bad : Arrays.asList(
                "http://hk.gh-proxy.org",
                "https://127.0.0.1",
                "https://localhost",
                "https://internal.local",
                "https://user:pass@hk.gh-proxy.org",
                "https://hk.gh-proxy.org:8443",
                "https://hk.gh-proxy.org/path",
                "https://hk.gh-proxy.org?q=1",
                "https://github.com",
                "https://cdn.jsdelivr.net"
        )) {
            assertThrows(SecurityException.class, () -> AppUpdater.validateMirrorBase(bad));
        }

        assertThrows(SecurityException.class, () ->
                AppUpdater.trustedMirrorRequestUrl("https://evil.example/a.apk", "https://hk.gh-proxy.org"));
        assertThrows(SecurityException.class, () ->
                AppUpdater.trustedMirrorRequestUrl("https://github.com/met-tk/OnKyou/a.apk", "https://hk.gh-proxy.org"));
        assertThrows(SecurityException.class, () ->
                AppUpdater.trustedJsDelivrUrl("https://evil.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json"));
        assertThrows(SecurityException.class, () ->
                AppUpdater.trustedJsDelivrUrl("https://cdn.jsdelivr.net/gh/attacker/evil@main/active-nodes.json"));
        assertThrows(SecurityException.class, () ->
                AppUpdater.validateMirrorBase("https://@hk.gh-proxy.org"));

        JSONObject payload = new JSONObject().put("nodes", new JSONArray()
                .put(new JSONObject().put("domain", "slow.alpha.org").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 300))
                .put(new JSONObject().put("domain", "fast.alpha.org").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 80))
                .put(new JSONObject().put("domain", "skip.beta.org").put("category", "universal_proxy")
                        .put("verified", false).put("capabilities", new JSONArray().put("release")).put("latency_ms", 10))
                .put(new JSONObject().put("domain", "excluded.gh-proxy.org").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 5))
                .put(new JSONObject().put("domain", "127.0.0.1").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 1))
                .put(new JSONObject().put("domain", "good.delta.net").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 120)));
        List<String> parsed = AppUpdater.parseMirrorHubNodes(payload, new HashSet<>(Collections.singletonList("gh-proxy.org")));
        assertEquals(Arrays.asList("https://fast.alpha.org", "https://good.delta.net"), parsed);
    }

    @Test public void mirrorConsensusRequiresTwoDistinctApexesAndFallsBackToJsDelivr() throws Exception {
        String manifest = new JSONArray().put(release("0.20.0",
                asset("0.20.0", APK).put("digest", "sha256:" + HASH))).toString();

        // 同根域双子域不得达成共识
        OkHttpClient sameApexClient = new OkHttpClient.Builder().addInterceptor(chain -> {
            String url = chain.request().url().toString();
            if (url.contains("same.example")) return response(chain.request(), 200, manifest).build();
            throw new UnknownHostException("offline");
        }).build();
        assertThrows(IOException.class, () -> AppUpdater.checkForUpdates(
                "0.18.0", null, sameApexClient,
                Arrays.asList("https://a.same.example", "https://b.same.example"),
                Collections.emptyList()));

        // 内置镜像失败 -> jsDelivr MirrorHub 动态节点达成双源共识
        String nodesJson = new JSONObject().put("nodes", new JSONArray()
                .put(new JSONObject().put("domain", "dyn1.one.example").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 50))
                .put(new JSONObject().put("domain", "dyn2.two.example").put("category", "universal_proxy")
                        .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 60))).toString();
        OkHttpClient dynamicClient = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            if (AppUpdater.MIRRORHUB_LIST_URLS.get(0).equals(url)) {
                return response(req, 200, nodesJson).build();
            }
            if (url.startsWith("https://dyn1.one.example/") || url.startsWith("https://dyn2.two.example/")) {
                return response(req, 200, manifest).build();
            }
            throw new UnknownHostException("offline");
        }).build();
        AppUpdater.UpdateInfo found = AppUpdater.checkForUpdates(
                "0.18.0", new AtomicReference<>(), dynamicClient,
                Collections.singletonList("https://dead.builtin.example"),
                Collections.singletonList(AppUpdater.MIRRORHUB_LIST_URLS.get(0)));
        assertEquals("0.20.0", found.latestVersion);
        assertEquals(2, found.mirrorBases.size());

        // 镜像跨站重定向必须被拒绝
        OkHttpClient evilRedirectClient = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            if (url.startsWith("https://evil.one.example/")) {
                return response(req, 302, "").header("Location", "https://attacker.example/OnKyou-updates.json").build();
            }
            throw new UnknownHostException("offline");
        }).build();
        assertThrows(IOException.class, () -> AppUpdater.checkForUpdates(
                "0.18.0", null, evilRedirectClient,
                Arrays.asList("https://evil.one.example", "https://dead.two.example"),
                Collections.emptyList()));
    }
}
