package app.onkyou.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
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
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.Deque;
import java.util.Enumeration;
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
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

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
    private static final List<String> APK_ABIS = Arrays.asList("arm64-v8a", "armeabi-v7a", "x86_64", "x86");
    private static final String APK_CHANNEL = BuildConfig.DEBUG ? "-debug" : "-release";
    private static final int MIRROR_CONSENSUS_COUNT = 2;
    private static final int MIRROR_CONCURRENCY = 4;
    private static final int MAX_DYNAMIC_MIRRORS = 12;
    private static final int MAX_DOWNLOAD_MIRRORS = 10;
    private static final int MAX_DYNAMIC_DOWNLOAD_MIRRORS = 6;
    private static final int MAX_GLOBAL_RACER_THREADS = 24;
    private static final long FAILED_MIRROR_COOLDOWN_MS = 5L * 60_000L;
    private static final long PROGRESS_THROTTLE_MS = 120L;
    private static final ConcurrentHashMap<String, Long> RECENT_FAILED_MIRRORS = new ConcurrentHashMap<>();
    private static final AtomicInteger GLOBAL_ACTIVE_RACERS = new AtomicInteger(0);
    private static final Pattern HEX_SHA256_PATTERN = Pattern.compile("^[0-9a-fA-F]{64}$");
    static final DownloadPolicy DEFAULT_DOWNLOAD_POLICY = new DownloadPolicy(
            6_000L, 10_000L, 20_000L, 10_000L, 4_000L, 4_000L, 32L * 1024L,
            4, 6, 2_000L, 64L * 1024L, 512L * 1024L, 192L * 1024L, 64L * 1024L, 2_000L, 5_000L);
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
        final int initialConcurrency;
        final int maxConcurrency;
        final long hedgeDelayMs;
        final long validProgressBytes;
        final long fastLeaderMinBytes;
        final long fastLeaderRateBps;
        final long slowLeaderRateBps;
        final long slowLeaderWindowMs;
        final long leaderStallMs;

        DownloadPolicy(
                long connectTimeoutMs,
                long readTimeoutMs,
                long finalReadTimeoutMs,
                long responseHeaderTimeoutMs,
                long lowSpeedGraceMs,
                long lowSpeedWindowMs,
                long minBytesPerSec
        ) {
            this(connectTimeoutMs, readTimeoutMs, finalReadTimeoutMs, responseHeaderTimeoutMs,
                    lowSpeedGraceMs, lowSpeedWindowMs, minBytesPerSec,
                    4, 6,
                    Math.max(250L, Math.min(2_000L, responseHeaderTimeoutMs / 2L)),
                    64L * 1024L,
                    512L * 1024L,
                    Math.max(minBytesPerSec * 2L, 1L),
                    Math.max(minBytesPerSec, 1L),
                    Math.max(200L, Math.min(2_000L, lowSpeedWindowMs)),
                    Math.max(400L, Math.min(5_000L, readTimeoutMs)));
        }

        DownloadPolicy(
                long connectTimeoutMs,
                long readTimeoutMs,
                long finalReadTimeoutMs,
                long responseHeaderTimeoutMs,
                long lowSpeedGraceMs,
                long lowSpeedWindowMs,
                long minBytesPerSec,
                int initialConcurrency,
                int maxConcurrency,
                long hedgeDelayMs,
                long validProgressBytes,
                long fastLeaderMinBytes,
                long fastLeaderRateBps,
                long slowLeaderRateBps,
                long slowLeaderWindowMs,
                long leaderStallMs
        ) {
            this.connectTimeoutMs = connectTimeoutMs;
            this.readTimeoutMs = readTimeoutMs;
            this.finalReadTimeoutMs = finalReadTimeoutMs;
            this.responseHeaderTimeoutMs = responseHeaderTimeoutMs;
            this.lowSpeedGraceMs = lowSpeedGraceMs;
            this.lowSpeedWindowMs = lowSpeedWindowMs;
            this.minBytesPerSec = minBytesPerSec;
            this.initialConcurrency = Math.max(1, initialConcurrency);
            this.maxConcurrency = Math.max(this.initialConcurrency, maxConcurrency);
            this.hedgeDelayMs = Math.max(50L, hedgeDelayMs);
            this.validProgressBytes = Math.max(1L, validProgressBytes);
            this.fastLeaderMinBytes = Math.max(1L, fastLeaderMinBytes);
            this.fastLeaderRateBps = Math.max(1L, fastLeaderRateBps);
            this.slowLeaderRateBps = Math.max(1L, slowLeaderRateBps);
            this.slowLeaderWindowMs = Math.max(50L, slowLeaderWindowMs);
            this.leaderStallMs = Math.max(100L, leaderStallMs);
        }
    }

    static final class DownloadCancelGroup {
        private final AtomicBoolean cancelled;
        private final Set<Call> calls = Collections.newSetFromMap(new ConcurrentHashMap<>());

        DownloadCancelGroup(AtomicBoolean cancelled) {
            this.cancelled = cancelled != null ? cancelled : new AtomicBoolean(false);
        }

        boolean isCancelled() {
            return cancelled.get();
        }

        void register(Call call) {
            if (call == null) return;
            calls.add(call);
            if (cancelled.get()) {
                call.cancel();
                calls.remove(call);
            }
        }

        void unregister(Call call) {
            if (call != null) calls.remove(call);
        }

        void cancelAll() {
            cancelled.set(true);
            List<Call> snapshot = new ArrayList<>(calls);
            calls.clear();
            for (Call call : snapshot) {
                call.cancel();
            }
        }
    }

    static void clearRecentFailedMirrors() {
        RECENT_FAILED_MIRRORS.clear();
    }

    static boolean isCoolingMirror(String base) {
        return isCoolingMirror(base, monotonicNowMs());
    }

    private static long monotonicNowMs() {
        return System.nanoTime() / 1_000_000L;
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
        return executeWithRedirects(client, startUrl, accept, userAgent, activeCall, candidateCall, null, validator, cancelled);
    }

    private static Response executeWithRedirects(
            OkHttpClient client,
            String startUrl,
            String accept,
            String userAgent,
            AtomicReference<Call> activeCall,
            AtomicReference<Call> candidateCall,
            DownloadCancelGroup cancelGroup,
            UrlValidator validator,
            AtomicBoolean cancelled
    ) throws IOException {
        String current = validator.validate(startUrl);
        for (int redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
            if ((cancelled != null && cancelled.get())
                    || (cancelGroup != null && cancelGroup.isCancelled())
                    || Thread.currentThread().isInterrupted()) {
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
            if (cancelGroup != null) cancelGroup.register(call);
            if ((cancelled != null && cancelled.get())
                    || (cancelGroup != null && cancelGroup.isCancelled())
                    || Thread.currentThread().isInterrupted()) {
                call.cancel();
                if (cancelGroup != null) cancelGroup.unregister(call);
                throw new IOException("更新请求已取消");
            }
            Response response;
            try {
                response = call.execute();
            } catch (IOException err) {
                if (cancelGroup != null) cancelGroup.unregister(call);
                throw err;
            }
            int code = response.code();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = response.header("Location");
                response.close();
                if (cancelGroup != null) cancelGroup.unregister(call);
                if ((cancelled != null && cancelled.get())
                        || (cancelGroup != null && cancelGroup.isCancelled())
                        || Thread.currentThread().isInterrupted()) {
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
                if (cancelGroup != null) cancelGroup.unregister(call);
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
        return fetchDynamicMirrors(listClient, mirrorListUrls, currentVersion, excludedApexes, activeCall, null, cancelled);
    }

    private static List<String> fetchDynamicMirrors(
            OkHttpClient listClient,
            List<String> mirrorListUrls,
            String currentVersion,
            Set<String> excludedApexes,
            AtomicReference<Call> activeCall,
            DownloadCancelGroup cancelGroup,
            AtomicBoolean cancelled
    ) {
        for (String listUrl : mirrorListUrls) {
            if ((cancelled != null && cancelled.get())
                    || (cancelGroup != null && cancelGroup.isCancelled())
                    || Thread.currentThread().isInterrupted()) {
                return Collections.emptyList();
            }
            AtomicReference<Call> callRef = new AtomicReference<>();
            try (Response res = executeWithRedirects(
                    listClient,
                    listUrl,
                    "application/json",
                    "OnKyou-Android/" + currentVersion,
                    activeCall,
                    callRef,
                    cancelGroup,
                    AppUpdater::trustedJsDelivrUrl,
                    cancelled)) {
                JSONObject json = new JSONObject(new String(readLimitedBytes(res, MAX_MIRROR_LIST_BYTES), StandardCharsets.UTF_8));
                List<String> nodes = parseMirrorHubNodes(json, excludedApexes);
                if (!nodes.isEmpty()) return nodes;
            } catch (Exception ignored) {
                if ((cancelled != null && cancelled.get())
                        || (cancelGroup != null && cancelGroup.isCancelled())
                        || Thread.currentThread().isInterrupted()) {
                    return Collections.emptyList();
                }
            } finally {
                Call c = callRef.get();
                if (c != null && cancelGroup != null) cancelGroup.unregister(c);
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
        return selectUpdate(currentVersion, releases, requireAndroidRelease, Build.SUPPORTED_ABIS);
    }

    static UpdateInfo selectUpdate(String currentVersion, JSONArray releases, boolean requireAndroidRelease,
                                   String[] supportedAbis) {
        int[] current = parseSemver(currentVersion);
        if (current == null) throw new IllegalArgumentException("当前应用版本号格式无效");
        // Android orders ABIs by device preference. The release's asset order is arbitrary.
        Set<String> suffixes = new LinkedHashSet<>();
        if (supportedAbis != null) {
            for (String abi : supportedAbis) {
                if (APK_ABIS.contains(abi)) suffixes.add("-android-" + abi + APK_CHANNEL);
            }
        }
        suffixes.add("-android" + APK_CHANNEL); // Universal package recognized by pre-split clients.
        suffixes.add("-android"); // Legacy channel-independent package.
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
            for (String suffix : suffixes) {
                String apkStem = stem + suffix;
                JSONObject apk = findAsset(assets, tag, apkStem + ".apk");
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
                break;
            }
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

    // A mislabelled build can have a valid published checksum. Check its native payload as well.
    static void verifySplitAbi(File apk, String name) throws IOException {
        for (String abi : APK_ABIS) {
            if (!name.endsWith("-android-" + abi + APK_CHANNEL + ".apk")) continue;
            try (ZipFile archive = new ZipFile(apk)) {
                String prefix = "lib/" + abi + "/";
                Enumeration<? extends ZipEntry> entries = archive.entries();
                while (entries.hasMoreElements()) {
                    String entry = entries.nextElement().getName();
                    if (entry.startsWith(prefix) && entry.endsWith(".so")
                            && entry.indexOf('/', prefix.length()) < 0) return;
                }
            }
            throw new SecurityException("安装包与标注的处理器架构不匹配，请查看发布页");
        }
    }

    private static final class CandidateSource {
        final String mirrorBase;
        final String url;
        final String apex;
        final UrlValidator validator;
        final boolean isOfficial;
        final boolean cooling;

        CandidateSource(String mirrorBase, String url, String apex, UrlValidator validator, boolean isOfficial, boolean cooling) {
            this.mirrorBase = mirrorBase;
            this.url = url;
            this.apex = apex;
            this.validator = validator;
            this.isOfficial = isOfficial;
            this.cooling = cooling;
        }
    }

    private static final class RacerState {
        final int slot;
        final CandidateSource source;
        final File partFile;
        final AtomicBoolean workerCancelled = new AtomicBoolean(false);
        final AtomicBoolean headersValid = new AtomicBoolean(false);
        final AtomicBoolean finished = new AtomicBoolean(false);
        final AtomicBoolean headerTimedOut = new AtomicBoolean(false);
        final AtomicBoolean readTimedOut = new AtomicBoolean(false);
        final AtomicReference<Call> activeCall = new AtomicReference<>();
        final AtomicLong headerDeadlineMs = new AtomicLong(0L);
        final AtomicLong lastProgressMs = new AtomicLong(0L);
        final AtomicLong receivedBytes = new AtomicLong(0L);
        final AtomicLong totalBytes = new AtomicLong(0L);
        final AtomicLong recentRateBps = new AtomicLong(0L);
        final AtomicLong slowSinceMs = new AtomicLong(0L);

        RacerState(int slot, CandidateSource source, File partFile, long initialHeaderDeadlineMs) {
            this.slot = slot;
            this.source = source;
            this.partFile = partFile;
            this.headerDeadlineMs.set(initialHeaderDeadlineMs);
        }

        void cancel() {
            workerCancelled.set(true);
            Call c = activeCall.get();
            if (c != null) c.cancel();
        }
    }

    private static final class RaceEvent {
        static final int HEADER_VALID = 1;
        static final int PROGRESS = 2;
        static final int SUCCEEDED = 3;
        static final int FAILED = 4;
        static final int DYNAMIC_READY = 5;

        final int type;
        final RacerState racer;
        final Exception error;
        final List<String> dynamicBases;

        RaceEvent(int type, RacerState racer, Exception error, List<String> dynamicBases) {
            this.type = type;
            this.racer = racer;
            this.error = error;
            this.dynamicBases = dynamicBases;
        }
    }

    private static void validateApkResponseHeader(Response apkRes, long expectedAssetSize) throws IOException {
        if (apkRes.body() == null) throw new InvalidResponse("安装包响应内容为空");
        String contentType = apkRes.header("Content-Type", "");
        if (contentType != null) {
            String media = contentType.toLowerCase(Locale.ROOT);
            int semi = media.indexOf(';');
            if (semi >= 0) media = media.substring(0, semi);
            media = media.trim();
            if (media.startsWith("text/")
                    || "application/json".equals(media)
                    || "application/xml".equals(media)
                    || "application/xhtml+xml".equals(media)) {
                throw new InvalidResponse("下载源返回了非安装包内容 (" + media + ")");
            }
        }
        long headerLen = apkRes.body().contentLength();
        if (headerLen > MAX_APK_BYTES) {
            throw new InvalidResponse("APK 安装包体积超出安全限制");
        }
        if (headerLen >= 0L && expectedAssetSize > 0L && headerLen != expectedAssetSize) {
            throw new InvalidResponse("安装包体积与发布清单不匹配");
        }
    }

    private static String fetchOfficialChecksum(
            OkHttpClient client,
            ScheduledExecutorService watchdog,
            DownloadPolicy policy,
            UpdateInfo info,
            String userAgent,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall,
            DownloadCancelGroup cancelGroup
    ) throws Exception {
        if (info.checksumUrl == null || info.checksumUrl.isEmpty()) {
            throw new IOException("缺少安装包 SHA-256 校验值");
        }
        AtomicReference<Call> callRef = new AtomicReference<>();
        AtomicBoolean headerTimedOut = new AtomicBoolean(false);
        AtomicBoolean done = new AtomicBoolean(false);
        long deadline = monotonicNowMs() + policy.responseHeaderTimeoutMs;
        long tickMs = Math.max(20L, Math.min(250L, policy.responseHeaderTimeoutMs / 4L));
        ScheduledFuture<?> guard = watchdog.scheduleAtFixedRate(() -> {
            if (done.get()) return;
            if (cancelGroup.isCancelled()) {
                Call c = callRef.get();
                if (c != null) c.cancel();
                return;
            }
            if (monotonicNowMs() >= deadline) {
                headerTimedOut.set(true);
                Call c = callRef.get();
                if (c != null) c.cancel();
            }
        }, tickMs, tickMs, TimeUnit.MILLISECONDS);
        try (Response sumRes = executeWithRedirects(client, info.checksumUrl, "*/*", userAgent,
                activeCall, callRef, cancelGroup, AppUpdater::trustedUpdateUrl, cancelled)) {
            if (headerTimedOut.get()) throw new IOException("下载源连接超时");
            byte[] sumBytes = readLimitedBytes(sumRes, MAX_CHECKSUMS_BYTES);
            String sha = parseSha256Sums(new String(sumBytes, StandardCharsets.UTF_8), info.assetName);
            if (sha == null) {
                throw new IOException("校验清单中缺少 APK 的 SHA-256 校验值");
            }
            return sha;
        } catch (IOException err) {
            if (cancelGroup.isCancelled()) throw err;
            if (headerTimedOut.get()) throw new IOException("下载源连接超时", err);
            throw err;
        } finally {
            done.set(true);
            guard.cancel(false);
            Call c = callRef.get();
            if (c != null) {
                cancelGroup.unregister(c);
                if (activeCall != null) activeCall.compareAndSet(c, null);
            }
        }
    }

    private static boolean isCoolingMirror(String base, long now) {
        Long failedAt = RECENT_FAILED_MIRRORS.get(base);
        if (failedAt == null) return false;
        if (now - failedAt < FAILED_MIRROR_COOLDOWN_MS) return true;
        RECENT_FAILED_MIRRORS.remove(base, failedAt);
        return false;
    }

    private static void addMirrorCandidates(
            List<String> rawBases,
            int maxMirrors,
            String assetUrl,
            long now,
            Set<String> seenUrls,
            Set<String> seenApexes,
            List<CandidateSource> healthyOut,
            List<CandidateSource> coolingOut
    ) {
        if (assetUrl == null || assetUrl.isEmpty()) return;
        int added = 0;
        for (String raw : rawBases) {
            if (added >= maxMirrors) break;
            String base;
            try { base = validateMirrorBase(raw); } catch (Exception ignored) { continue; }
            String fullUrl = base + "/" + assetUrl;
            if (!seenUrls.add(fullUrl)) continue;
            HttpUrl parsed = HttpUrl.parse(base);
            String apex = parsed != null ? mirrorApex(parsed.host()) : base;
            seenApexes.add(apex);
            final String capturedBase = base;
            boolean cooling = isCoolingMirror(base, now);
            CandidateSource src = new CandidateSource(
                    capturedBase, fullUrl, apex,
                    target -> trustedMirrorRequestUrl(target, capturedBase),
                    false, cooling);
            if (cooling) coolingOut.add(src);
            else healthyOut.add(src);
            added++;
        }
    }

    private static void buildCandidateQueues(
            UpdateInfo info,
            List<String> safeBuiltIns,
            Deque<CandidateSource> healthyQueue,
            Deque<CandidateSource> coolingQueue,
            Set<String> seenUrls,
            Set<String> seenApexes
    ) {
        long now = monotonicNowMs();
        if (RECENT_FAILED_MIRRORS.size() > 128) {
            RECENT_FAILED_MIRRORS.entrySet().removeIf(entry -> now - entry.getValue() >= FAILED_MIRROR_COOLDOWN_MS);
        }
        List<CandidateSource> healthyMirrors = new ArrayList<>();
        List<CandidateSource> coolingMirrors = new ArrayList<>();
        boolean hasOfficial = info.assetUrl != null && !info.assetUrl.isEmpty();
        CandidateSource official = hasOfficial
                ? new CandidateSource(null, info.assetUrl, "github.com", AppUpdater::trustedUpdateUrl, true, false)
                : null;

        if (!info.mirrorBases.isEmpty()) {
            List<String> combined = new ArrayList<>(info.mirrorBases);
            combined.addAll(safeBuiltIns);
            addMirrorCandidates(combined, MAX_DOWNLOAD_MIRRORS, info.assetUrl, now,
                    seenUrls, seenApexes, healthyMirrors, coolingMirrors);
            healthyQueue.addAll(healthyMirrors);
            if (official != null && seenUrls.add(official.url)) {
                healthyQueue.add(official);
            }
            coolingQueue.addAll(coolingMirrors);
        } else {
            if (official != null && seenUrls.add(official.url)) {
                healthyQueue.add(official);
            }
            addMirrorCandidates(safeBuiltIns, MAX_DOWNLOAD_MIRRORS, info.assetUrl, now,
                    seenUrls, seenApexes, healthyMirrors, coolingMirrors);
            healthyQueue.addAll(healthyMirrors);
            coolingQueue.addAll(coolingMirrors);
        }
    }

    private static CandidateSource pollNextCandidate(
            Deque<CandidateSource> healthyQueue,
            Deque<CandidateSource> coolingQueue,
            Set<String> activeApexes,
            boolean preferDistinctApex
    ) {
        if (preferDistinctApex) {
            CandidateSource distinctHealthy = pollDistinctApex(healthyQueue, activeApexes);
            if (distinctHealthy != null) return distinctHealthy;
            CandidateSource distinctCooling = pollDistinctApex(coolingQueue, activeApexes);
            if (distinctCooling != null) return distinctCooling;
        }
        if (!healthyQueue.isEmpty()) return healthyQueue.pollFirst();
        if (!coolingQueue.isEmpty()) return coolingQueue.pollFirst();
        return null;
    }

    private static CandidateSource pollDistinctApex(Deque<CandidateSource> queue, Set<String> activeApexes) {
        if (queue.isEmpty()) return null;
        CandidateSource chosen = null;
        List<CandidateSource> skipped = new ArrayList<>();
        while (!queue.isEmpty()) {
            CandidateSource c = queue.pollFirst();
            if (!activeApexes.contains(c.apex)) {
                chosen = c;
                break;
            }
            skipped.add(c);
        }
        for (int i = skipped.size() - 1; i >= 0; i--) {
            queue.addFirst(skipped.get(i));
        }
        return chosen;
    }

    private static void runRacer(
            OkHttpClient client,
            ScheduledExecutorService watchdog,
            DownloadPolicy policy,
            RacerState state,
            File finalFile,
            long expectedAssetSize,
            String expectedSha,
            String userAgent,
            DownloadCancelGroup cancelGroup,
            AtomicBoolean wonRace,
            AtomicBoolean raceClosed,
            Object promotionLock,
            LinkedBlockingQueue<RaceEvent> events
    ) {
        long tickMs = Math.max(20L, Math.min(250L, Math.min(policy.responseHeaderTimeoutMs, policy.finalReadTimeoutMs) / 4L));
        ScheduledFuture<?> guard = watchdog.scheduleAtFixedRate(() -> {
            if (state.finished.get()) return;
            if (cancelGroup.isCancelled() || state.workerCancelled.get()) {
                Call c = state.activeCall.get();
                if (c != null) c.cancel();
                return;
            }
            long now = monotonicNowMs();
            if (!state.headersValid.get()) {
                if (now >= state.headerDeadlineMs.get()) {
                    state.headerTimedOut.set(true);
                    Call c = state.activeCall.get();
                    if (c != null) c.cancel();
                }
                return;
            }
            if (now - state.lastProgressMs.get() >= policy.finalReadTimeoutMs) {
                state.readTimedOut.set(true);
                Call c = state.activeCall.get();
                if (c != null) c.cancel();
            }
        }, tickMs, tickMs, TimeUnit.MILLISECONDS);

        boolean promoted = false;
        try {
            if (state.partFile.exists()) state.partFile.delete();
            if (cancelGroup.isCancelled() || state.workerCancelled.get()) {
                throw new IOException("更新请求已取消");
            }
            try (Response apkRes = executeWithRedirects(client, state.source.url, "*/*", userAgent,
                    null, state.activeCall, cancelGroup, state.source.validator, state.workerCancelled)) {
                if (state.headerTimedOut.get()) throw new IOException("下载源连接超时");
                if (cancelGroup.isCancelled() || state.workerCancelled.get()) {
                    throw new IOException("更新请求已取消");
                }
                validateApkResponseHeader(apkRes, expectedAssetSize);

                long headerLen = apkRes.body().contentLength();
                long totalBytes = headerLen > 0L ? headerLen : Math.max(0L, expectedAssetSize);
                long nowInit = monotonicNowMs();
                state.totalBytes.set(totalBytes);
                state.lastProgressMs.set(nowInit);
                state.headersValid.set(true);
                events.offer(new RaceEvent(RaceEvent.HEADER_VALID, state, null, null));

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long received = 0L;
                long sampleStartMs = nowInit;
                long sampleStartBytes = 0L;
                long lastEmitMs = 0L;
                long rateSampleWindowMs = Math.max(150L, Math.min(1_000L, policy.slowLeaderWindowMs / 2L));

                try (InputStream in = apkRes.body().byteStream();
                     FileOutputStream out = new FileOutputStream(state.partFile)) {
                    byte[] buffer = new byte[32 * 1024];
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        if (cancelGroup.isCancelled() || state.workerCancelled.get()) {
                            throw new IOException("更新请求已取消");
                        }
                        if (state.readTimedOut.get()) {
                            throw new IOException("下载源响应停滞");
                        }
                        received += count;
                        long now = monotonicNowMs();
                        state.receivedBytes.set(received);
                        state.lastProgressMs.set(now);
                        if (received > MAX_APK_BYTES) {
                            throw new InvalidResponse("APK 安装包体积超出安全限制");
                        }
                        long sampleElapsed = now - sampleStartMs;
                        if (sampleElapsed >= rateSampleWindowMs) {
                            long bps = ((received - sampleStartBytes) * 1000L) / Math.max(1L, sampleElapsed);
                            state.recentRateBps.set(bps);
                            sampleStartMs = now;
                            sampleStartBytes = received;
                        } else if (sampleStartBytes == 0L && now > nowInit) {
                            long bps = (received * 1000L) / Math.max(1L, now - nowInit);
                            state.recentRateBps.set(bps);
                        }
                        digest.update(buffer, 0, count);
                        out.write(buffer, 0, count);
                        if (lastEmitMs == 0L || now - lastEmitMs >= PROGRESS_THROTTLE_MS) {
                            lastEmitMs = now;
                            events.offer(new RaceEvent(RaceEvent.PROGRESS, state, null, null));
                        }
                    }
                    if (cancelGroup.isCancelled() || state.workerCancelled.get()) {
                        throw new IOException("更新请求已取消");
                    }
                    if (state.readTimedOut.get()) {
                        throw new IOException("下载源响应停滞");
                    }
                    out.getFD().sync();
                }

                if (expectedAssetSize > 0L && received != expectedAssetSize) {
                    throw new InvalidResponse("安装包下载不完整");
                }
                byte[] actualBytes = digest.digest();
                byte[] expectedBytes = hexToBytes(expectedSha);
                if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
                    throw new ChecksumMismatchException("安装包 SHA-256 校验失败，文件可能已损坏");
                }
                synchronized (promotionLock) {
                    if (cancelGroup.isCancelled() || state.workerCancelled.get() || raceClosed.get()) {
                        throw new IOException("更新请求已取消");
                    }
                    if (!wonRace.compareAndSet(false, true)) {
                        throw new IOException("其他下载源已率先完成");
                    }
                    if (!state.partFile.renameTo(finalFile)) {
                        if (!finalFile.exists() || !finalFile.delete() || !state.partFile.renameTo(finalFile)) {
                            wonRace.set(false);
                            throw new InvalidResponse("无法保存已校验的安装包");
                        }
                    }
                    promoted = true;
                }
                state.finished.set(true);
                events.offer(new RaceEvent(RaceEvent.SUCCEEDED, state, null, null));
            } catch (IOException err) {
                if (state.headerTimedOut.get() && !cancelGroup.isCancelled() && !state.workerCancelled.get()) {
                    throw new IOException("下载源连接超时", err);
                }
                if (state.readTimedOut.get() && !cancelGroup.isCancelled() && !state.workerCancelled.get()) {
                    throw new IOException("下载源响应停滞", err);
                }
                throw err;
            }
        } catch (Exception err) {
            state.finished.set(true);
            events.offer(new RaceEvent(RaceEvent.FAILED, state, err, null));
        } finally {
            state.finished.set(true);
            guard.cancel(false);
            Call c = state.activeCall.get();
            if (c != null) cancelGroup.unregister(c);
            if (!promoted && state.partFile.exists()) {
                state.partFile.delete();
            }
            GLOBAL_ACTIVE_RACERS.decrementAndGet();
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
        return downloadVerifiedFile(updatesDir, info, progressCallback, cancelled, activeCall, null,
                client, builtInMirrors, mirrorListUrls, policy);
    }

    static File downloadVerifiedFile(
            File updatesDir,
            UpdateInfo info,
            ProgressCallback progressCallback,
            AtomicBoolean cancelled,
            AtomicReference<Call> activeCall,
            DownloadCancelGroup externalCancelGroup,
            OkHttpClient client,
            List<String> builtInMirrors,
            List<String> mirrorListUrls,
            DownloadPolicy policy
    ) throws Exception {
        if (updatesDir == null || info == null) throw new IllegalArgumentException("更新参数无效");
        if (!updatesDir.mkdirs() && !updatesDir.isDirectory()) {
            throw new IOException("无法创建临时更新目录");
        }
        DownloadPolicy effectivePolicy = policy != null ? policy : DEFAULT_DOWNLOAD_POLICY;
        DownloadCancelGroup cancelGroup = externalCancelGroup != null ? externalCancelGroup : new DownloadCancelGroup(cancelled);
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
        AtomicInteger threadSeq = new AtomicInteger(1);
        ExecutorService racerPool = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "onkyou-update-racer-" + threadSeq.getAndIncrement());
            t.setDaemon(true);
            return t;
        });

        String userAgent = "OnKyou-Android/" + info.currentVersion;
        List<RacerState> inFlight = new ArrayList<>();
        final Object promotionLock = new Object();
        final AtomicBoolean raceClosed = new AtomicBoolean(false);
        File finalFile = null;
        boolean won = false;
        try {
            if (cancelGroup.isCancelled()) throw new IOException("用户取消更新");

            if (info.assetName == null || info.assetName.isEmpty()
                    || info.assetName.contains("/") || info.assetName.contains("\\")
                    || info.assetName.contains("..")) {
                throw new SecurityException("非法安装包文件名");
            }
            String canonicalDir = updatesDir.getCanonicalPath() + File.separator;
            finalFile = new File(updatesDir, info.assetName);
            if (!finalFile.getCanonicalPath().startsWith(canonicalDir)) {
                throw new SecurityException("非法安装包文件名");
            }
            if (finalFile.exists()) finalFile.delete();

            if (progressCallback != null) {
                progressCallback.onProgress(0L, Math.max(0L, info.assetSize), null);
            }

            // If manifest omits assetSha256, fetch official checksum first so mirror races remain cryptographically pinned.
            String expectedSha = info.assetSha256;
            if (expectedSha == null) {
                expectedSha = fetchOfficialChecksum(downloadClient, watchdog, effectivePolicy,
                        info, userAgent, cancelled, activeCall, cancelGroup);
            }
            if (expectedSha == null || !HEX_SHA256_PATTERN.matcher(expectedSha).matches()) {
                throw new SecurityException("安装包 SHA-256 校验值格式无效");
            }
            if (cancelGroup.isCancelled()) throw new IOException("用户取消更新");

            List<String> safeBuiltIns = builtInMirrors != null ? builtInMirrors : Collections.emptyList();
            List<String> safeMirrorLists = mirrorListUrls != null ? mirrorListUrls : Collections.emptyList();
            boolean hasMirrorLists = !safeMirrorLists.isEmpty();

            Deque<CandidateSource> healthyQueue = new ArrayDeque<>();
            Deque<CandidateSource> coolingQueue = new ArrayDeque<>();
            Set<String> seenUrls = new HashSet<>();
            Set<String> seenApexes = new HashSet<>();
            buildCandidateQueues(info, safeBuiltIns, healthyQueue, coolingQueue, seenUrls, seenApexes);

            if (healthyQueue.isEmpty() && coolingQueue.isEmpty() && !hasMirrorLists) {
                throw new IOException("缺少可用的下载源");
            }

            LinkedBlockingQueue<RaceEvent> events = new LinkedBlockingQueue<>();
            AtomicBoolean wonRace = new AtomicBoolean(false);
            AtomicInteger slotSeq = new AtomicInteger(0);
            String pinnedSha = expectedSha;

            boolean dynamicStarted = false;
            boolean dynamicDone = !hasMirrorLists;
            Exception lastFailure = null;
            RacerState leader = null;
            boolean loserCutActive = false;
            long raceStartMs = monotonicNowMs();
            long lastLaunchMs = raceStartMs;
            long rehedgeProtectUntilMs = 0L;
            long maxEmittedBytes = 0L;
            Integer maxEmittedPercent = null;
            long lastProgressEmitMs = 0L;
            boolean hasValidProgress = false;

            java.util.function.Function<CandidateSource, Boolean> launch = src -> {
                if (GLOBAL_ACTIVE_RACERS.get() >= MAX_GLOBAL_RACER_THREADS) {
                    return Boolean.FALSE;
                }
                int slot = slotSeq.getAndIncrement();
                File partFile = new File(updatesDir, info.assetName + ".r" + slot + ".part");
                try {
                    if (!partFile.getCanonicalPath().startsWith(canonicalDir)) return Boolean.FALSE;
                } catch (IOException ignored) {
                    return Boolean.FALSE;
                }
                RacerState state = new RacerState(slot, src, partFile,
                        monotonicNowMs() + effectivePolicy.responseHeaderTimeoutMs);
                inFlight.add(state);
                GLOBAL_ACTIVE_RACERS.incrementAndGet();
                try {
                    racerPool.execute(() -> runRacer(downloadClient, watchdog, effectivePolicy, state,
                            finalFileRef(updatesDir, info.assetName), info.assetSize, pinnedSha,
                            userAgent, cancelGroup, wonRace, raceClosed, promotionLock, events));
                    return Boolean.TRUE;
                } catch (RuntimeException rejected) {
                    GLOBAL_ACTIVE_RACERS.decrementAndGet();
                    inFlight.remove(state);
                    return Boolean.FALSE;
                }
            };

            Set<String> activeApexes = new HashSet<>();
            for (int i = 0; i < effectivePolicy.initialConcurrency; i++) {
                // Only launch healthy sources in the initial wave when healthy sources exist.
                if (!healthyQueue.isEmpty()) {
                    CandidateSource next = pollDistinctApex(healthyQueue, activeApexes);
                    if (next == null) next = healthyQueue.pollFirst();
                    if (next != null) {
                        if (launch.apply(next)) {
                            activeApexes.add(next.apex);
                            lastLaunchMs = monotonicNowMs();
                        } else if (GLOBAL_ACTIVE_RACERS.get() >= MAX_GLOBAL_RACER_THREADS) {
                            healthyQueue.addFirst(next);
                            break;
                        }
                    }
                } else if (inFlight.isEmpty() && !coolingQueue.isEmpty()) {
                    CandidateSource next = pollDistinctApex(coolingQueue, activeApexes);
                    if (next == null) next = coolingQueue.pollFirst();
                    if (next != null) {
                        if (launch.apply(next)) {
                            activeApexes.add(next.apex);
                            lastLaunchMs = monotonicNowMs();
                        } else if (GLOBAL_ACTIVE_RACERS.get() >= MAX_GLOBAL_RACER_THREADS) {
                            coolingQueue.addFirst(next);
                            break;
                        }
                    }
                } else {
                    break;
                }
            }

            if (inFlight.isEmpty() && hasMirrorLists && !cancelGroup.isCancelled()
                    && GLOBAL_ACTIVE_RACERS.get() < MAX_GLOBAL_RACER_THREADS) {
                dynamicStarted = true;
                Set<String> excludeSnapshot = new HashSet<>(seenApexes);
                GLOBAL_ACTIVE_RACERS.incrementAndGet();
                try {
                    racerPool.execute(() -> {
                        try {
                            List<String> nodes = fetchDynamicMirrors(listClient, safeMirrorLists, info.currentVersion,
                                    excludeSnapshot, null, cancelGroup, cancelled);
                            events.offer(new RaceEvent(RaceEvent.DYNAMIC_READY, null, null, nodes));
                        } finally {
                            GLOBAL_ACTIVE_RACERS.decrementAndGet();
                        }
                    });
                } catch (RuntimeException rejected) {
                    GLOBAL_ACTIVE_RACERS.decrementAndGet();
                    dynamicDone = true;
                }
            } else if (inFlight.isEmpty() && GLOBAL_ACTIVE_RACERS.get() >= MAX_GLOBAL_RACER_THREADS) {
                throw new IOException("网络请求繁忙，请稍后重试");
            }

            while (!inFlight.isEmpty() || !healthyQueue.isEmpty() || !coolingQueue.isEmpty() || !dynamicDone) {
                if (cancelGroup.isCancelled()) throw new IOException("用户取消更新");

                RaceEvent event = events.poll(120L, TimeUnit.MILLISECONDS);
                List<RaceEvent> batch = new ArrayList<>();
                if (event != null) {
                    batch.add(event);
                    events.drainTo(batch);
                }

                for (RaceEvent ev : batch) {
                    if (ev.type == RaceEvent.DYNAMIC_READY) {
                        dynamicDone = true;
                        if (ev.dynamicBases != null && !ev.dynamicBases.isEmpty()) {
                            List<CandidateSource> dynHealthy = new ArrayList<>();
                            List<CandidateSource> dynCooling = new ArrayList<>();
                            addMirrorCandidates(ev.dynamicBases, MAX_DYNAMIC_DOWNLOAD_MIRRORS, info.assetUrl,
                                    monotonicNowMs(), seenUrls, seenApexes, dynHealthy, dynCooling);
                            healthyQueue.addAll(dynHealthy);
                            coolingQueue.addAll(dynCooling);
                        }
                    } else if (ev.type == RaceEvent.SUCCEEDED) {
                        if (cancelGroup.isCancelled()) {
                            throw new IOException("用户取消更新");
                        }
                        won = true;
                        if (!ev.racer.source.isOfficial && ev.racer.source.mirrorBase != null) {
                            RECENT_FAILED_MIRRORS.remove(ev.racer.source.mirrorBase);
                        }
                        for (RacerState other : inFlight) {
                            if (other != ev.racer) other.cancel();
                        }
                        if (progressCallback != null) {
                            long total = Math.max(ev.racer.receivedBytes.get(), info.assetSize);
                            progressCallback.onProgress(total, total, 100);
                        }
                        return finalFile;
                    } else if (ev.type == RaceEvent.FAILED) {
                        inFlight.remove(ev.racer);
                        if (ev.racer == leader) {
                            leader = null;
                            loserCutActive = false;
                        }
                        if (!ev.racer.workerCancelled.get() && !cancelGroup.isCancelled()) {
                            lastFailure = ev.error != null ? ev.error : new IOException("下载源失败");
                            if (!ev.racer.source.isOfficial && ev.racer.source.mirrorBase != null) {
                                RECENT_FAILED_MIRRORS.put(ev.racer.source.mirrorBase, monotonicNowMs());
                            }
                        }
                    }
                }

                if (cancelGroup.isCancelled()) throw new IOException("用户取消更新");

                long now = monotonicNowMs();
                activeApexes.clear();
                RacerState best = null;
                for (RacerState r : inFlight) {
                    if (r.workerCancelled.get()) continue;
                    activeApexes.add(r.source.apex);
                    if (r.headersValid.get()) {
                        long bytes = r.receivedBytes.get();
                        if (bytes >= Math.min(effectivePolicy.validProgressBytes, Math.max(1L, info.assetSize))) {
                            hasValidProgress = true;
                        }
                        if (best == null || bytes > best.receivedBytes.get()) {
                            best = r;
                        }
                    }
                }
                if (best != null) leader = best;

                // Monotonic progress updates from the current validated leader (never jump backwards, max 99% until SHA-256 passes).
                if (progressCallback != null && leader != null && leader.headersValid.get()) {
                    long rec = leader.receivedBytes.get();
                    long total = Math.max(leader.totalBytes.get(), info.assetSize);
                    if (rec > maxEmittedBytes && (lastProgressEmitMs == 0L || now - lastProgressEmitMs >= PROGRESS_THROTTLE_MS)) {
                        maxEmittedBytes = rec;
                        lastProgressEmitMs = now;
                        Integer pct = total > 0L ? Math.min(99, (int) Math.round((rec * 100.0) / total)) : null;
                        if (pct != null && (maxEmittedPercent == null || pct > maxEmittedPercent)) {
                            maxEmittedPercent = pct;
                        }
                        progressCallback.onProgress(maxEmittedBytes, total, maxEmittedPercent);
                    }
                }

                // Cut lagging losers once the leader is actively advancing with meaningful progress and strong speed.
                long leaderIdleMs = leader != null ? (now - leader.lastProgressMs.get()) : 0L;
                if (leader != null && !loserCutActive
                        && leaderIdleMs < effectivePolicy.leaderStallMs
                        && now >= rehedgeProtectUntilMs
                        && leader.receivedBytes.get() >= effectivePolicy.fastLeaderMinBytes
                        && leader.recentRateBps.get() >= effectivePolicy.fastLeaderRateBps) {
                    loserCutActive = true;
                    leader.slowSinceMs.set(0L);
                    for (RacerState other : inFlight) {
                        if (other != leader) other.cancel();
                    }
                }

                int liveCount = 0;
                for (RacerState r : inFlight) {
                    if (!r.workerCancelled.get()) liveCount++;
                }

                // Detect slow or stalled leader and re-open hedging WITHOUT killing the leader.
                // Also re-arm hedging when only the leader remains alive even if an earlier hedge failed.
                boolean leaderStruggling = false;
                if (leader != null && (loserCutActive || (hasValidProgress && liveCount == 1))
                        && now >= rehedgeProtectUntilMs) {
                    long rate = leader.recentRateBps.get();
                    if (leaderIdleMs >= effectivePolicy.leaderStallMs) {
                        leaderStruggling = true;
                    } else if (rate > 0L && rate < effectivePolicy.slowLeaderRateBps) {
                        long slowStart = leader.slowSinceMs.get();
                        if (slowStart == 0L) {
                            leader.slowSinceMs.set(now);
                        } else if (now - slowStart >= effectivePolicy.slowLeaderWindowMs) {
                            leaderStruggling = true;
                        }
                    } else {
                        leader.slowSinceMs.set(0L);
                    }
                }

                boolean needDynamic = hasMirrorLists && !dynamicStarted && (
                        (inFlight.isEmpty() && healthyQueue.isEmpty() && coolingQueue.isEmpty())
                                || (!hasValidProgress && (now - raceStartMs >= effectivePolicy.hedgeDelayMs || healthyQueue.isEmpty()))
                                || leaderStruggling
                );
                if (needDynamic && GLOBAL_ACTIVE_RACERS.get() < MAX_GLOBAL_RACER_THREADS) {
                    dynamicStarted = true;
                    Set<String> excludeSnapshot = new HashSet<>(seenApexes);
                    GLOBAL_ACTIVE_RACERS.incrementAndGet();
                    try {
                        racerPool.execute(() -> {
                            try {
                                List<String> nodes = fetchDynamicMirrors(listClient, safeMirrorLists, info.currentVersion,
                                        excludeSnapshot, null, cancelGroup, cancelled);
                                events.offer(new RaceEvent(RaceEvent.DYNAMIC_READY, null, null, nodes));
                            } finally {
                                GLOBAL_ACTIVE_RACERS.decrementAndGet();
                            }
                        });
                    } catch (RuntimeException rejected) {
                        GLOBAL_ACTIVE_RACERS.decrementAndGet();
                        dynamicDone = true;
                    }
                } else if (needDynamic) {
                    dynamicStarted = true;
                    dynamicDone = true;
                }

                int targetToLaunch = 0;
                if (leaderStruggling) {
                    loserCutActive = false;
                    leader.recentRateBps.set(0L);
                    leader.slowSinceMs.set(0L);
                    rehedgeProtectUntilMs = now + effectivePolicy.hedgeDelayMs;
                    int liveSlots = Math.max(0, effectivePolicy.maxConcurrency - liveCount);
                    int totalCap = Math.max(0, (effectivePolicy.maxConcurrency + 2) - inFlight.size());
                    targetToLaunch = Math.min(2, Math.min(liveSlots, totalCap));
                } else if (liveCount == 0) {
                    targetToLaunch = Math.min(effectivePolicy.initialConcurrency,
                            Math.max(0, effectivePolicy.maxConcurrency - inFlight.size()));
                } else if (!hasValidProgress && !loserCutActive
                        && now - lastLaunchMs >= effectivePolicy.hedgeDelayMs
                        && inFlight.size() < effectivePolicy.maxConcurrency) {
                    targetToLaunch = 1;
                } else if (!hasValidProgress && !loserCutActive
                        && liveCount < effectivePolicy.initialConcurrency
                        && !healthyQueue.isEmpty()
                        && inFlight.size() < effectivePolicy.maxConcurrency) {
                    targetToLaunch = 1;
                }

                for (int i = 0; i < targetToLaunch; i++) {
                    boolean allowCooling = liveCount == 0 || !hasValidProgress || leaderStruggling;
                    CandidateSource next = allowCooling
                            ? pollNextCandidate(healthyQueue, coolingQueue, activeApexes, true)
                            : pollDistinctApex(healthyQueue, activeApexes);
                    if (next == null && !healthyQueue.isEmpty()) next = healthyQueue.pollFirst();
                    if (next == null) break;
                    if (!launch.apply(next)) {
                        if (next.cooling) coolingQueue.addFirst(next);
                        else healthyQueue.addFirst(next);
                        break;
                    }
                    activeApexes.add(next.apex);
                    liveCount++;
                    lastLaunchMs = monotonicNowMs();
                }
                if (inFlight.isEmpty() && GLOBAL_ACTIVE_RACERS.get() >= MAX_GLOBAL_RACER_THREADS
                        && (!healthyQueue.isEmpty() || !coolingQueue.isEmpty())) {
                    throw new IOException("网络请求繁忙，请稍后重试");
                }
            }

            throw lastFailure != null ? lastFailure : new IOException("所有下载源均失败");
        } finally {
            for (RacerState r : inFlight) {
                r.cancel();
            }
            synchronized (promotionLock) {
                raceClosed.set(true);
                if (!won && finalFile != null && finalFile.exists()) {
                    finalFile.delete();
                }
            }
            racerPool.shutdownNow();
            watchdog.shutdownNow();
        }
    }

    private static File finalFileRef(File dir, String name) {
        return new File(dir, name);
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
            DownloadCancelGroup cancelGroup,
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
        if (!updatesDir.mkdirs() && !updatesDir.isDirectory()) {
            throw new IOException("无法创建临时更新目录");
        }

        OkHttpClient effectiveClient = client != null ? client : buildHttpClient();
        boolean success = false;
        try {
            File finalFile = downloadVerifiedFile(updatesDir, info, progressCallback, cancelled, activeCall, cancelGroup,
                    effectiveClient, builtInMirrors, mirrorListUrls, policy);

            verifySplitAbi(finalFile, info.assetName);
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
                if (updateSubdirName != null && !updateSubdirName.isEmpty()) {
                    cleanupUpdateSubdir(context, updateSubdirName);
                } else {
                    cleanupStaleUpdates(context);
                }
            }
        }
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
        return downloadAndVerifyApk(context, info, progressCallback, null, cancelled, activeCall,
                client, builtInMirrors, mirrorListUrls, policy, updateSubdirName);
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
