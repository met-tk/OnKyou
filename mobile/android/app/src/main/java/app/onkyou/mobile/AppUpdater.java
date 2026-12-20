package app.onkyou.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.system.Os;
import android.system.OsConstants;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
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
    static final List<String> BUILT_IN_MIRRORS = Collections.unmodifiableList(Arrays.asList(
            "https://hk.gh-proxy.org",
            "https://ghproxy.icu",
            "https://fastfile.asfd.cn",
            "https://gh.monlor.com",
            "https://github.ihnic.com",
            "https://github.880824.xyz",
            "https://gh-proxy.gdpicp.top",
            "https://git.yylx.win"
    ));
    static final List<String> MIRRORHUB_LIST_URLS = Collections.unmodifiableList(Arrays.asList(
            "https://cdn.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json",
            "https://fastly.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json",
            "https://gcore.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json"
    ));
    private static final Set<String> TRUSTED_JSDELIVR_HOSTS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "cdn.jsdelivr.net",
            "fastly.jsdelivr.net",
            "gcore.jsdelivr.net"
    )));
    private static final String TRUSTED_JSDELIVR_PATH = "/gh/mihsian77/MirrorHub@main/active-nodes.json";
    private static final Set<String> SECOND_LEVEL_SUFFIXES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "co.uk", "eu.org", "nyc.mn", "dpdns.org", "xx.kg"
    )));
    private static final String[] RESERVED_HOST_SUFFIXES = {
            ".local", ".internal", ".localhost", ".lan", ".home", ".arpa"
    };
    private static final Pattern PUBLIC_DOMAIN_PATTERN = Pattern.compile("^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$");

    private static final int MAX_REDIRECTS = 5;
    private static final long MAX_RELEASES_JSON_BYTES = 2L * 1024L * 1024L;
    private static final long MAX_CHECKSUMS_BYTES = 256L * 1024L;
    private static final long MAX_MIRROR_LIST_BYTES = 64L * 1024L;
    private static final long MAX_APK_BYTES = 256L * 1024L * 1024L;
    private static final int MIRROR_CONSENSUS_COUNT = 2;
    private static final int MIRROR_CONCURRENCY = 4;
    private static final int MAX_DYNAMIC_MIRRORS = 12;
    private static final int MAX_DOWNLOAD_MIRRORS = 10;
    private static final int MAX_DYNAMIC_DOWNLOAD_MIRRORS = 6;
    private static final long FAILED_MIRROR_COOLDOWN_MS = 5L * 60_000L;
    private static final long PROGRESS_THROTTLE_MS = 120L;
    private static final ConcurrentHashMap<String, Long> RECENT_FAILED_MIRRORS = new ConcurrentHashMap<>();
    static final DownloadPolicy DEFAULT_DOWNLOAD_POLICY = new DownloadPolicy(
            6_000L, 10_000L, 20_000L, 10_000L, 4_000L, 4_000L, 32L * 1024L);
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

    @FunctionalInterface
    interface UrlValidator {
        String validate(String value);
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
        final List<String> mirrorBases;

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
            this(currentVersion, latestVersion, tagName, releaseUrl, notes, publishedAt,
                    assetName, assetSize, assetUrl, checksumUrl, assetSha256, Collections.emptyList());
        }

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
                String assetSha256,
                List<String> mirrorBases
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
            this.mirrorBases = mirrorBases == null
                    ? Collections.emptyList()
                    : Collections.unmodifiableList(new ArrayList<>(mirrorBases));
        }

        UpdateInfo withMirrorBases(List<String> bases) {
            return new UpdateInfo(currentVersion, latestVersion, tagName, releaseUrl, notes, publishedAt,
                    assetName, assetSize, assetUrl, checksumUrl, assetSha256, bases);
        }
    }

    static final class DownloadPolicy {
        final long connectTimeoutMs;
        final long readTimeoutMs;
        final long finalReadTimeoutMs;
        final long responseHeaderTimeoutMs;
        final long lowSpeedGraceMs;
        final long lowSpeedWindowMs;
        final long minBytesPerSec;

        DownloadPolicy(
                long connectTimeoutMs,
                long readTimeoutMs,
                long finalReadTimeoutMs,
                long responseHeaderTimeoutMs,
                long lowSpeedGraceMs,
                long lowSpeedWindowMs,
                long minBytesPerSec
        ) {
            this.connectTimeoutMs = connectTimeoutMs;
            this.readTimeoutMs = readTimeoutMs;
            this.finalReadTimeoutMs = finalReadTimeoutMs;
            this.responseHeaderTimeoutMs = responseHeaderTimeoutMs;
            this.lowSpeedGraceMs = lowSpeedGraceMs;
            this.lowSpeedWindowMs = lowSpeedWindowMs;
            this.minBytesPerSec = minBytesPerSec;
        }
    }

    static void clearRecentFailedMirrors() {
        RECENT_FAILED_MIRRORS.clear();
    }

    private static long monotonicNowMs() {
        return System.nanoTime() / 1_000_000L;
    }

    private static final class SlowDownloadException extends IOException {
        SlowDownloadException(String message) { super(message); }
    }

    private static final class ChecksumMismatchException extends SecurityException {
        ChecksumMismatchException(String message) { super(message); }
    }

    private AppUpdater() {}

    static void cleanupStaleUpdates(Context context) {
        cleanupStaleUpdates(context, null);
    }

    static void cleanupStaleUpdates(Context context, String keepSubdirName) {
        if (context == null) return;
        try {
            File updatesDir = new File(context.getCacheDir(), "updates");
            if (!updatesDir.exists()) return;
            if (keepSubdirName == null || keepSubdirName.isEmpty()) {
                deleteRecursivelySafe(updatesDir);
                return;
            }
            File[] children = updatesDir.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (keepSubdirName.equals(child.getName())) continue;
                    deleteRecursivelySafe(child);
                }
            }
        } catch (Exception ignored) {
            // Best-effort cleanup must never block startup or user flow.
        }
    }

    static void cleanupUpdateSubdir(Context context, String subdirName) {
        if (context == null || subdirName == null || !subdirName.matches("^gen-\\d+$")) return;
        try {
            File updatesDir = new File(context.getCacheDir(), "updates");
            File target = new File(updatesDir, subdirName);
            if (!target.exists()) return;
            String canonicalUpdates = updatesDir.getCanonicalPath() + File.separator;
            if (!isSymbolicLinkSafe(target) && target.getCanonicalPath().startsWith(canonicalUpdates)) {
                deleteRecursivelySafe(target);
            }
        } catch (Exception ignored) {
            // Best-effort cleanup must never block user flow.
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

    static String mirrorApex(String hostname) {
        if (hostname == null) return "";
        String host = hostname.trim().toLowerCase(Locale.ROOT);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        String[] parts = host.split("\\.");
        if (parts.length <= 2) return host;
        String tail2 = parts[parts.length - 2] + "." + parts[parts.length - 1];
        if (SECOND_LEVEL_SUFFIXES.contains(tail2) && parts.length >= 3) {
            return parts[parts.length - 3] + "." + tail2;
        }
        return tail2;
    }

    static String validateMirrorBase(String value) {
        if (value == null) throw new SecurityException("镜像地址无效");
        String trimmed = value.trim();
        if (trimmed.isEmpty() || trimmed.contains("?") || trimmed.contains("#")
                || trimmed.matches("(?i)^https://[^/?#]*@.*")) {
            throw new SecurityException("镜像地址不能包含查询参数、片段或凭据");
        }
        HttpUrl url = HttpUrl.parse(trimmed);
        if (url == null
                || !"https".equalsIgnoreCase(url.scheme())
                || url.port() != 443
                || !url.username().isEmpty()
                || !url.password().isEmpty()
                || url.query() != null
                || url.fragment() != null) {
            throw new SecurityException("镜像地址不符合安全要求");
        }
        String path = url.encodedPath();
        if (!"/".equals(path) && !path.isEmpty()) {
            throw new SecurityException("镜像地址不能包含路径");
        }
        String host = url.host().toLowerCase(Locale.ROOT);
        if (!PUBLIC_DOMAIN_PATTERN.matcher(host).matches() || "localhost".equals(host)) {
            throw new SecurityException("镜像域名无效");
        }
        for (String suffix : RESERVED_HOST_SUFFIXES) {
            if (host.endsWith(suffix)) throw new SecurityException("镜像域名无效");
        }
        if ("github.com".equals(host) || host.endsWith(".github.com")
                || "githubusercontent.com".equals(host) || host.endsWith(".githubusercontent.com")
                || "jsdelivr.net".equals(host) || host.endsWith(".jsdelivr.net")) {
            throw new SecurityException("镜像地址不能指向官方域名");
        }
        return "https://" + host;
    }

    static String trustedJsDelivrUrl(String value) {
        if (value == null || value.matches("(?i)^https://[^/?#]*@.*")) {
            throw new SecurityException("动态节点列表地址不受信任");
        }
        HttpUrl url = HttpUrl.parse(value);
        if (url == null
                || !"https".equalsIgnoreCase(url.scheme())
                || url.port() != 443
                || !url.username().isEmpty()
                || !url.password().isEmpty()
                || !TRUSTED_JSDELIVR_HOSTS.contains(url.host().toLowerCase(Locale.ROOT))
                || !TRUSTED_JSDELIVR_PATH.equals(url.encodedPath())
                || url.query() != null
                || url.fragment() != null) {
            throw new SecurityException("动态节点列表地址不受信任");
        }
        return url.toString();
    }

    static String trustedMirrorRequestUrl(String value, String mirrorBase) {
        String base = validateMirrorBase(mirrorBase);
        HttpUrl baseUrl = HttpUrl.parse(base);
        if (value == null || value.matches("(?i)^https://[^/?#]*@.*")) {
            throw new SecurityException("镜像请求不允许包含凭据");
        }
        HttpUrl url = HttpUrl.parse(value);
        if (baseUrl == null || url == null
                || !"https".equalsIgnoreCase(url.scheme())
                || url.port() != 443
                || !url.username().isEmpty()
                || !url.password().isEmpty()
                || !baseUrl.host().equalsIgnoreCase(url.host())) {
            throw new SecurityException("镜像请求不允许跨站重定向");
        }
        return url.toString();
    }

    static List<String> parseMirrorHubNodes(JSONObject json, Set<String> excludedApexes) {
        if (json == null) return Collections.emptyList();
        JSONArray nodes = json.optJSONArray("nodes");
        if (nodes == null) return Collections.emptyList();
        final class DynamicNode {
            final String base;
            final String apex;
            final double latency;

            DynamicNode(String base, String apex, double latency) {
                this.base = base;
                this.apex = apex;
                this.latency = latency;
            }
        }
        List<DynamicNode> candidates = new ArrayList<>();
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject node = nodes.optJSONObject(i);
            if (node == null) continue;
            Object verified = node.opt("verified");
            if (!"universal_proxy".equals(node.optString("category"))
                    || !(verified instanceof Boolean) || !((Boolean) verified)) continue;
            JSONArray caps = node.optJSONArray("capabilities");
            if (caps == null) continue;
            boolean supportsRelease = false;
            for (int j = 0; j < caps.length(); j++) {
                if ("release".equals(caps.optString(j))) {
                    supportsRelease = true;
                    break;
                }
            }
            if (!supportsRelease) continue;
            String domain = node.optString("domain", "").trim();
            if (domain.isEmpty()) continue;
            String base;
            try {
                base = validateMirrorBase("https://" + domain);
            } catch (Exception ignored) {
                continue;
            }
            HttpUrl parsed = HttpUrl.parse(base);
            if (parsed == null) continue;
            double latency = node.optDouble("latency_ms", Double.MAX_VALUE);
            if (Double.isNaN(latency) || latency < 0) latency = Double.MAX_VALUE;
            candidates.add(new DynamicNode(base, mirrorApex(parsed.host()), latency));
        }
        candidates.sort(Comparator.comparingDouble(a -> a.latency));
        Set<String> seen = new HashSet<>(excludedApexes == null ? Collections.<String>emptySet() : excludedApexes);
        List<String> result = new ArrayList<>();
        for (DynamicNode item : candidates) {
            if (!seen.add(item.apex)) continue;
            result.add(item.base);
            if (result.size() >= MAX_DYNAMIC_MIRRORS) break;
        }
        return result;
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
        return executeWithRedirects(client, startUrl, accept, userAgent, activeCall, AppUpdater::trustedUpdateUrl, null);
    }

    private static Response executeWithRedirects(
            OkHttpClient client,
            String startUrl,
            String accept,
            String userAgent,
            AtomicReference<Call> activeCall,
            UrlValidator validator
    ) throws IOException {
        return executeWithRedirects(client, startUrl, accept, userAgent, activeCall, validator, null);
    }

    private static Response executeWithRedirects(
            OkHttpClient client,
            String startUrl,
            String accept,
            String userAgent,
            AtomicReference<Call> activeCall,
            UrlValidator validator,
            AtomicBoolean cancelled
    ) throws IOException {
        return executeWithRedirects(client, startUrl, accept, userAgent, activeCall, null, validator, cancelled);
    }

    private static Response executeWithRedirects(
            OkHttpClient client,
            String startUrl,
            String accept,
            String userAgent,
            AtomicReference<Call> activeCall,
            AtomicReference<Call> candidateCall,
            UrlValidator validator,
            AtomicBoolean cancelled
    ) throws IOException {
        String current = validator.validate(startUrl);
        for (int redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
            if ((cancelled != null && cancelled.get()) || Thread.currentThread().isInterrupted()) {
                throw new IOException("更新请求已取消");
            }
            Request request = new Request.Builder()
                    .url(current)
                    .header("Accept", accept)
                    .header("User-Agent", userAgent)
                    .get()
                    .build();
            Call call = client.newCall(request);
            if (candidateCall != null) candidateCall.set(call);
            if (activeCall != null) activeCall.set(call);
            if ((cancelled != null && cancelled.get()) || Thread.currentThread().isInterrupted()) {
                call.cancel();
                throw new IOException("更新请求已取消");
            }
            Response response = call.execute();
            int code = response.code();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = response.header("Location");
                response.close();
                if ((cancelled != null && cancelled.get()) || Thread.currentThread().isInterrupted()) {
                    throw new IOException("更新请求已取消");
                }
                if (location == null || location.trim().isEmpty()) {
                    throw new InvalidResponse("更新重定向缺少目标地址");
                }
                HttpUrl resolved = HttpUrl.parse(current).resolve(location);
                if (resolved == null) throw new InvalidResponse("更新重定向地址无效");
                current = validator.validate(resolved.toString());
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

    private static final class MirrorVote {
        final String mirrorBase;
        final String apex;
        final String key;
        final UpdateInfo info;

        MirrorVote(String mirrorBase, String apex, String key, UpdateInfo info) {
            this.mirrorBase = mirrorBase;
            this.apex = apex;
            this.key = key;
            this.info = info;
        }
    }

    private static final class MirrorConsensusResult {
        final boolean matched;
        final UpdateInfo info;

        MirrorConsensusResult(boolean matched, UpdateInfo info) {
            this.matched = matched;
            this.info = info;
        }
    }

    private static MirrorVote probeMirrorManifest(
            OkHttpClient mirrorClient,
            String mirrorBase,
            String currentVersion,
            AtomicReference<Call> callRef,
            AtomicBoolean batchCancelled
    ) {
        try {
            if (batchCancelled.get() || Thread.currentThread().isInterrupted()) return null;
            String url = mirrorBase + "/" + RELEASES_FALLBACK_URL;
            JSONArray manifest;
            try (Response res = executeWithRedirects(
                    mirrorClient,
                    url,
                    "*/*",
                    "OnKyou-Android/" + currentVersion,
                    callRef,
                    target -> trustedMirrorRequestUrl(target, mirrorBase),
                    batchCancelled)) {
                manifest = new JSONArray(new String(readLimitedBytes(res, MAX_RELEASES_JSON_BYTES), StandardCharsets.UTF_8));
            }
            if (batchCancelled.get() || Thread.currentThread().isInterrupted()) return null;
            UpdateInfo latestAny = selectUpdate("0.0.0", manifest, true);
            if (latestAny == null) return null;
            UpdateInfo found = selectUpdate(currentVersion, manifest, false);
            if (found != null && found.assetSha256 == null) return null;
            HttpUrl baseUrl = HttpUrl.parse(mirrorBase);
            if (baseUrl == null) return null;
            String key = found != null
                    ? "update:" + found.tagName + "|" + found.latestVersion + "|" + found.assetName + "|" + found.assetSha256.toLowerCase(Locale.ROOT)
                    : "uptodate:" + latestAny.tagName + "|" + latestAny.latestVersion;
            return new MirrorVote(mirrorBase, mirrorApex(baseUrl.host()), key, found);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static List<String> fetchDynamicMirrors(
            OkHttpClient listClient,
            List<String> mirrorListUrls,
            String currentVersion,
            Set<String> excludedApexes,
            AtomicReference<Call> activeCall,
            AtomicBoolean cancelled
    ) {
        for (String listUrl : mirrorListUrls) {
            if ((cancelled != null && cancelled.get()) || Thread.currentThread().isInterrupted()) {
                return Collections.emptyList();
            }
            try (Response res = executeWithRedirects(
                    listClient,
                    listUrl,
                    "application/json",
                    "OnKyou-Android/" + currentVersion,
                    activeCall,
                    null,
                    AppUpdater::trustedJsDelivrUrl,
                    cancelled)) {
                JSONObject json = new JSONObject(new String(readLimitedBytes(res, MAX_MIRROR_LIST_BYTES), StandardCharsets.UTF_8));
                List<String> nodes = parseMirrorHubNodes(json, excludedApexes);
                if (!nodes.isEmpty()) return nodes;
            } catch (Exception ignored) {
                if ((cancelled != null && cancelled.get()) || Thread.currentThread().isInterrupted()) {
                    return Collections.emptyList();
                }
            }
        }
        return Collections.emptyList();
    }

    private static MirrorConsensusResult findUpdateViaMirrors(
            OkHttpClient client,
            String currentVersion,
            List<String> rawBuiltInMirrors,
            List<String> mirrorListUrls,
            AtomicReference<Call> activeCall
    ) {
        List<String> validBuiltIns = new ArrayList<>();
        for (String item : rawBuiltInMirrors) {
            try { validBuiltIns.add(validateMirrorBase(item)); } catch (Exception ignored) {}
        }
        OkHttpClient mirrorClient = client.newBuilder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .callTimeout(12, TimeUnit.SECONDS)
                .build();
        OkHttpClient listClient = client.newBuilder()
                .connectTimeout(6, TimeUnit.SECONDS)
                .readTimeout(6, TimeUnit.SECONDS)
                .callTimeout(8, TimeUnit.SECONDS)
                .build();

        Map<String, List<MirrorVote>> votes = new HashMap<>();
        Set<String> triedApexes = new HashSet<>();
        Set<String> failedMirrors = new HashSet<>();

        MirrorConsensusResult builtInResult = probeMirrorBatches(
                mirrorClient, validBuiltIns, validBuiltIns, currentVersion, votes, triedApexes, failedMirrors);
        if (builtInResult.matched) return builtInResult;

        if (Thread.currentThread().isInterrupted()) return new MirrorConsensusResult(false, null);
        List<String> dynamicMirrors = fetchDynamicMirrors(listClient, mirrorListUrls, currentVersion, triedApexes, activeCall, null);
        if (!dynamicMirrors.isEmpty()) {
            return probeMirrorBatches(mirrorClient, dynamicMirrors, validBuiltIns, currentVersion, votes, triedApexes, failedMirrors);
        }
        return new MirrorConsensusResult(false, null);
    }

    private static MirrorConsensusResult probeMirrorBatches(
            OkHttpClient mirrorClient,
            List<String> candidates,
            List<String> validBuiltIns,
            String currentVersion,
            Map<String, List<MirrorVote>> votes,
            Set<String> triedApexes,
            Set<String> failedMirrors
    ) {
        for (int i = 0; i < candidates.size(); i += MIRROR_CONCURRENCY) {
            if (Thread.currentThread().isInterrupted()) return new MirrorConsensusResult(false, null);
            List<String> batch = candidates.subList(i, Math.min(candidates.size(), i + MIRROR_CONCURRENCY));
            for (String base : batch) {
                HttpUrl parsed = HttpUrl.parse(base);
                if (parsed != null) triedApexes.add(mirrorApex(parsed.host()));
            }
            ExecutorService executor = Executors.newFixedThreadPool(Math.min(MIRROR_CONCURRENCY, batch.size()));
            ExecutorCompletionService<MirrorVote> completion = new ExecutorCompletionService<>(executor);
            AtomicBoolean batchCancelled = new AtomicBoolean(false);
            List<AtomicReference<Call>> callRefs = new CopyOnWriteArrayList<>();
            Map<Future<MirrorVote>, String> futureToBase = new HashMap<>();
            try {
                for (String base : batch) {
                    AtomicReference<Call> callRef = new AtomicReference<>();
                    callRefs.add(callRef);
                    Future<MirrorVote> f = completion.submit(() -> probeMirrorManifest(mirrorClient, base, currentVersion, callRef, batchCancelled));
                    futureToBase.put(f, base);
                }
                for (int done = 0; done < batch.size(); done++) {
                    Future<MirrorVote> finished = completion.take();
                    String base = futureToBase.get(finished);
                    MirrorVote vote = null;
                    try { vote = finished.get(); } catch (Exception ignored) {}
                    if (vote == null) {
                        if (base != null && !batchCancelled.get()) failedMirrors.add(base);
                        continue;
                    }
                    List<MirrorVote> bucket = votes.computeIfAbsent(vote.key, k -> new ArrayList<>());
                    boolean alreadyVoted = false;
                    for (MirrorVote existing : bucket) {
                        if (existing.apex.equals(vote.apex)) {
                            alreadyVoted = true;
                            break;
                        }
                    }
                    if (!alreadyVoted) bucket.add(vote);
                    if (bucket.size() >= MIRROR_CONSENSUS_COUNT) {
                        batchCancelled.set(true);
                        for (AtomicReference<Call> ref : callRefs) {
                            Call c = ref.get();
                            if (c != null) c.cancel();
                        }
                        UpdateInfo winner = bucket.get(0).info;
                        if (winner == null) return new MirrorConsensusResult(true, null);
                        Set<String> downloadBases = new LinkedHashSet<>();
                        for (MirrorVote v : bucket) downloadBases.add(v.mirrorBase);
                        for (String b : validBuiltIns) {
                            if (!failedMirrors.contains(b)) downloadBases.add(b);
                            if (downloadBases.size() >= MAX_DOWNLOAD_MIRRORS) break;
                        }
                        List<String> limited = new ArrayList<>(downloadBases);
                        if (limited.size() > MAX_DOWNLOAD_MIRRORS) {
                            limited = limited.subList(0, MAX_DOWNLOAD_MIRRORS);
                        }
                        return new MirrorConsensusResult(true, winner.withMirrorBases(limited));
                    }
                }
            } catch (InterruptedException interrupted) {
                batchCancelled.set(true);
                Thread.currentThread().interrupt();
                return new MirrorConsensusResult(false, null);
            } finally {
                batchCancelled.set(true);
                for (AtomicReference<Call> ref : callRefs) {
                    Call c = ref.get();
                    if (c != null) c.cancel();
                }
                executor.shutdownNow();
            }
        }
        return new MirrorConsensusResult(false, null);
    }

    static UpdateInfo checkForUpdates(String currentVersion, AtomicReference<Call> activeCall) throws Exception {
        return checkForUpdates(currentVersion, activeCall, buildHttpClient(), BUILT_IN_MIRRORS, MIRRORHUB_LIST_URLS);
    }

    static UpdateInfo checkForUpdates(String currentVersion, AtomicReference<Call> activeCall, OkHttpClient client) throws Exception {
        return checkForUpdates(currentVersion, activeCall, client, BUILT_IN_MIRRORS, MIRRORHUB_LIST_URLS);
    }

    static UpdateInfo checkForUpdates(
            String currentVersion,
            AtomicReference<Call> activeCall,
            OkHttpClient client,
            List<String> builtInMirrors,
            List<String> mirrorListUrls
    ) throws Exception {
        OkHttpClient metaClient = client.newBuilder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .callTimeout(12, TimeUnit.SECONDS)
                .build();
        try {
            return selectUpdate(currentVersion, fetchReleases(metaClient, RELEASES_API_URL, currentVersion, activeCall));
        } catch (IOException apiError) {
            Call request = activeCall == null ? null : activeCall.get();
            if (apiError instanceof InvalidResponse || (activeCall != null && (request == null || request.isCanceled()))) {
                throw apiError;
            }
            client.connectionPool().evictAll();
            Exception fallbackErrorToSuppress = null;
            try {
                JSONArray manifest = fetchReleases(metaClient, RELEASES_FALLBACK_URL, currentVersion, activeCall);
                return selectUpdate(currentVersion, manifest, true);
            } catch (Exception fallbackError) {
                fallbackErrorToSuppress = fallbackError;
                if (fallbackError instanceof InvalidResponse
                        || fallbackError instanceof SecurityException
                        || fallbackError instanceof JSONException
                        || fallbackError instanceof IllegalArgumentException) {
                    apiError.addSuppressed(fallbackError);
                    throw apiError;
                }
                Call fallbackRequest = activeCall == null ? null : activeCall.get();
                if (activeCall != null && (fallbackRequest == null || fallbackRequest.isCanceled())) {
                    apiError.addSuppressed(fallbackError);
                    throw apiError;
                }
                client.connectionPool().evictAll();
            }
            MirrorConsensusResult consensus = findUpdateViaMirrors(client, currentVersion, builtInMirrors, mirrorListUrls, activeCall);
            if (consensus.matched) return consensus.info;
            if (fallbackErrorToSuppress != null) apiError.addSuppressed(fallbackErrorToSuppress);
            throw apiError;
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

    private static void downloadFromCandidate(
            OkHttpClient client,
            ScheduledExecutorService watchdog,
            DownloadPolicy policy,
            boolean allowLowSpeedAbort,
            File partFile,
            File finalFile,
            String assetName,
            long assetSize,
            String assetUrl,
            String checksumUrl,
            String knownSha,
            AtomicReference<String> resolvedShaRef,
            String userAgent,
            UrlValidator validator,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall
    ) throws Exception {
        if (partFile.exists()) partFile.delete();
        if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");

        long effectiveReadTimeoutMs = allowLowSpeedAbort ? policy.readTimeoutMs : policy.finalReadTimeoutMs;
        long tickMs = Math.max(20L, Math.min(250L, Math.min(policy.responseHeaderTimeoutMs, effectiveReadTimeoutMs) / 4L));

        AtomicReference<Call> candidateCall = new AtomicReference<>();
        AtomicBoolean headersReady = new AtomicBoolean(false);
        AtomicBoolean streamFinished = new AtomicBoolean(false);
        AtomicBoolean headerTimedOut = new AtomicBoolean(false);
        AtomicBoolean readTimedOut = new AtomicBoolean(false);
        AtomicBoolean slowAborted = new AtomicBoolean(false);
        java.util.concurrent.atomic.AtomicLong headerDeadlineMs = new java.util.concurrent.atomic.AtomicLong(
                monotonicNowMs() + policy.responseHeaderTimeoutMs);
        java.util.concurrent.atomic.AtomicLong streamStartMs = new java.util.concurrent.atomic.AtomicLong(0L);
        java.util.concurrent.atomic.AtomicLong lastReadMs = new java.util.concurrent.atomic.AtomicLong(0L);
        java.util.concurrent.atomic.AtomicLong totalBytesRead = new java.util.concurrent.atomic.AtomicLong(0L);
        java.util.concurrent.atomic.AtomicLong windowStartMs = new java.util.concurrent.atomic.AtomicLong(0L);
        java.util.concurrent.atomic.AtomicLong windowStartBytes = new java.util.concurrent.atomic.AtomicLong(0L);

        ScheduledFuture<?> guardTask = watchdog.scheduleAtFixedRate(() -> {
            if (streamFinished.get()) return;
            if (cancelled != null && cancelled.get()) {
                Call c = candidateCall.get();
                if (c != null) c.cancel();
                return;
            }
            long now = monotonicNowMs();
            if (!headersReady.get()) {
                if (now >= headerDeadlineMs.get()) {
                    headerTimedOut.set(true);
                    Call c = candidateCall.get();
                    if (c != null) c.cancel();
                }
                return;
            }
            if (now - lastReadMs.get() >= effectiveReadTimeoutMs) {
                readTimedOut.set(true);
                Call c = candidateCall.get();
                if (c != null) c.cancel();
                return;
            }
            if (allowLowSpeedAbort && policy.minBytesPerSec > 0L) {
                long started = streamStartMs.get();
                if (started > 0L && now - started >= policy.lowSpeedGraceMs) {
                    long ws = windowStartMs.get();
                    if (ws == 0L) {
                        windowStartMs.set(now);
                        windowStartBytes.set(totalBytesRead.get());
                    } else {
                        long elapsed = now - ws;
                        if (elapsed >= policy.lowSpeedWindowMs) {
                            long bytesInWindow = totalBytesRead.get() - windowStartBytes.get();
                            long bytesPerSec = (bytesInWindow * 1000L) / Math.max(1L, elapsed);
                            if (bytesPerSec < policy.minBytesPerSec) {
                                slowAborted.set(true);
                                Call c = candidateCall.get();
                                if (c != null) c.cancel();
                            } else {
                                windowStartMs.set(now);
                                windowStartBytes.set(totalBytesRead.get());
                            }
                        }
                    }
                }
            }
        }, tickMs, tickMs, TimeUnit.MILLISECONDS);

        try {
            String expectedSha = knownSha;
            if (expectedSha == null) {
                if (checksumUrl == null || checksumUrl.isEmpty()) {
                    throw new IOException("缺少安装包 SHA-256 校验值");
                }
                headerDeadlineMs.set(monotonicNowMs() + policy.responseHeaderTimeoutMs);
                try (Response sumRes = executeWithRedirects(client, checksumUrl, "*/*", userAgent,
                        activeCall, candidateCall, validator, cancelled)) {
                    if (headerTimedOut.get()) throw new IOException("下载源连接超时");
                    byte[] sumBytes = readLimitedBytes(sumRes, MAX_CHECKSUMS_BYTES);
                    expectedSha = parseSha256Sums(new String(sumBytes, StandardCharsets.UTF_8), assetName);
                    if (expectedSha == null) {
                        throw new IOException("校验清单中缺少 APK 的 SHA-256 校验值");
                    }
                    if (resolvedShaRef != null) resolvedShaRef.set(expectedSha);
                } catch (IOException err) {
                    if (cancelled != null && cancelled.get()) throw err;
                    if (headerTimedOut.get()) throw new IOException("下载源连接超时", err);
                    throw err;
                }
            }

            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");
            headerDeadlineMs.set(monotonicNowMs() + policy.responseHeaderTimeoutMs);
            if (progressCallback != null) {
                progressCallback.onProgress(0L, Math.max(0L, assetSize), null);
            }

            try (Response apkRes = executeWithRedirects(client, assetUrl, "*/*", userAgent,
                    activeCall, candidateCall, validator, cancelled)) {
                if (headerTimedOut.get()) throw new IOException("下载源连接超时");
                if (apkRes.body() == null) throw new InvalidResponse("安装包响应内容为空");
                long headerLen = apkRes.body().contentLength();
                long totalBytes = headerLen > 0 ? headerLen : Math.max(0L, assetSize);
                if (totalBytes > MAX_APK_BYTES) {
                    throw new InvalidResponse("APK 安装包体积超出安全限制");
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long nowInit = monotonicNowMs();
                streamStartMs.set(nowInit);
                lastReadMs.set(nowInit);
                headersReady.set(true);

                if (cancelled != null && cancelled.get()) {
                    throw new IOException("用户取消更新");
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
                        if (slowAborted.get()) {
                            throw new SlowDownloadException("下载源速度过慢，正在切换");
                        }
                        if (readTimedOut.get()) {
                            throw new IOException("下载源响应停滞");
                        }
                        received += count;
                        totalBytesRead.set(received);
                        long now = monotonicNowMs();
                        lastReadMs.set(now);
                        if (received > MAX_APK_BYTES) {
                            throw new InvalidResponse("APK 安装包体积超出安全限制");
                        }
                        digest.update(buffer, 0, count);
                        out.write(buffer, 0, count);

                        if (progressCallback != null && (lastEmitMs == 0L || now - lastEmitMs >= PROGRESS_THROTTLE_MS)) {
                            lastEmitMs = now;
                            Integer pct = totalBytes > 0 ? Math.min(99, (int) Math.round((received * 100.0) / totalBytes)) : null;
                            progressCallback.onProgress(received, totalBytes, pct);
                        }
                    }
                    if (cancelled != null && cancelled.get()) {
                        throw new IOException("用户取消更新");
                    }
                    if (slowAborted.get()) {
                        throw new SlowDownloadException("下载源速度过慢，正在切换");
                    }
                    if (readTimedOut.get()) {
                        throw new IOException("下载源响应停滞");
                    }
                    out.getFD().sync();
                }

                streamFinished.set(true);
                if (progressCallback != null) {
                    progressCallback.onProgress(received, totalBytes > 0 ? totalBytes : received, 100);
                }

                byte[] actualBytes = digest.digest();
                byte[] expectedBytes = hexToBytes(expectedSha);
                if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
                    throw new ChecksumMismatchException("安装包 SHA-256 校验失败，文件可能已损坏");
                }
            } catch (IOException err) {
                if (cancelled != null && cancelled.get()) throw err;
                if (slowAborted.get()) throw new SlowDownloadException("下载源速度过慢，正在切换");
                if (readTimedOut.get()) throw new IOException("下载源响应停滞", err);
                if (headerTimedOut.get()) throw new IOException("下载源连接超时", err);
                throw err;
            }

            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");
            if (finalFile.exists()) finalFile.delete();
            if (!partFile.renameTo(finalFile)) {
                throw new InvalidResponse("无法保存已校验的安装包");
            }
        } finally {
            streamFinished.set(true);
            guardTask.cancel(false);
            if (activeCall != null) {
                Call c = candidateCall.get();
                if (c != null) activeCall.compareAndSet(c, null);
            }
        }
    }

    static File downloadVerifiedFile(
            File updatesDir,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall,
            OkHttpClient client,
            List<String> builtInMirrors,
            List<String> mirrorListUrls,
            DownloadPolicy policy
    ) throws Exception {
        if (updatesDir == null || info == null) throw new IllegalArgumentException("更新参数无效");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IOException("无法创建临时更新目录");
        }
        DownloadPolicy effectivePolicy = policy != null ? policy : DEFAULT_DOWNLOAD_POLICY;
        OkHttpClient downloadClient = client.newBuilder()
                .connectTimeout(effectivePolicy.connectTimeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(effectivePolicy.finalReadTimeoutMs, TimeUnit.MILLISECONDS)
                .build();
        OkHttpClient listClient = client.newBuilder()
                .connectTimeout(6, TimeUnit.SECONDS)
                .readTimeout(6, TimeUnit.SECONDS)
                .callTimeout(8, TimeUnit.SECONDS)
                .build();
        ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "onkyou-update-watchdog");
            t.setDaemon(true);
            return t;
        });

        String userAgent = "OnKyou-Android/" + info.currentVersion;
        try {
            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");

            if (info.assetName == null || info.assetName.isEmpty()
                    || info.assetName.contains("/") || info.assetName.contains("\\")
                    || info.assetName.contains("..")) {
                throw new SecurityException("非法安装包文件名");
            }
            String canonicalDir = updatesDir.getCanonicalPath() + File.separator;
            File partFile = new File(updatesDir, info.assetName + ".part");
            File finalFile = new File(updatesDir, info.assetName);
            if (!partFile.getCanonicalPath().startsWith(canonicalDir)
                    || !finalFile.getCanonicalPath().startsWith(canonicalDir)) {
                throw new SecurityException("非法安装包文件名");
            }

            List<String> safeBuiltIns = builtInMirrors != null ? builtInMirrors : Collections.emptyList();
            List<String> safeMirrorLists = mirrorListUrls != null ? mirrorListUrls : Collections.emptyList();
            boolean hasMirrorLists = !safeMirrorLists.isEmpty();

            if (!info.mirrorBases.isEmpty()) {
                List<String> combined = new ArrayList<>(info.mirrorBases);
                combined.addAll(safeBuiltIns);
                List<String> primary = orderMirrorsByHealth(combined);
                Set<String> triedApexes = new HashSet<>();
                AtomicReference<String> lastSlowMirrorRef = new AtomicReference<>();
                Exception lastMirrorError = null;
                boolean canTryOfficialLast = info.assetUrl != null && !info.assetUrl.isEmpty();
                try {
                    tryMirrorDownloads(downloadClient, watchdog, effectivePolicy, partFile, finalFile, info,
                            info.assetSha256, primary, MAX_DOWNLOAD_MIRRORS, hasMirrorLists || canTryOfficialLast,
                            triedApexes, lastSlowMirrorRef, userAgent, progressCallback, cancelled, activeCall);
                    return finalFile;
                } catch (Exception primaryError) {
                    if (cancelled != null && cancelled.get()) throw primaryError;
                    lastMirrorError = primaryError;
                }
                if (info.assetSha256 != null && hasMirrorLists && (cancelled == null || !cancelled.get())) {
                    List<String> dynamicBases = orderMirrorsByHealth(
                            fetchDynamicMirrors(listClient, safeMirrorLists, info.currentVersion, triedApexes, activeCall, cancelled));
                    if (!dynamicBases.isEmpty()) {
                        try {
                            tryMirrorDownloads(downloadClient, watchdog, effectivePolicy, partFile, finalFile, info,
                                    info.assetSha256, dynamicBases, MAX_DYNAMIC_DOWNLOAD_MIRRORS, canTryOfficialLast,
                                    triedApexes, lastSlowMirrorRef, userAgent, progressCallback, cancelled, activeCall);
                            return finalFile;
                        } catch (Exception dynError) {
                            if (cancelled != null && cancelled.get()) throw dynError;
                            lastMirrorError = dynError;
                        }
                    }
                }
                if (canTryOfficialLast && (cancelled == null || !cancelled.get())) {
                    downloadClient.connectionPool().evictAll();
                    if (progressCallback != null) {
                        progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
                    }
                    try {
                        downloadFromCandidate(downloadClient, watchdog, effectivePolicy, false,
                                partFile, finalFile, info.assetName, info.assetSize, info.assetUrl, info.checksumUrl,
                                info.assetSha256, null, userAgent, AppUpdater::trustedUpdateUrl,
                                progressCallback, cancelled, activeCall);
                        return finalFile;
                    } catch (Exception officialLastError) {
                        if (cancelled != null && cancelled.get()) throw officialLastError;
                        if (lastMirrorError != null) officialLastError.addSuppressed(lastMirrorError);
                        lastMirrorError = officialLastError;
                    }
                }
                String slowRetry = lastSlowMirrorRef.get();
                if (slowRetry != null && info.assetSha256 != null && (cancelled == null || !cancelled.get())) {
                    downloadClient.connectionPool().evictAll();
                    if (progressCallback != null) {
                        progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
                    }
                    try {
                        downloadFromCandidate(downloadClient, watchdog, effectivePolicy, false,
                                partFile, finalFile, info.assetName, info.assetSize,
                                slowRetry + "/" + info.assetUrl, null, info.assetSha256, null, userAgent,
                                target -> trustedMirrorRequestUrl(target, slowRetry),
                                progressCallback, cancelled, activeCall);
                        RECENT_FAILED_MIRRORS.remove(slowRetry);
                        return finalFile;
                    } catch (Exception retryErr) {
                        if (cancelled != null && cancelled.get()) throw retryErr;
                        if (lastMirrorError != null) retryErr.addSuppressed(lastMirrorError);
                        throw retryErr;
                    }
                }
                throw lastMirrorError != null ? lastMirrorError : new IOException("所有下载源均失败");
            }

            List<String> orderedBuiltIns = orderMirrorsByHealth(safeBuiltIns);
            boolean hasMirrorTargets = !orderedBuiltIns.isEmpty() || hasMirrorLists;
            boolean allowOfficialLowSpeed = hasMirrorTargets && info.assetSha256 != null;
            AtomicReference<String> resolvedShaRef = new AtomicReference<>(info.assetSha256);

            if (progressCallback != null) {
                progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
            }
            try {
                downloadFromCandidate(downloadClient, watchdog, effectivePolicy, allowOfficialLowSpeed,
                        partFile, finalFile, info.assetName, info.assetSize, info.assetUrl, info.checksumUrl,
                        info.assetSha256, resolvedShaRef, userAgent, AppUpdater::trustedUpdateUrl,
                        progressCallback, cancelled, activeCall);
                return finalFile;
            } catch (Exception officialError) {
                String fallbackSha = resolvedShaRef.get();
                boolean isFallbackableError = (officialError instanceof IOException)
                        || (officialError instanceof ChecksumMismatchException);
                boolean canMirrorFallback = isFallbackableError
                        && (cancelled == null || !cancelled.get())
                        && fallbackSha != null
                        && hasMirrorTargets;
                if (!canMirrorFallback) throw officialError;
                downloadClient.connectionPool().evictAll();
                Set<String> triedApexes = new HashSet<>();
                AtomicReference<String> lastSlowMirrorRef = new AtomicReference<>();
                Exception lastMirrorError = null;
                boolean triedDynamic = false;
                if (!orderedBuiltIns.isEmpty()) {
                    try {
                        tryMirrorDownloads(downloadClient, watchdog, effectivePolicy, partFile, finalFile, info,
                                fallbackSha, orderedBuiltIns, MAX_DOWNLOAD_MIRRORS, hasMirrorLists,
                                triedApexes, lastSlowMirrorRef, userAgent, progressCallback, cancelled, activeCall);
                        return finalFile;
                    } catch (Exception mirrorError) {
                        if (cancelled != null && cancelled.get()) throw mirrorError;
                        lastMirrorError = mirrorError;
                    }
                }
                if (hasMirrorLists && (cancelled == null || !cancelled.get())) {
                    List<String> dynamicBases = orderMirrorsByHealth(
                            fetchDynamicMirrors(listClient, safeMirrorLists, info.currentVersion, triedApexes, activeCall, cancelled));
                    if (!dynamicBases.isEmpty()) {
                        triedDynamic = true;
                        try {
                            tryMirrorDownloads(downloadClient, watchdog, effectivePolicy, partFile, finalFile, info,
                                    fallbackSha, dynamicBases, MAX_DYNAMIC_DOWNLOAD_MIRRORS, false,
                                    triedApexes, lastSlowMirrorRef, userAgent, progressCallback, cancelled, activeCall);
                            return finalFile;
                        } catch (Exception dynError) {
                            if (cancelled != null && cancelled.get()) throw dynError;
                            lastMirrorError = dynError;
                        }
                    }
                }
                String slowRetry = !triedDynamic ? lastSlowMirrorRef.get() : null;
                if (slowRetry != null && (cancelled == null || !cancelled.get())) {
                    downloadClient.connectionPool().evictAll();
                    if (progressCallback != null) {
                        progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
                    }
                    try {
                        downloadFromCandidate(downloadClient, watchdog, effectivePolicy, false,
                                partFile, finalFile, info.assetName, info.assetSize,
                                slowRetry + "/" + info.assetUrl, null, fallbackSha, null, userAgent,
                                target -> trustedMirrorRequestUrl(target, slowRetry),
                                progressCallback, cancelled, activeCall);
                        RECENT_FAILED_MIRRORS.remove(slowRetry);
                        return finalFile;
                    } catch (Exception retryErr) {
                        if (cancelled != null && cancelled.get()) throw retryErr;
                        lastMirrorError = retryErr;
                    }
                }
                if (lastMirrorError != null) officialError.addSuppressed(lastMirrorError);
                throw officialError;
            }
        } finally {
            watchdog.shutdownNow();
        }
    }

    static File downloadAndVerifyApk(
            Context context,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall
    ) throws Exception {
        return downloadAndVerifyApk(context, info, progressCallback, cancelled, activeCall,
                buildHttpClient(), BUILT_IN_MIRRORS, MIRRORHUB_LIST_URLS, DEFAULT_DOWNLOAD_POLICY, null);
    }

    static File downloadAndVerifyApk(
            Context context,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall,
            OkHttpClient client,
            List<String> builtInMirrors
    ) throws Exception {
        return downloadAndVerifyApk(context, info, progressCallback, cancelled, activeCall,
                client, builtInMirrors, MIRRORHUB_LIST_URLS, DEFAULT_DOWNLOAD_POLICY, null);
    }

    static File downloadAndVerifyApk(
            Context context,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall,
            OkHttpClient client,
            List<String> builtInMirrors,
            List<String> mirrorListUrls,
            DownloadPolicy policy,
            String updateSubdirName
    ) throws Exception {
        if (context == null || info == null) throw new IllegalArgumentException("更新参数无效");
        File updatesRoot = new File(context.getCacheDir(), "updates");
        File updatesDir;
        if (updateSubdirName != null && !updateSubdirName.isEmpty()) {
            if (!updateSubdirName.matches("^gen-\\d+$")) throw new SecurityException("非法更新目录名");
            cleanupStaleUpdates(context, updateSubdirName);
            updatesDir = new File(updatesRoot, updateSubdirName);
        } else {
            cleanupStaleUpdates(context);
            updatesDir = updatesRoot;
        }
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IOException("无法创建临时更新目录");
        }

        OkHttpClient effectiveClient = client != null ? client : buildHttpClient();
        boolean success = false;
        try {
            File finalFile = downloadVerifiedFile(updatesDir, info, progressCallback, cancelled, activeCall,
                    effectiveClient, builtInMirrors, mirrorListUrls, policy);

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
            if (!success) {
                if (cancelled == null || !cancelled.get()) {
                    effectiveClient.connectionPool().evictAll();
                }
                if (updateSubdirName != null && !updateSubdirName.isEmpty()) {
                    cleanupUpdateSubdir(context, updateSubdirName);
                } else {
                    cleanupStaleUpdates(context);
                }
            }
        }
    }

    private static List<String> orderMirrorsByHealth(List<String> rawBases) {
        long now = monotonicNowMs();
        if (RECENT_FAILED_MIRRORS.size() > 128) {
            RECENT_FAILED_MIRRORS.entrySet().removeIf(entry -> now - entry.getValue() >= FAILED_MIRROR_COOLDOWN_MS);
        }
        Set<String> seen = new LinkedHashSet<>();
        List<String> healthy = new ArrayList<>();
        List<String> cooling = new ArrayList<>();
        for (String raw : rawBases) {
            String base;
            try { base = validateMirrorBase(raw); } catch (Exception ignored) { continue; }
            if (!seen.add(base)) continue;
            Long failedAt = RECENT_FAILED_MIRRORS.get(base);
            if (failedAt != null) {
                if (now - failedAt < FAILED_MIRROR_COOLDOWN_MS) {
                    cooling.add(base);
                    continue;
                }
                RECENT_FAILED_MIRRORS.remove(base, failedAt);
            }
            healthy.add(base);
        }
        healthy.addAll(cooling);
        return healthy;
    }

    private static void tryMirrorDownloads(
            OkHttpClient client,
            ScheduledExecutorService watchdog,
            DownloadPolicy policy,
            File partFile,
            File finalFile,
            UpdateInfo info,
            String expectedSha,
            List<String> mirrorBases,
            int maxAttempts,
            boolean hasMoreFallbacksAfterList,
            Set<String> triedApexes,
            AtomicReference<String> lastSlowMirrorRef,
            String userAgent,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall
    ) throws Exception {
        if (expectedSha == null) throw new SecurityException("镜像下载缺少官方 SHA-256 校验值");
        List<String> validList = new ArrayList<>();
        for (String rawBase : mirrorBases) {
            if (validList.size() >= maxAttempts) break;
            try { validList.add(validateMirrorBase(rawBase)); } catch (Exception ignored) {}
        }
        Exception lastError = new IOException("所有镜像源下载均失败");
        for (int i = 0; i < validList.size(); i++) {
            if (cancelled != null && cancelled.get()) throw new IOException("用户取消更新");
            String mirrorBase = validList.get(i);
            HttpUrl parsedBase = HttpUrl.parse(mirrorBase);
            if (parsedBase != null && triedApexes != null) triedApexes.add(mirrorApex(parsedBase.host()));
            boolean allowLowSpeedAbort = hasMoreFallbacksAfterList || (i + 1 < validList.size());
            if (progressCallback != null) {
                progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
            }
            try {
                downloadFromCandidate(client, watchdog, policy, allowLowSpeedAbort,
                        partFile, finalFile, info.assetName, info.assetSize,
                        mirrorBase + "/" + info.assetUrl, null, expectedSha, null, userAgent,
                        target -> trustedMirrorRequestUrl(target, mirrorBase), progressCallback, cancelled, activeCall);
                RECENT_FAILED_MIRRORS.remove(mirrorBase);
                return;
            } catch (Exception err) {
                if (cancelled != null && cancelled.get()) throw err;
                if (err instanceof SlowDownloadException && lastSlowMirrorRef != null) {
                    lastSlowMirrorRef.set(mirrorBase);
                }
                RECENT_FAILED_MIRRORS.put(mirrorBase, monotonicNowMs());
                if (partFile.exists()) partFile.delete();
                client.connectionPool().evictAll();
                lastError = err;
            }
        }
        throw lastError;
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
