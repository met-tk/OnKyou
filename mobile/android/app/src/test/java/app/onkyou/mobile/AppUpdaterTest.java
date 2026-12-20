package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.Buffer;
import okio.BufferedSource;
import okio.Okio;
import okio.Source;
import okio.Timeout;

import static org.junit.Assert.*;

public class AppUpdaterTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();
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

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return sb.toString();
    }

    private static Response bytesResponse(Request request, int code, byte[] body) {
        return new Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(code).message("test")
                .body(ResponseBody.create(body, MediaType.parse("application/octet-stream"))).build();
    }

    private static Response trickleResponse(
            Request request,
            byte[] payload,
            int chunkSize,
            long delayMs,
            okhttp3.Call call,
            AtomicBoolean sawCancel
    ) {
        Source source = new Source() {
            private int offset = 0;

            @Override public long read(Buffer sink, long byteCount) throws IOException {
                if (offset >= payload.length) return -1;
                if (call.isCanceled()) {
                    if (sawCancel != null) sawCancel.set(true);
                    throw new IOException("canceled");
                }
                try {
                    Thread.sleep(delayMs);
                } catch (InterruptedException interrupted) {
                    if (sawCancel != null) sawCancel.set(true);
                    throw new IOException("interrupted", interrupted);
                }
                if (call.isCanceled()) {
                    if (sawCancel != null) sawCancel.set(true);
                    throw new IOException("canceled");
                }
                int len = (int) Math.min(Math.min(chunkSize, byteCount), payload.length - offset);
                sink.write(payload, offset, len);
                offset += len;
                return len;
            }

            @Override public Timeout timeout() { return Timeout.NONE; }
            @Override public void close() {}
        };
        BufferedSource buffered = Okio.buffer(source);
        return new Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK")
                .body(new ResponseBody() {
                    @Override public MediaType contentType() { return MediaType.parse("application/octet-stream"); }
                    @Override public long contentLength() { return payload.length; }
                    @Override public BufferedSource source() { return buffered; }
                }).build();
    }

    private static AppUpdater.UpdateInfo testDownloadInfo(byte[] payload, String sha, List<String> mirrorBases) {
        String name = "OnKyou-0.20.0" + APK;
        return new AppUpdater.UpdateInfo(
                "0.18.0", "0.20.0", "v0.20.0",
                ROOT + "/tag/v0.20.0", "notes", "",
                name, payload.length,
                ROOT + "/download/v0.20.0/" + name,
                null, sha, mirrorBases
        );
    }

    @Test public void downloadSwitchesPastBadStatusAndCorruptShaAndCoolsFailedMirror() throws Exception {
        AppUpdater.clearRecentFailedMirrors();
        try {
            byte[] goodPayload = "valid-apk-payload-0123456789".getBytes(StandardCharsets.UTF_8);
            byte[] corruptPayload = "corrupt-apk-bytes-9876543210".getBytes(StandardCharsets.UTF_8);
            String sha = sha256Hex(goodPayload);
            File updatesDir = tempFolder.newFolder("updates_bad");
            List<String> attempts = new CopyOnWriteArrayList<>();

            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                String host = req.url().host();
                attempts.add(host);
                if ("github.com".equals(host)) return response(req, 502, "").build();
                if ("bad1.one.example".equals(host)) return response(req, 502, "").build();
                if ("corrupt.two.example".equals(host)) return bytesResponse(req, 200, corruptPayload);
                if ("good.three.example".equals(host)) return bytesResponse(req, 200, goodPayload);
                return response(req, 404, "").build();
            }).build();

            AppUpdater.UpdateInfo info = testDownloadInfo(goodPayload, sha, Collections.emptyList());
            File file = AppUpdater.downloadVerifiedFile(
                    updatesDir, info, null, new AtomicBoolean(false), new AtomicReference<>(),
                    client,
                    Arrays.asList("https://bad1.one.example", "https://corrupt.two.example", "https://good.three.example"),
                    Collections.emptyList(),
                    AppUpdater.DEFAULT_DOWNLOAD_POLICY
            );
            assertArrayEquals(goodPayload, Files.readAllBytes(file.toPath()));
            assertEquals(Arrays.asList("github.com", "bad1.one.example", "corrupt.two.example", "good.three.example"), attempts);

            // 第二次下载时，近期失败的镜像应排在健康镜像之后
            List<String> secondOrder = new CopyOnWriteArrayList<>();
            OkHttpClient healthyClient = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                secondOrder.add(req.url().host());
                return bytesResponse(req, 200, goodPayload);
            }).build();
            AppUpdater.UpdateInfo mirrorInfo = testDownloadInfo(goodPayload, sha,
                    Arrays.asList("https://bad1.one.example", "https://corrupt.two.example", "https://good.three.example"));
            File secondFile = AppUpdater.downloadVerifiedFile(
                    updatesDir, mirrorInfo, null, new AtomicBoolean(false), new AtomicReference<>(),
                    healthyClient, Collections.emptyList(), Collections.emptyList(), AppUpdater.DEFAULT_DOWNLOAD_POLICY);
            assertArrayEquals(goodPayload, Files.readAllBytes(secondFile.toPath()));
            assertEquals(Collections.singletonList("good.three.example"), secondOrder);
        } finally {
            AppUpdater.clearRecentFailedMirrors();
        }
    }

    @Test public void downloadAbortsSlowTrickleMirrorAndPreservesFinalFallback() throws Exception {
        AppUpdater.clearRecentFailedMirrors();
        try {
            byte[] payload = new byte[4000];
            Arrays.fill(payload, (byte) 0x41);
            String sha = sha256Hex(payload);
            AppUpdater.DownloadPolicy fastPolicy = new AppUpdater.DownloadPolicy(
                    1000L, 1000L, 2000L, 1000L, 120L, 150L, 20_000L);

            // 多源场景：slow.one.example 以 ~4 KB/s 滴流，应被低速窗口中止并切到 fast.two.example
            AtomicBoolean slowCanceled = new AtomicBoolean(false);
            List<String> hosts = new CopyOnWriteArrayList<>();
            OkHttpClient switchClient = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                String host = req.url().host();
                hosts.add(host);
                if ("slow.one.example".equals(host)) {
                    return trickleResponse(req, payload, 200, 50L, chain.call(), slowCanceled);
                }
                return bytesResponse(req, 200, payload);
            }).build();
            File dirA = tempFolder.newFolder("updates_slow_switch");
            AppUpdater.UpdateInfo multiInfo = testDownloadInfo(payload, sha,
                    Arrays.asList("https://slow.one.example", "https://fast.two.example"));
            File resultA = AppUpdater.downloadVerifiedFile(
                    dirA, multiInfo, null, new AtomicBoolean(false), new AtomicReference<>(),
                    switchClient, Collections.emptyList(), Collections.emptyList(), fastPolicy);
            assertArrayEquals(payload, Files.readAllBytes(resultA.toPath()));
            assertTrue("慢速源应被自动中止", slowCanceled.get());
            assertEquals(Arrays.asList("slow.one.example", "fast.two.example"), hosts);

            // 单源保底场景：同样慢速滴流但没有备选源，不应因低速被误杀
            byte[] smallPayload = new byte[1200];
            Arrays.fill(smallPayload, (byte) 0x42);
            String smallSha = sha256Hex(smallPayload);
            AtomicBoolean finalCanceled = new AtomicBoolean(false);
            OkHttpClient singleClient = new OkHttpClient.Builder().addInterceptor(chain ->
                    trickleResponse(chain.request(), smallPayload, 200, 75L, chain.call(), finalCanceled)).build();
            File dirB = tempFolder.newFolder("updates_slow_final");
            AppUpdater.UpdateInfo singleInfo = testDownloadInfo(smallPayload, smallSha, Collections.emptyList());
            File resultB = AppUpdater.downloadVerifiedFile(
                    dirB, singleInfo, null, new AtomicBoolean(false), new AtomicReference<>(),
                    singleClient, Collections.emptyList(), Collections.emptyList(), fastPolicy);
            assertArrayEquals(smallPayload, Files.readAllBytes(resultB.toPath()));
            assertFalse("最后一个保底源不应被低速策略误杀", finalCanceled.get());
        } finally {
            AppUpdater.clearRecentFailedMirrors();
        }
    }

    @Test public void downloadTimesOutStalledHeadersAndEmitsIndeterminateProgressOnSwitch() throws Exception {
        AppUpdater.clearRecentFailedMirrors();
        try {
            byte[] payload = "header-watchdog-ok".getBytes(StandardCharsets.UTF_8);
            String sha = sha256Hex(payload);
            AppUpdater.DownloadPolicy fastPolicy = new AppUpdater.DownloadPolicy(
                    1000L, 1000L, 2000L, 250L, 200L, 200L, 20_000L);
            AtomicBoolean sawStallCancel = new AtomicBoolean(false);
            List<Integer> percents = new CopyOnWriteArrayList<>();

            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                if ("stalled.one.example".equals(req.url().host())) {
                    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
                    while (System.nanoTime() < deadline) {
                        if (chain.call().isCanceled()) {
                            sawStallCancel.set(true);
                            throw new IOException("canceled");
                        }
                        try { Thread.sleep(20L); } catch (InterruptedException ignored) {
                            sawStallCancel.set(true);
                            throw new IOException("interrupted");
                        }
                    }
                    return bytesResponse(req, 200, payload);
                }
                return bytesResponse(req, 200, payload);
            }).build();

            File updatesDir = tempFolder.newFolder("updates_stall");
            AppUpdater.UpdateInfo info = testDownloadInfo(payload, sha,
                    Arrays.asList("https://stalled.one.example", "https://good.two.example"));
            long startMs = System.nanoTime() / 1_000_000L;
            File out = AppUpdater.downloadVerifiedFile(
                    updatesDir, info,
                    (received, total, percent) -> percents.add(percent),
                    new AtomicBoolean(false), new AtomicReference<>(),
                    client, Collections.emptyList(), Collections.emptyList(), fastPolicy);
            long elapsedMs = System.nanoTime() / 1_000_000L - startMs;

            assertArrayEquals(payload, Files.readAllBytes(out.toPath()));
            assertTrue("卡死响应头源应被看门狗取消", sawStallCancel.get());
            assertTrue("切源耗时过长: " + elapsedMs + "ms", elapsedMs < 2000L);
            assertTrue("建连与切源期间应发出不确定进度 null", percents.contains(null));
            assertEquals(Integer.valueOf(100), percents.get(percents.size() - 1));
        } finally {
            AppUpdater.clearRecentFailedMirrors();
        }
    }

    @Test public void downloadFallsBackToMirrorHubDynamicNodesWhenBuiltInsFail() throws Exception {
        AppUpdater.clearRecentFailedMirrors();
        try {
            byte[] payload = "dynamic-mirrorhub-apk".getBytes(StandardCharsets.UTF_8);
            String sha = sha256Hex(payload);
            String nodesJson = new JSONObject().put("nodes", new JSONArray()
                    .put(new JSONObject().put("domain", "dyn.ok.example").put("category", "universal_proxy")
                            .put("verified", true).put("capabilities", new JSONArray().put("release")).put("latency_ms", 40))).toString();
            AtomicInteger dynHits = new AtomicInteger();

            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                String url = req.url().toString();
                if (AppUpdater.MIRRORHUB_LIST_URLS.get(0).equals(url)) {
                    return response(req, 200, nodesJson).build();
                }
                if (url.startsWith("https://dyn.ok.example/")) {
                    dynHits.incrementAndGet();
                    return bytesResponse(req, 200, payload);
                }
                if ("github.com".equals(req.url().host())) {
                    return response(req, 503, "").build();
                }
                throw new UnknownHostException("dead builtin");
            }).build();

            File updatesDir = tempFolder.newFolder("updates_dyn");
            AppUpdater.UpdateInfo info = testDownloadInfo(payload, sha, Collections.emptyList());
            File out = AppUpdater.downloadVerifiedFile(
                    updatesDir, info, null, new AtomicBoolean(false), new AtomicReference<>(),
                    client,
                    Collections.singletonList("https://dead.builtin.example"),
                    Collections.singletonList(AppUpdater.MIRRORHUB_LIST_URLS.get(0)),
                    AppUpdater.DEFAULT_DOWNLOAD_POLICY);
            assertArrayEquals(payload, Files.readAllBytes(out.toPath()));
            assertEquals(1, dynHits.get());
        } finally {
            AppUpdater.clearRecentFailedMirrors();
        }
    }

    @Test public void downloadRetriesSlowMirrorWithoutAbortWhenDynamicListEmptyAndStopsOnCancel() throws Exception {
        AppUpdater.clearRecentFailedMirrors();
        try {
            byte[] payload = new byte[4000];
            Arrays.fill(payload, (byte) 0x43);
            String sha = sha256Hex(payload);
            AppUpdater.DownloadPolicy fastPolicy = new AppUpdater.DownloadPolicy(
                    1000L, 1000L, 2000L, 1000L, 120L, 150L, 20_000L);
            AtomicInteger slowAttempts = new AtomicInteger();

            OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                String host = req.url().host();
                if ("github.com".equals(host)) return response(req, 503, "").build();
                if (AppUpdater.MIRRORHUB_LIST_URLS.get(0).equals(req.url().toString())) {
                    return response(req, 200, "{\"nodes\":[]}").build();
                }
                if ("slow.only.example".equals(host)) {
                    int attempt = slowAttempts.incrementAndGet();
                    return trickleResponse(req, payload, 200, attempt == 1 ? 50L : 5L, chain.call(), null);
                }
                throw new UnknownHostException("unreachable");
            }).build();

            File dir = tempFolder.newFolder("updates_slow_retry");
            AppUpdater.UpdateInfo info = testDownloadInfo(payload, sha, Collections.emptyList());
            File out = AppUpdater.downloadVerifiedFile(
                    dir, info, null, new AtomicBoolean(false), new AtomicReference<>(),
                    client,
                    Collections.singletonList("https://slow.only.example"),
                    Collections.singletonList(AppUpdater.MIRRORHUB_LIST_URLS.get(0)),
                    fastPolicy);
            assertArrayEquals(payload, Files.readAllBytes(out.toPath()));
            assertEquals("动态节点为空时应对慢速源无低速限制重试一次", 2, slowAttempts.get());

            // 取消标志置位后，不应继续请求动态节点列表
            AtomicInteger listHitsAfterCancel = new AtomicInteger();
            AtomicBoolean cancelled = new AtomicBoolean(false);
            OkHttpClient cancelClient = new OkHttpClient.Builder().addInterceptor(chain -> {
                Request req = chain.request();
                if (AppUpdater.MIRRORHUB_LIST_URLS.get(0).equals(req.url().toString())) {
                    listHitsAfterCancel.incrementAndGet();
                }
                cancelled.set(true);
                throw new UnknownHostException("offline");
            }).build();
            File cancelDir = tempFolder.newFolder("updates_cancel_stop");
            assertThrows(IOException.class, () -> AppUpdater.downloadVerifiedFile(
                    cancelDir, info, null, cancelled, new AtomicReference<>(),
                    cancelClient,
                    Collections.singletonList("https://dead.example"),
                    Collections.singletonList(AppUpdater.MIRRORHUB_LIST_URLS.get(0)),
                    fastPolicy));
            assertEquals(0, listHitsAfterCancel.get());
        } finally {
            AppUpdater.clearRecentFailedMirrors();
        }
    }
}
