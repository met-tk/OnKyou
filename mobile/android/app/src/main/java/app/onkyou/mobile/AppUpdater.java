package app.onkyou.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.SystemClock;
import android.system.Os;
import android.system.OsConstants;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

final class AppUpdater {
    static final String GITHUB_OWNER = "met-tk";
    static final String GITHUB_REPO = "OnKyou";
    static final String RELEASES_API_URL = "https://api.github.com/repos/" + GITHUB_OWNER + "/" + GITHUB_REPO + "/releases?per_page=30";
    static final String RELEASES_PAGE_PREFIX = "/" + GITHUB_OWNER + "/" + GITHUB_REPO + "/releases";
    static final String RELEASES_FALLBACK_URL = "https://github.com" + RELEASES_PAGE_PREFIX + "/latest/download/OnKyou-updates.json";

    private static final int MAX_REDIRECTS = 5;
    private static final long MAX_RELEASES_JSON_BYTES = 2L * 1024L * 1024L;
    private static final long MAX_CHECKSUMS_BYTES = 256L * 1024L;
    private static final long MAX_APK_BYTES = 256L * 1024L * 1024L;
    private static final long PROGRESS_THROTTLE_MS = 120L;
    private static final Pattern SEMVER_PATTERN = Pattern.compile("^v?(\\d+)\\.(\\d+)\\.(\\d+)$");
    private static final Pattern SHA256_DIGEST = Pattern.compile("^sha256:([0-9a-fA-F]{64})$");
    private static final Pattern SHA256_LINE_PATTERN = Pattern.compile("^([0-9a-fA-F]{64})\\s+\\*?(.+)$");
    private static final OkHttpClient HTTP_CLIENT = new OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .build();

    interface ProgressCallback {
        void onProgress(long receivedBytes, long totalBytes, Integer percent);
    }

    static final class UpdateInfo {
        final String currentVersion;
        final String latestVersion;
        final String tagName;
        final String releaseUrl;
        final String notes;
        final String publishedAt;
        final String assetName;
        final long assetSize;
        final String assetUrl;
        final String checksumUrl;
        final String assetSha256;

        UpdateInfo(
                String currentVersion,
                String latestVersion,
                String tagName,
                String releaseUrl,
                String notes,
                String publishedAt,
                String assetName,
                long assetSize,
                String assetUrl,
                String checksumUrl,
                String assetSha256
        ) {
            this.currentVersion = currentVersion;
            this.latestVersion = latestVersion;
            this.tagName = tagName;
            this.releaseUrl = releaseUrl;
            this.notes = notes;
            this.publishedAt = publishedAt;
            this.assetName = assetName;
            this.assetSize = assetSize;
            this.assetUrl = assetUrl;
            this.checksumUrl = checksumUrl;
            this.assetSha256 = assetSha256;
        }
    }

    private AppUpdater() {}

    static void cleanupStaleUpdates(Context context) {
        if (context == null) return;
        try {
            File updatesDir = new File(context.getCacheDir(), "updates");
            deleteRecursivelySafe(updatesDir);
        } catch (Exception ignored) {
            // Best-effort cleanup must never block startup or user flow.
        }
    }

