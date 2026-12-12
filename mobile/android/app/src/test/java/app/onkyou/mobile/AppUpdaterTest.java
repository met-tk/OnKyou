package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.net.UnknownHostException;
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
}