    private static boolean isSymbolicLinkSafe(File target) {
        try {
            return OsConstants.S_ISLNK(Os.lstat(target.getPath()).st_mode);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void deleteRecursivelySafe(File target) {
        if (target == null || !target.exists()) return;
        if (isSymbolicLinkSafe(target)) {
            target.delete();
            return;
        }
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursivelySafe(child);
                }
            }
        }
        target.delete();
    }

    static int[] parseSemver(String raw) {
        if (raw == null) return null;
        Matcher m = SEMVER_PATTERN.matcher(raw.trim());
        if (!m.matches()) return null;
        try {
            return new int[]{
                    Integer.parseInt(m.group(1)),
                    Integer.parseInt(m.group(2)),
                    Integer.parseInt(m.group(3))
            };
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    static int compareSemver(int[] a, int[] b) {
        for (int i = 0; i < 3; i++) {
            if (a[i] > b[i]) return 1;
            if (a[i] < b[i]) return -1;
        }
        return 0;
    }

    static String trustedUpdateUrl(String value) {
        HttpUrl url = value == null ? null : HttpUrl.parse(value);
        if (url == null || !"https".equalsIgnoreCase(url.scheme()) || url.port() != 443) {
            throw new SecurityException("只允许从 HTTPS 安全域名获取更新");
        }
        if (!url.username().isEmpty() || !url.password().isEmpty()) {
            throw new SecurityException("更新地址不能包含凭据信息");
        }
        String host = url.host().toLowerCase(Locale.ROOT);
        boolean allowed = "api.github.com".equals(host)
                || "github.com".equals(host)
                || host.endsWith(".githubusercontent.com");
        if (!allowed) {
            throw new SecurityException("只允许从 GitHub 官方安全域名获取更新");
        }
        return url.toString();
    }

    static String trustedReleasePageUrl(String value) {
        HttpUrl url = value == null ? null : HttpUrl.parse(value);
        if (url == null
                || !"https".equalsIgnoreCase(url.scheme())
                || url.port() != 443
                || !url.username().isEmpty()
                || !url.password().isEmpty()
                || !"github.com".equals(url.host().toLowerCase(Locale.ROOT))) {
            throw new SecurityException("发布页地址必须是 GitHub Releases 页面");
        }
        String path = url.encodedPath();
        if (!RELEASES_PAGE_PREFIX.equals(path) && !path.startsWith(RELEASES_PAGE_PREFIX + "/")) {
            throw new SecurityException("发布页地址必须属于当前仓库");
        }
        return url.toString();
    }

    static String parseSha256Sums(String text, String filename) {
        if (text == null || filename == null || filename.isEmpty()) return null;
        String[] lines = text.split("\\r?\\n");
        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            Matcher m = SHA256_LINE_PATTERN.matcher(line);
            if (!m.matches()) continue;
            if (filename.equals(m.group(2).trim())) {
                return m.group(1).toLowerCase(Locale.ROOT);
            }
        }
        return null;
    }

    static String summarizeReleaseNotes(String body) {
        if (body == null || body.trim().isEmpty()) return "";
        String[] lines = body.split("\\r?\\n");
        StringBuilder kept = new StringBuilder();
        int count = 0;
        for (String raw : lines) {
            String line = raw
                    .replaceAll("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]", "")
                    .replaceAll("^\\s*#{1,6}\\s*", "")
                    .trim();
            if (line.isEmpty()) continue;
            if (count > 0) kept.append('\n');
            kept.append(line);
            if (++count >= 12 || kept.length() > 1200) break;
        }
        return kept.length() > 1200 ? kept.substring(0, 1199) + "…" : kept.toString();
    }

    private static OkHttpClient buildHttpClient() {
        return HTTP_CLIENT;
    }

    // Invalid responses are terminal. Only transport errors and GitHub rate limits allow a fallback.
    private static final class InvalidResponse extends IOException {
        InvalidResponse(String message) { super(message); }
    }

    private static Response executeWithRedirects(
            OkHttpClient client,
            String startUrl,
            String accept,
            String userAgent,
            AtomicReference<Call> activeCall
    ) throws IOException {
        String current = trustedUpdateUrl(startUrl);
        for (int redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
            Request request = new Request.Builder()
                    .url(current)
                    .header("Accept", accept)
                    .header("User-Agent", userAgent)
                    .get()
                    .build();
            Call call = client.newCall(request);
            if (activeCall != null) activeCall.set(call);
            Response response = call.execute();
            int code = response.code();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = response.header("Location");
                response.close();
                if (location == null || location.trim().isEmpty()) {
                    throw new InvalidResponse("更新重定向缺少目标地址");
                }
                HttpUrl resolved = HttpUrl.parse(current).resolve(location);
                if (resolved == null) throw new InvalidResponse("更新重定向地址无效");
                current = trustedUpdateUrl(resolved.toString());
                continue;
            }
            if (!response.isSuccessful()) {
                response.close();
                if (code == 403 || code == 429) {
                    throw new IOException("GitHub 接口请求受限 (HTTP " + code + ")");
                }
                throw new InvalidResponse("GitHub 更新检查失败 (HTTP " + code + ")");
            }
            return response;
        }
        throw new InvalidResponse("更新重定向次数过多");
    }

    private static byte[] readLimitedBytes(Response response, long maxBytes) throws IOException {
        if (response.body() == null) return new byte[0];
        long contentLength = response.body().contentLength();
        if (contentLength > maxBytes) throw new InvalidResponse("更新响应体积超出限制");
        try (InputStream in = response.body().byteStream();
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            long total = 0L;
            int read;
            while ((read = in.read(buf)) != -1) {
                total += read;
                if (total > maxBytes) throw new InvalidResponse("更新响应体积超出限制");
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        }
    }

    static UpdateInfo checkForUpdates(String currentVersion, AtomicReference<Call> activeCall) throws Exception {
        return checkForUpdates(currentVersion, activeCall, buildHttpClient());
    }

    static UpdateInfo checkForUpdates(String currentVersion, AtomicReference<Call> activeCall, OkHttpClient client) throws Exception {
        try {
            return selectUpdate(currentVersion, fetchReleases(client, RELEASES_API_URL, currentVersion, activeCall));
        } catch (IOException apiError) {
            Call request = activeCall == null ? null : activeCall.get();
            if (apiError instanceof InvalidResponse || (activeCall != null && (request == null || request.isCanceled()))) {
                throw apiError;
            }
            client.connectionPool().evictAll();
            try {
                JSONArray manifest = fetchReleases(client, RELEASES_FALLBACK_URL, currentVersion, activeCall);
                return selectUpdate(currentVersion, manifest, true);
            } catch (Exception fallbackError) {
                Call fallbackRequest = activeCall == null ? null : activeCall.get();
                if (!(fallbackError instanceof InvalidResponse) && (activeCall == null || (fallbackRequest != null && !fallbackRequest.isCanceled()))) {
                    client.connectionPool().evictAll();
                }
                apiError.addSuppressed(fallbackError);
                throw apiError;
            }
        } finally {
            if (activeCall != null) activeCall.set(null);
        }
    }

    private static JSONArray fetchReleases(OkHttpClient client, String url, String version, AtomicReference<Call> activeCall) throws Exception {
        String accept = RELEASES_API_URL.equals(url) ? "application/vnd.github+json" : "*/*";
        try (Response res = executeWithRedirects(client, url, accept, "OnKyou-Android/" + version, activeCall)) {
            return new JSONArray(new String(readLimitedBytes(res, MAX_RELEASES_JSON_BYTES), StandardCharsets.UTF_8));
        }
    }

    static UpdateInfo selectUpdate(String currentVersion, JSONArray releases) {
        return selectUpdate(currentVersion, releases, false);
    }

    private static UpdateInfo selectUpdate(String currentVersion, JSONArray releases, boolean requireAndroidRelease) {
        int[] current = parseSemver(currentVersion);
        if (current == null) throw new IllegalArgumentException("当前应用版本号格式无效");
        int[] bestVersion = null;
        UpdateInfo best = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject rel = releases.optJSONObject(i);
            if (rel == null || rel.optBoolean("draft") || rel.optBoolean("prerelease")) continue;
            String tag = rel.optString("tag_name", "").trim();
            int[] parsed = parseSemver(tag);
            if (parsed == null || (bestVersion != null && compareSemver(parsed, bestVersion) <= 0)) continue;
            String version = parsed[0] + "." + parsed[1] + "." + parsed[2];
            String page = "https://github.com" + RELEASES_PAGE_PREFIX + "/tag/" + tag;
            JSONArray assets = rel.optJSONArray("assets");
            if (assets == null || !page.equals(rel.optString("html_url"))) continue;

            // A Windows-only release may be newer. Match this build's Android channel and version.
            String stem = "OnKyou-" + version;
            String apkStem = stem + "-android" + (BuildConfig.DEBUG ? "-debug" : "-release");
            JSONObject apk = findAsset(assets, tag, apkStem + ".apk");
            if (apk == null) {
                apkStem = stem + "-android";
                apk = findAsset(assets, tag, apkStem + ".apk");
            }
            if (apk == null) continue;
            long size = apk.optLong("size");
            if (size < 0 || size > MAX_APK_BYTES) continue;
            Matcher digest = SHA256_DIGEST.matcher(apk.optString("digest", ""));
            String sha256 = digest.matches() ? digest.group(1).toLowerCase(Locale.ROOT) : null;
            JSONObject sums = findAsset(assets, tag, apkStem + "-SHA256.txt");
            if (sums == null) sums = findAsset(assets, tag, stem + "-SHA256SUMS.txt");
            if (sha256 == null && sums == null) continue;

            bestVersion = parsed;
            best = new UpdateInfo(currentVersion, version, tag, page,
                    summarizeReleaseNotes(rel.isNull("body") ? "" : rel.optString("body")),
                    rel.optString("published_at", ""), apk.optString("name"), size,
                    apk.optString("browser_download_url"),
                    sums == null ? null : sums.optString("browser_download_url"), sha256);
        }
        if (requireAndroidRelease && best == null) throw new IllegalArgumentException("更新清单中缺少可验证的 Android 版本");
        return bestVersion != null && compareSemver(bestVersion, current) > 0 ? best : null;
    }

    private static JSONObject findAsset(JSONArray assets, String tag, String name) {
        String url = "https://github.com" + RELEASES_PAGE_PREFIX + "/download/" + tag + "/" + name;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset != null && name.equals(asset.optString("name"))
                    && "uploaded".equals(asset.optString("state", "uploaded"))
                    && url.equals(asset.optString("browser_download_url"))) return asset;
        }
        return null;
    }

    static File downloadAndVerifyApk(
            Context context,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall
    ) throws Exception {
        if (context == null || info == null) throw new IllegalArgumentException("更新参数无效");
        cleanupStaleUpdates(context);
        File updatesDir = new File(context.getCacheDir(), "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IOException("无法创建临时更新目录");
        }

        String userAgent = "OnKyou-Android/" + info.currentVersion;
        OkHttpClient client = buildHttpClient();
        boolean success = false;
        try {
            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");

            String expectedSha = info.assetSha256;
            if (expectedSha == null) {
                try (Response sumRes = executeWithRedirects(client, info.checksumUrl, "*/*", userAgent, activeCall)) {
                    byte[] sumBytes = readLimitedBytes(sumRes, MAX_CHECKSUMS_BYTES);
                    expectedSha = parseSha256Sums(new String(sumBytes, StandardCharsets.UTF_8), info.assetName);
                    if (expectedSha == null) {
                        throw new IOException("校验清单中缺少 APK 的 SHA-256 校验值");
                    }
                }
            }

            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");

            String canonicalDir = updatesDir.getCanonicalPath() + File.separator;
            File partFile = new File(updatesDir, info.assetName + ".part");
            File finalFile = new File(updatesDir, info.assetName);
            if (!partFile.getCanonicalPath().startsWith(canonicalDir)
                    || !finalFile.getCanonicalPath().startsWith(canonicalDir)) {
                throw new SecurityException("非法安装包文件名");
            }

            try (Response apkRes = executeWithRedirects(client, info.assetUrl, "*/*", userAgent, activeCall)) {
                if (apkRes.body() == null) throw new IOException("安装包响应内容为空");
                long headerLen = apkRes.body().contentLength();
                long totalBytes = headerLen > 0 ? headerLen : Math.max(0L, info.assetSize);
                if (totalBytes > MAX_APK_BYTES) {
                    throw new IOException("APK 安装包体积超出安全限制");
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                if (progressCallback != null) {
                    progressCallback.onProgress(0L, totalBytes, totalBytes > 0 ? 0 : null);
                }

                long received = 0L;
                long lastEmitMs = 0L;
                try (InputStream in = apkRes.body().byteStream();
                     FileOutputStream out = new FileOutputStream(partFile)) {
                    byte[] buffer = new byte[32 * 1024];
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        if (cancelled != null && cancelled.get()) {
                            throw new IOException("用户取消更新");
                        }
                        received += count;
                        if (received > MAX_APK_BYTES) {
                            throw new IOException("APK 安装包体积超出安全限制");
                        }
                        digest.update(buffer, 0, count);
                        out.write(buffer, 0, count);

                        long now = SystemClock.elapsedRealtime();
                        if (progressCallback != null && now - lastEmitMs >= PROGRESS_THROTTLE_MS) {
                            lastEmitMs = now;
                            Integer pct = totalBytes > 0 ? Math.min(99, (int) Math.round((received * 100.0) / totalBytes)) : null;
                            progressCallback.onProgress(received, totalBytes, pct);
                        }
                    }
                    out.getFD().sync();
                }

                if (progressCallback != null) {
                    progressCallback.onProgress(received, totalBytes > 0 ? totalBytes : received, 100);
                }

                byte[] actualBytes = digest.digest();
                byte[] expectedBytes = hexToBytes(expectedSha);
                if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
                    throw new SecurityException("安装包 SHA-256 校验失败，文件可能已损坏");
                }
            }

            if (!partFile.renameTo(finalFile)) {
                throw new IOException("无法保存已校验的安装包");
            }
            PackageManager pm = context.getPackageManager();
            PackageInfo apk = pm.getPackageArchiveInfo(finalFile.getPath(), 0);
            PackageInfo installed = pm.getPackageInfo(context.getPackageName(), 0);
            if (apk == null || !context.getPackageName().equals(apk.packageName)
                    || !info.latestVersion.equals(apk.versionName)
                    || PackageInfoCompat.getLongVersionCode(apk) <= PackageInfoCompat.getLongVersionCode(installed)) {
                throw new SecurityException("安装包与当前应用或发布版本不匹配，请查看发布页");
            }
            success = true;
            return finalFile;
        } finally {
            if (activeCall != null) activeCall.set(null);
            if (!success) {
                if (cancelled == null || !cancelled.get()) {
                    client.connectionPool().evictAll();
                }
                cleanupStaleUpdates(context);
            }
        }
    }

    static Intent buildInstallIntent(Context context, File apkFile) {
        Uri contentUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        return intent;
    }

    private static byte[] hexToBytes(String hex) {
        byte[] result = new byte[hex.length() / 2];
        for (int i = 0; i < result.length; i++) {
            result[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return result;
    }
}
