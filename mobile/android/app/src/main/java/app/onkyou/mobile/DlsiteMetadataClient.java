package app.onkyou.mobile;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;

import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

import org.json.JSONException;

final class DlsiteMetadataClient {
    static final List<String> SUPPORTED_LOCALES = Arrays.asList("ja_jp", "zh_cn", "zh_tw", "en_us", "ko_kr");
    private static final Pattern WORK_CODE_RE = Pattern.compile("(?i)(?<![a-zA-Z0-9])(?:RJ|BJ|VJ)\\d{6,10}(?!\\d)");
    private static final Pattern STRICT_WORK_CODE_RE = Pattern.compile("(?i)^(?:RJ|BJ|VJ)\\d{6,10}$");
    private static final Pattern BRACKETED_WORK_CODE_RE = Pattern.compile("(?i)^[\\[\\(（【]\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*[\\]\\)）】]$");
    private static final Pattern FSR_ITEM_RE = Pattern.compile("(?i)<li\\b(?=[^>]*data-list_item_product_id=\"((?:RJ|BJ|VJ)\\d{6,10})\")[^>]*>");
    private static final Pattern FSR_WORK_NAME_RE = Pattern.compile("(?is)<(?:dt|dd|div)\\b[^>]*class=\"[^\"]*\\bwork_name\\b[^\"]*\"[^>]*>(?:(?!</(?:dt|dd|div)>).)*?<a\\b[^>]*>(.*?)</a>");
    private static final Pattern FSR_MAKER_NAME_RE = Pattern.compile("(?is)<(?:dd|div)\\b[^>]*class=\"[^\"]*\\bmaker_name\\b[^\"]*\"[^>]*>(?:(?!</(?:dd|div)>).)*?<a\\b[^>]*>(.*?)</a>");
    private static final Pattern HTML_BR_RE = Pattern.compile("(?i)<br\\s*/?>");
    private static final Pattern HTML_TAG_RE = Pattern.compile("<[^>]+>");
    private static final Pattern HTML_ENTITY_RE = Pattern.compile(
            "(?i)&(?:#(\\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp|hearts|hellip|times|mdash|ndash|ldquo|rdquo|lsquo|rsquo|yen|copy|reg|trade|deg|middot|bull|plusmn));");
    private static final Pattern URL_UNSAFE_KEYWORD_RE = Pattern.compile("[\\\\/?&#%]+");
    private static final Pattern WHITESPACE_RE = Pattern.compile("\\s+");
    private static final Pattern LOOSE_STRIP_RE = Pattern.compile("[\\p{Z}\\s\\p{P}\\p{S}_]+");
    private static final int MAX_SEARCH_KEYWORD_LEN = 80;
    private static final long MAX_JSON_BYTES = 4 * 1024 * 1024L;
    private static final long MAX_IMAGE_BYTES = 12 * 1024 * 1024L;
    private static final int MAX_REDIRECTS = 3;
    private static final int MAX_CACHE_ENTRIES = 2000;

    private final File cacheFile;
    private final Object cacheLock = new Object();
    private final OkHttpClient http;
    private JSONObject cacheData;

    DlsiteMetadataClient(Context context) {
        this(new File(context.getFilesDir(), "onkyou_dlsite_cache.json"), buildDefaultHttpClient());
    }

    DlsiteMetadataClient(File cacheFile, OkHttpClient http) {
        this.cacheFile = cacheFile;
        this.http = http;
        loadCache();
    }

    static final class HttpStatusException extends IOException {
        final int statusCode;

        HttpStatusException(int statusCode) {
            super(describeHttpStatus(statusCode));
            this.statusCode = statusCode;
        }
    }

    static final class ChallengeBlockedException extends IOException {
        ChallengeBlockedException(String message) {
            super(message);
        }
    }

    private static OkHttpClient buildDefaultHttpClient() {
        return new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(12, TimeUnit.SECONDS)
                .callTimeout(15, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
    }

    private static String describeHttpStatus(int code) {
        if (code == 403) return "DLsite 拒绝访问 (HTTP 403)";
        if (code == 404) return "作品或接口不存在 (HTTP 404)";
        if (code == 429) return "请求过于频繁被限流 (HTTP 429)";
        if (code >= 500) return "DLsite 服务器异常 (HTTP " + code + ")";
        return "DLsite 返回状态码 " + code;
    }

    static boolean isFatalHostFailure(Throwable err) {
        Throwable curr = err;
        for (int depth = 0; curr != null && depth < 4; depth++) {
            if (curr instanceof ChallengeBlockedException) return true;
            if (curr instanceof UnknownHostException || curr instanceof SSLException || curr instanceof ConnectException) {
                return true;
            }
            if (curr instanceof HttpStatusException) {
                int code = ((HttpStatusException) curr).statusCode;
                if (code == 429) return true;
            }
            curr = curr.getCause();
        }
        return false;
    }

    static String describeFailure(Exception err) {
        if (err == null) return "未知错误";
        if (err instanceof HttpStatusException || err instanceof ChallengeBlockedException || err instanceof SecurityException) {
            return err.getMessage() != null && !err.getMessage().isEmpty() ? err.getMessage() : "DLsite 请求被拒绝";
        }
        if (err instanceof UnknownHostException) {
            return "域名解析失败，请检查 DNS 或网络连接";
        }
        if (err instanceof SocketTimeoutException) {
            return "请求超时，请检查网络或代理设置";
        }
        if (err instanceof InterruptedIOException) {
            String msg = err.getMessage() == null ? "" : err.getMessage().toLowerCase(Locale.ROOT);
            if (msg.contains("timeout") || msg.contains("timed out")) {
                return "请求超时，请检查网络或代理设置";
            }
        }
        if (err instanceof SSLException) {
            return "HTTPS/TLS 握手失败，请检查网络环境或系统时间";
        }
        if (err instanceof ConnectException) {
            return "网络连接被拒绝或不可达，请检查网络或代理状态";
        }
        if (err instanceof JSONException) {
            return "DLsite 返回内容不是有效 JSON（可能被拦截页或验证页替代）";
        }
        String raw = err.getMessage();
        if (raw == null || raw.trim().isEmpty()) return err.getClass().getSimpleName();
        return raw.replaceAll("[\\x00-\\x1f\\x7f]", " ").trim();
    }

    private static String formatAttemptSummary(List<String> attempts, String fallback) {
        if (attempts == null || attempts.isEmpty()) return fallback;
        LinkedHashSet<String> uniqueDetails = new LinkedHashSet<>();
        for (String item : attempts) {
            int idx = item.indexOf(": ");
            uniqueDetails.add(idx >= 0 ? item.substring(idx + 2) : item);
        }
        String joined;
        if (uniqueDetails.size() == 1) {
            joined = uniqueDetails.iterator().next();
        } else {
            StringBuilder sb = new StringBuilder();
            for (String item : attempts) {
                if (sb.length() > 0) sb.append("；");
                sb.append(item);
                if (sb.length() >= 240) break;
            }
            joined = sb.toString();
        }
        if (joined.length() > 240) {
            int end = 240;
            if (Character.isHighSurrogate(joined.charAt(end - 1))) end--;
            return joined.substring(0, end) + "…";
        }
        return joined;
    }

    private static String stripBomAndTrim(String body) {
        if (body == null) return "";
        String s = body;
        if (!s.isEmpty() && s.charAt(0) == '\uFEFF') s = s.substring(1);
        return s.trim();
    }

    private static void validateJsonText(String body) throws IOException {
        String trimmed = stripBomAndTrim(body);
        if (trimmed.isEmpty()) return;
        char first = trimmed.charAt(0);
        if (first == '{' || first == '[') return;
        String lower = trimmed.substring(0, Math.min(trimmed.length(), 1024)).toLowerCase(Locale.ROOT);
        if (first == '<' && (lower.contains("cloudflare") || lower.contains("cf-challenge")
                || lower.contains("just a moment") || lower.contains("attention required")
                || lower.contains("captcha") || lower.contains("turnstile"))) {
            throw new ChallengeBlockedException("DLsite 返回验证拦截页（可能触发风控或需要代理）");
        }
        if (first == '<') {
            throw new IOException("DLsite 返回 HTML 页面而非 JSON（可能被拦截或重定向至验证页）");
        }
        throw new IOException("DLsite 返回内容不是有效 JSON");
    }

    private static String siteReferer(String url) {
        HttpUrl parsed = HttpUrl.parse(url);
        if (parsed == null) return "https://www.dlsite.com/";
        List<String> segs = parsed.pathSegments();
        if (!segs.isEmpty()) {
            String first = segs.get(0);
            if ("maniax".equals(first) || "home".equals(first) || "girls".equals(first)
                    || "books".equals(first) || "pro".equals(first) || "bl".equals(first)) {
                return "https://www.dlsite.com/" + first + "/";
            }
        }
        return "https://www.dlsite.com/";
    }

    static String normalizeLocale(String locale) {
        if (locale == null) return "zh_cn";
        String lower = locale.trim().toLowerCase(Locale.ROOT).replace('-', '_');
        return SUPPORTED_LOCALES.contains(lower) ? lower : "zh_cn";
    }

    static String optCleanString(JSONObject obj, String key) {
        if (obj == null || key == null || obj.isNull(key)) return "";
        String value = obj.optString(key, "");
        return value == null ? "" : value.trim();
    }

    static String normalizeWorkCode(String raw) {
        if (raw == null) return null;
        String upper = raw.trim().toUpperCase(Locale.ROOT);
        if (upper.length() == 9
                && (upper.startsWith("RJ") || upper.startsWith("BJ") || upper.startsWith("VJ"))
                && upper.substring(2).matches("^\\d{7}$")) {
            return upper.substring(0, 2) + "0" + upper.substring(2);
        }
        return upper;
    }

    static String extractWorkCode(String text) {
        if (text == null || text.isEmpty()) return null;
        Matcher m = WORK_CODE_RE.matcher(text);
        return m.find() ? normalizeWorkCode(m.group()) : null;
    }

    static boolean isStrictWorkCode(String code) {
        return code != null && STRICT_WORK_CODE_RE.matcher(code).matches();
    }

    static String parseManualWorkCode(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        if (STRICT_WORK_CODE_RE.matcher(trimmed).matches()) {
            return normalizeWorkCode(trimmed);
        }
        Matcher bracketed = BRACKETED_WORK_CODE_RE.matcher(trimmed);
        if (bracketed.matches()) {
            return normalizeWorkCode(bracketed.group(1));
        }
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (lower.startsWith("http://") || lower.startsWith("https://")
                || lower.contains("dlsite.com/") || lower.contains("dlsite.jp/")) {
            return extractWorkCode(trimmed);
        }
        return null;
    }

    static String[] targetSitesForCode(String code) {
        if (code != null && code.startsWith("BJ")) return new String[] { "books", "maniax", "home" };
        if (code != null && code.startsWith("VJ")) return new String[] { "pro", "maniax", "home" };
        return new String[] { "maniax", "home", "girls" };
    }

    void clearCache() {
        synchronized (cacheLock) {
            cacheData = new JSONObject();
            if (cacheFile.exists()) cacheFile.delete();
        }
    }

    JSONObject lookupById(String rawCode, String locale, boolean allowCache) throws Exception {
        String code = extractWorkCode(rawCode);
        if (code == null) throw new IllegalArgumentException("无效的作品编号");
        String normLocale = normalizeLocale(locale);
        String cacheKey = code + ":" + normLocale;

        if (allowCache) {
            synchronized (cacheLock) {
                JSONObject hit = cacheData.optJSONObject(cacheKey);
                if (hit != null && hit.optString("title", "").length() > 0) {
                    return new JSONObject(hit.toString());
                }
            }
        }

        JSONObject parsed = null;
        boolean fromInfoAjax = false;
        boolean productJsonReturnedEmpty = false;
        boolean infoAjaxBadRequest = false;
        List<String> attempts = new ArrayList<>();
        boolean abortAll = false;
        Exception fatalHostFailure = null;
        int consecutiveTimeouts = 0;
        for (String site : targetSitesForCode(code)) {
            try {
                parsed = fetchProductJson(site, code, normLocale);
                if (parsed != null) break;
                productJsonReturnedEmpty = true;
                consecutiveTimeouts = 0;
            } catch (Exception failure) {
                attempts.add(site + "/product.json: " + describeFailure(failure));
                if (isFatalHostFailure(failure)) {
                    fatalHostFailure = failure;
                    abortAll = true;
                    break;
                }
                if (failure instanceof SocketTimeoutException
                        || (failure instanceof InterruptedIOException
                        && String.valueOf(failure.getMessage()).toLowerCase(Locale.ROOT).contains("time"))) {
                    consecutiveTimeouts++;
                    if (consecutiveTimeouts >= 2) {
                        abortAll = true;
                        break;
                    }
                } else {
                    consecutiveTimeouts = 0;
                }
            }
        }
        if (parsed == null && !abortAll) {
            for (String site : targetSitesForCode(code)) {
                try {
                    parsed = fetchInfoAjax(site, code, normLocale);
                    if (parsed != null) {
                        fromInfoAjax = true;
                        break;
                    }
                    consecutiveTimeouts = 0;
                } catch (Exception failure) {
                    if (failure instanceof HttpStatusException && ((HttpStatusException) failure).statusCode == 400) {
                        infoAjaxBadRequest = true;
                    }
                    attempts.add(site + "/info/ajax: " + describeFailure(failure));
                    if (isFatalHostFailure(failure)) {
                        fatalHostFailure = failure;
                        break;
                    }
                    if (failure instanceof SocketTimeoutException
                            || (failure instanceof InterruptedIOException
                            && String.valueOf(failure.getMessage()).toLowerCase(Locale.ROOT).contains("time"))) {
                        consecutiveTimeouts++;
                        if (consecutiveTimeouts >= 2) break;
                    } else {
                        consecutiveTimeouts = 0;
                    }
                }
            }
        }
        if (parsed == null) {
            if (fatalHostFailure == null && productJsonReturnedEmpty && infoAjaxBadRequest) {
                throw new IOException("作品编号 " + code + " 位数异常或不存在（DLsite 有效编号通常为 6 位或 8 位）");
            }
            String msg = formatAttemptSummary(
                    attempts,
                    "DLsite 未返回作品 " + code + " 的资料（可能已下架、地区受限或编号不存在）");
            throw fatalHostFailure != null ? new IOException(msg, fatalHostFailure) : new IOException(msg);
        }

        boolean backfillIncomplete = false;
        String originalWorkno = optCleanString(parsed, "originalWorkno");
        if (!originalWorkno.isEmpty() && !originalWorkno.equals(code)
                && (parsed.optJSONArray("cvs") == null || parsed.optJSONArray("cvs").length() == 0
                || parsed.optJSONArray("tags") == null || parsed.optJSONArray("tags").length() == 0
                || optCleanString(parsed, "seriesName").isEmpty())) {
            try {
                JSONObject orig = null;
                for (String site : targetSitesForCode(originalWorkno)) {
                    try {
                        orig = fetchProductJson(site, originalWorkno, normLocale);
                        if (orig != null) break;
                    } catch (Exception failure) {
                        if (isFatalHostFailure(failure)) {
                            backfillIncomplete = true;
                            break;
                        }
                    }
                }
                if (orig != null) {
                    if (parsed.optJSONArray("cvs").length() == 0) parsed.put("cvs", orig.optJSONArray("cvs"));
                    if (parsed.optJSONArray("tags").length() == 0) parsed.put("tags", orig.optJSONArray("tags"));
                    if (optCleanString(parsed, "seriesName").isEmpty()) {
                        parsed.put("seriesName", optCleanString(orig, "seriesName"));
                        parsed.put("seriesId", optCleanString(orig, "seriesId"));
                    }
                    if (optCleanString(parsed, "description").isEmpty()) parsed.put("description", optCleanString(orig, "description"));
                    if (optCleanString(parsed, "coverUrl").isEmpty()) parsed.put("coverUrl", optCleanString(orig, "coverUrl"));
                } else {
                    backfillIncomplete = true;
                }
            } catch (Exception ignored) {
                backfillIncomplete = true;
            }
        }
        parsed.remove("originalWorkno");

        if (!fromInfoAjax && !backfillIncomplete) {
            synchronized (cacheLock) {
                putCacheLocked(cacheKey, parsed);
                saveCacheLocked();
            }
        }
        return parsed;
    }

    String searchUniqueWorkCodeByTitle(String title, String circle, String locale) throws Exception {
        String queryTitle = title == null ? "" : title.trim();
        String targetExact = normalizeExact(queryTitle);
        String targetLoose = normalizeLoose(queryTitle);
        if (queryTitle.length() < 4 || queryTitle.length() > 240 || targetLoose.length() < 3) return null;

        String targetCircleExact = normalizeExact(circle);
        String targetCircleLoose = normalizeLoose(circle);
        String normLocale = normalizeLocale(locale);

        String primaryKw = sanitizeKeyword(queryTitle);
        if (primaryKw.isEmpty()) return null;
        String shortKw = buildSearchKeyword(queryTitle);

        List<String> urls = new ArrayList<>();
        String encodedPrimary = encodeKeyword(primaryKw);
        urls.add("https://www.dlsite.com/maniax/fsr/ajax/=/language/jp/keyword/" + encodedPrimary + "/work_type/SOU");
        urls.add("https://www.dlsite.com/maniax/fsr/ajax/=/keyword/" + encodedPrimary + "/work_type/SOU");
        urls.add("https://www.dlsite.com/home/fsr/ajax/=/keyword/" + encodedPrimary + "/work_type/SOU");
        urls.add("https://www.dlsite.com/girls/fsr/ajax/=/keyword/" + encodedPrimary + "/work_type/SOU");
        if (!shortKw.isEmpty() && !shortKw.equals(primaryKw)) {
            String encodedShort = encodeKeyword(shortKw);
            urls.add("https://www.dlsite.com/maniax/fsr/ajax/=/keyword/" + encodedShort + "/work_type/SOU");
            urls.add("https://www.dlsite.com/home/fsr/ajax/=/keyword/" + encodedShort + "/work_type/SOU");
        }

        boolean anySucceeded = false;
        List<String> attempts = new ArrayList<>();
        int consecutiveTimeouts = 0;
        for (String url : urls) {
            try {
                String body = fetchVerifiedString(url, MAX_JSON_BYTES * 2, normLocale, false);
                validateJsonText(body);
                String cleanBody = stripBomAndTrim(body);
                if (cleanBody.isEmpty()) {
                    throw new IOException("DLsite 搜索返回空响应");
                }
                String matched = parseUniqueSearchMatch(cleanBody, targetExact, targetLoose, targetCircleExact, targetCircleLoose);
                anySucceeded = true;
                consecutiveTimeouts = 0;
                if (matched != null) return matched;
            } catch (Exception failure) {
                attempts.add(describeFailure(failure));
                if (isFatalHostFailure(failure)) {
                    throw new IOException(describeFailure(failure), failure);
                }
                if (failure instanceof SocketTimeoutException
                        || (failure instanceof InterruptedIOException
                        && String.valueOf(failure.getMessage()).toLowerCase(Locale.ROOT).contains("time"))) {
                    consecutiveTimeouts++;
                    if (consecutiveTimeouts >= 2) {
                        throw new IOException(describeFailure(failure), failure);
                    }
                } else {
                    consecutiveTimeouts = 0;
                }
            }
        }
        if (!anySucceeded && !attempts.isEmpty()) {
            throw new IOException(formatAttemptSummary(attempts, "DLsite 搜索请求失败"));
        }
        return null;
    }

    private static String parseUniqueSearchMatch(
            String body,
            String targetExact,
            String targetLoose,
            String targetCircleExact,
            String targetCircleLoose
    ) throws Exception {
        JSONObject result = new JSONObject(body);
        Object rawHtml = result.opt("search_result");
        if (!(rawHtml instanceof String)) return null;
        String html = (String) rawHtml;

        JSONObject pageInfo = result.optJSONObject("page_info");
        if (pageInfo != null) {
            int count = pageInfo.optInt("count", 0);
            int lastIndice = pageInfo.optInt("last_indice", 30);
            if (lastIndice <= 0) lastIndice = 30;
            if (count > lastIndice) return null;
        }

        Matcher itemMatcher = FSR_ITEM_RE.matcher(html);
        List<Integer> starts = new ArrayList<>();
        List<String> ids = new ArrayList<>();
        while (itemMatcher.find()) {
            starts.add(itemMatcher.end());
            ids.add(itemMatcher.group(1).toUpperCase(Locale.ROOT));
        }

        Set<String> exactMatched = new LinkedHashSet<>();
        Set<String> looseMatched = new LinkedHashSet<>();
        for (int i = 0; i < ids.size(); i++) {
            int start = starts.get(i);
            int end = (i + 1 < starts.size()) ? starts.get(i + 1) : html.length();
            String block = html.substring(start, end);

            Matcher nameMatcher = FSR_WORK_NAME_RE.matcher(block);
            if (!nameMatcher.find()) continue;
            String rawItemTitle = stripHtmlEntities(nameMatcher.group(1));
            String itemExact = normalizeExact(rawItemTitle);
            String itemLoose = normalizeLoose(rawItemTitle);

            boolean isExactTitle = itemExact.equals(targetExact);
            boolean isLooseTitle = targetLoose.length() >= 4 && itemLoose.equals(targetLoose);
            if (!isExactTitle && !isLooseTitle) continue;

            if (!targetCircleExact.isEmpty() || !targetCircleLoose.isEmpty()) {
                Matcher makerMatcher = FSR_MAKER_NAME_RE.matcher(block);
                String rawCircle = makerMatcher.find() ? stripHtmlEntities(makerMatcher.group(1)) : "";
                if (!circleMatches(rawCircle, targetCircleExact, targetCircleLoose)) continue;
            }
            if (isExactTitle) exactMatched.add(ids.get(i));
            if (isLooseTitle) looseMatched.add(ids.get(i));
        }
        if (exactMatched.size() == 1) return exactMatched.iterator().next();
        if (exactMatched.isEmpty() && looseMatched.size() == 1) return looseMatched.iterator().next();
        return null;
    }

    private static boolean circleMatches(String rawCircle, String targetCircleExact, String targetCircleLoose) {
        if (rawCircle == null || rawCircle.trim().isEmpty()) return false;
        String itemExact = normalizeExact(rawCircle);
        if (!targetCircleExact.isEmpty() && itemExact.equals(targetCircleExact)) return true;
        String itemLoose = normalizeLoose(rawCircle);
        if (targetCircleLoose.isEmpty() || itemLoose.isEmpty()) return false;
        if (itemLoose.equals(targetCircleLoose)) return true;
        return itemLoose.length() >= 3 && targetCircleLoose.length() >= 3
                && (itemLoose.startsWith(targetCircleLoose) || targetCircleLoose.startsWith(itemLoose));
    }

    private static String encodeKeyword(String keyword) throws Exception {
        return URLEncoder.encode(keyword, "UTF-8").replace("+", "%20");
    }

    String downloadCover(String imageUrl, File coverDir, String fileBase) throws Exception {
        if (imageUrl == null || imageUrl.isEmpty()) return null;
        byte[] bytes = fetchVerifiedBytes(imageUrl, MAX_IMAGE_BYTES, "ja_jp", false);
        String ext = detectImageExtension(bytes);
        if (ext == null) throw new IOException("不支持的封面图片格式");
        if (!coverDir.mkdirs() && !coverDir.isDirectory()) throw new IOException("无法创建封面目录");
        String fileName = fileBase + "." + ext;
        File dest = new File(coverDir, fileName);
        File tmp = File.createTempFile("dlcover_", ".tmp", coverDir);
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
            out.getFD().sync();
        } catch (Exception failure) {
            tmp.delete();
            throw failure;
        }
        if (!tmp.renameTo(dest)) {
            if (dest.exists() && dest.delete() && tmp.renameTo(dest)) {
                return fileName;
            }
            tmp.delete();
            throw new IOException("无法保存下载的封面");
        }
        return fileName;
    }

    private static String extractProductRecordCode(JSONObject item) {
        if (item == null) return null;
        String workno = extractWorkCode(optCleanString(item, "workno"));
        if (workno != null) return workno;
        return extractWorkCode(optCleanString(item, "product_id"));
    }

    private JSONObject fetchProductJson(String site, String code, String locale) throws Exception {
        String url = "https://www.dlsite.com/" + site + "/api/=/product.json?workno="
                + URLEncoder.encode(code, "UTF-8")
                + "&locale=" + URLEncoder.encode(locale, "UTF-8");
        String body = fetchVerifiedString(url, MAX_JSON_BYTES, locale);
        validateJsonText(body);
        String trimmed = stripBomAndTrim(body);
        if (trimmed.isEmpty() || "[]".equals(trimmed) || "null".equals(trimmed) || "{}".equals(trimmed)) return null;

        JSONObject work = null;
        boolean matchedByObjectKey = false;
        if (trimmed.startsWith("[")) {
            JSONArray arr = new JSONArray(trimmed);
            if (arr.length() == 0) return null;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String itemCode = extractProductRecordCode(item);
                if (code.equals(itemCode)) {
                    work = item;
                    break;
                }
            }
            if (work == null) return null;
        } else {
            JSONObject root = new JSONObject(trimmed);
            JSONObject keyed = root.optJSONObject(code);
            if (keyed == null) {
                Iterator<String> keys = root.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (code.equalsIgnoreCase(k)) {
                        keyed = root.optJSONObject(k);
                        break;
                    }
                }
            }
            if (keyed != null) {
                work = keyed;
                matchedByObjectKey = true;
            } else {
                work = root;
            }
        }
        String returnedWorkno = extractProductRecordCode(work);
        if (returnedWorkno != null && !returnedWorkno.equals(code)) return null;
        if (returnedWorkno == null) {
            if (!matchedByObjectKey) return null;
            returnedWorkno = code;
        }

        String title = optCleanString(work, "work_name");
        if (title.isEmpty()) return null;

        String circle = optCleanString(work, "maker_name");
        String makerId = optCleanString(work, "maker_id");
        String seriesId = optCleanString(work, "series_id");
        String seriesName = optCleanString(work, "series_name");
        String releaseDate = normalizeReleaseDate(optCleanString(work, "regist_date"));
        String ageCategory = mapAgeCategory(optCleanString(work, "age_category_string"), work.optInt("age_category", 0));
        String description = stripHtmlEntities(optCleanString(work, "intro_s"), true);
        if (description.isEmpty()) description = stripHtmlEntities(optCleanString(work, "intro"), true);

        Set<String> cvSet = new LinkedHashSet<>();
        JSONObject creaters = work.optJSONObject("creaters");
        if (creaters != null) {
            extractNamedList(creaters.opt("voice_by"), cvSet);
        }
        if (cvSet.isEmpty()) extractNamedList(work.opt("voice_by"), cvSet);

        Set<String> tagSet = new LinkedHashSet<>();
        extractNamedList(work.opt("genres"), tagSet);
        extractNamedList(work.opt("genres_replaced"), tagSet);

        String coverUrl = "";
        JSONObject mainImg = work.optJSONObject("image_main");
        if (mainImg != null) coverUrl = normalizeHttpsImageUrl(optCleanString(mainImg, "url"));
        if (coverUrl.isEmpty()) coverUrl = normalizeHttpsImageUrl(optCleanString(work, "work_image"));

        String originalWorkno = "";
        JSONObject trans = work.optJSONObject("translation_info");
        if (trans != null && (trans.optBoolean("is_translation", false) || trans.optBoolean("is_child", false))) {
            String orig = extractWorkCode(optCleanString(trans, "original_workno"));
            if (orig != null) originalWorkno = orig;
        }

        return new JSONObject()
                .put("rjId", returnedWorkno)
                .put("title", title)
                .put("circle", circle)
                .put("makerId", makerId)
                .put("seriesId", seriesId)
                .put("seriesName", seriesName)
                .put("releaseDate", releaseDate)
                .put("ageCategory", ageCategory)
                .put("description", description)
                .put("cvs", new JSONArray(cvSet))
                .put("tags", new JSONArray(tagSet))
                .put("coverUrl", coverUrl)
                .put("originalWorkno", originalWorkno);
    }

    private JSONObject fetchInfoAjax(String site, String code, String locale) throws Exception {
        String url = "https://www.dlsite.com/" + site + "/product/info/ajax?product_id="
                + URLEncoder.encode(code, "UTF-8");
        String body = fetchVerifiedString(url, MAX_JSON_BYTES, locale, false);
        validateJsonText(body);
        String trimmed = stripBomAndTrim(body);
        if (trimmed.isEmpty() || "[]".equals(trimmed) || "null".equals(trimmed) || "{}".equals(trimmed)) return null;
        JSONObject root = new JSONObject(trimmed);
        JSONObject entry = root.optJSONObject(code);
        if (entry == null) {
            Iterator<String> keys = root.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (code.equalsIgnoreCase(k)) {
                    entry = root.optJSONObject(k);
                    break;
                }
            }
        }
        if (entry == null) return null;
        String title = optCleanString(entry, "work_name");
        if (title.isEmpty()) return null;

        String circle = optCleanString(entry, "maker_name");
        String makerId = optCleanString(entry, "maker_id");
        String coverUrl = normalizeHttpsImageUrl(optCleanString(entry, "work_image"));
        String ageCat = mapAgeCategory(optCleanString(entry, "age_category_string"), entry.optInt("age_category", 0));

        return new JSONObject()
                .put("rjId", code)
                .put("title", title)
                .put("circle", circle)
                .put("makerId", makerId)
                .put("seriesId", "")
                .put("seriesName", "")
                .put("releaseDate", "")
                .put("ageCategory", ageCat)
                .put("description", "")
                .put("cvs", new JSONArray())
                .put("tags", new JSONArray())
                .put("coverUrl", coverUrl)
                .put("originalWorkno", "");
    }

    private String fetchVerifiedString(String startUrl, long maxBytes, String locale) throws Exception {
        return fetchVerifiedString(startUrl, maxBytes, locale, true);
    }

    private String fetchVerifiedString(String startUrl, long maxBytes, String locale, boolean sendLocaleCookie) throws Exception {
        byte[] bytes = fetchVerifiedBytes(startUrl, maxBytes, locale, sendLocaleCookie);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private byte[] fetchVerifiedBytes(String startUrl, long maxBytes, String locale, boolean sendLocaleCookie) throws Exception {
        String cookieLocale = normalizeLocale(locale).replace('_', '-');
        String cookieHeader = sendLocaleCookie ? ("adultchecked=1; locale=" + cookieLocale) : "adultchecked=1";
        String acceptHeader = sendLocaleCookie ? "application/json, */*;q=0.1" : "application/json, text/javascript, */*;q=0.1";
        String acceptLangHeader = sendLocaleCookie ? "zh-CN,zh;q=0.9,ja;q=0.8" : "ja,zh-CN;q=0.9,en;q=0.8";
        String userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) OnKyou/" + BuildConfig.VERSION_NAME;
        String referer = siteReferer(startUrl);
        boolean isAjax = startUrl.contains("/ajax");
        String currentUrl = startUrl;
        for (int hops = 0; hops <= MAX_REDIRECTS; hops++) {
            HttpUrl parsed = HttpUrl.parse(currentUrl);
            if (parsed == null || !"https".equalsIgnoreCase(parsed.scheme())
                    || parsed.port() != 443
                    || !parsed.username().isEmpty() || !parsed.password().isEmpty()
                    || !isAllowedDlsiteHost(parsed.host())) {
                throw new SecurityException("已拦截非可信 DLsite 域名请求");
            }
            Request.Builder reqBuilder = new Request.Builder()
                    .url(parsed)
                    .header("User-Agent", userAgent)
                    .header("Cookie", cookieHeader)
                    .header("Accept", acceptHeader)
                    .header("Accept-Language", acceptLangHeader)
                    .header("Referer", referer)
                    .get();
            if (isAjax) reqBuilder.header("X-Requested-With", "XMLHttpRequest");
            Request request = reqBuilder.build();
            try (Response response = http.newCall(request).execute()) {
                int code = response.code();
                if (code >= 300 && code < 400) {
                    String location = response.header("Location");
                    if (location == null || location.isEmpty()) throw new IOException("DLsite 重定向缺少目标地址");
                    HttpUrl resolved = parsed.resolve(location);
                    if (resolved == null) throw new SecurityException("无效的重定向目标");
                    currentUrl = resolved.toString();
                    continue;
                }
                if (!response.isSuccessful() || response.body() == null) {
                    throw new HttpStatusException(code);
                }
                long cl = response.body().contentLength();
                if (cl > maxBytes) throw new IOException("DLsite 响应体积过大");
                try (InputStream in = response.body().byteStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16 * 1024];
                    long total = 0L;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > maxBytes) throw new IOException("DLsite 响应体积超出上限");
                        out.write(buf, 0, n);
                    }
                    return out.toByteArray();
                }
            }
        }
        throw new IOException("DLsite 重定向次数过多");
    }

    static boolean isAllowedDlsiteHost(String host) {
        if (host == null || host.isEmpty()) return false;
        String lower = host.toLowerCase(Locale.ROOT);
        return lower.equals("dlsite.com")
                || lower.endsWith(".dlsite.com")
                || lower.equals("dlsite.jp")
                || lower.endsWith(".dlsite.jp");
    }

    private static String normalizeHttpsImageUrl(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "";
        String url = raw.trim();
        if (url.startsWith("//")) url = "https:" + url;
        else if (url.startsWith("http://")) url = "https://" + url.substring(7);
        try {
            URI u = URI.create(url);
            if (!"https".equalsIgnoreCase(u.getScheme()) || !isAllowedDlsiteHost(u.getHost())) return "";
            return url;
        } catch (Exception ignored) {
            return "";
        }
    }

    private static void extractNamedList(Object raw, Set<String> out) {
        if (raw == null || raw == JSONObject.NULL) return;
        if (raw instanceof JSONArray) {
            JSONArray arr = (JSONArray) raw;
            for (int i = 0; i < arr.length(); i++) {
                Object item = arr.opt(i);
                if (item instanceof JSONObject) {
                    String name = optCleanString((JSONObject) item, "name");
                    if (!name.isEmpty()) out.add(name);
                } else if (item instanceof String) {
                    String name = ((String) item).trim();
                    if (!name.isEmpty()) out.add(name);
                }
            }
        } else if (raw instanceof JSONObject) {
            JSONObject obj = (JSONObject) raw;
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                Object val = obj.opt(keys.next());
                if (val instanceof JSONObject) {
                    String name = optCleanString((JSONObject) val, "name");
                    if (!name.isEmpty()) out.add(name);
                } else if (val instanceof String) {
                    String name = ((String) val).trim();
                    if (!name.isEmpty()) out.add(name);
                }
            }
        }
    }

    private static String normalizeReleaseDate(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "";
        String clean = raw.trim();
        return clean.length() >= 10 ? clean.substring(0, 10) : clean;
    }

    private static String mapAgeCategory(String str, int num) {
        String s = str == null ? "" : str.trim().toLowerCase(Locale.ROOT);
        if ("adult".equals(s) || num == 3) return "R18";
        if ("r15".equals(s) || num == 2) return "R15";
        if ("general".equals(s) || num == 1) return "GEN";
        return str == null ? "" : str.trim();
    }

    static String stripHtmlEntities(String raw) {
        return stripHtmlEntities(raw, false);
    }

    static String stripHtmlEntities(String raw, boolean preserveNewlines) {
        if (raw == null || raw.isEmpty()) return "";
        String brReplaced = HTML_BR_RE.matcher(raw).replaceAll(preserveNewlines ? "\n" : " ");
        String noTags = HTML_TAG_RE.matcher(brReplaced).replaceAll("");
        Matcher m = HTML_ENTITY_RE.matcher(noTags);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            String replacement = m.group(0);
            String dec = m.group(1);
            String hex = m.group(2);
            String named = m.group(3);
            if (dec != null) {
                try {
                    int cp = Integer.parseInt(dec, 10);
                    if (cp > 0 && cp <= Character.MAX_CODE_POINT && !(cp >= Character.MIN_SURROGATE && cp <= Character.MAX_SURROGATE)) {
                        replacement = new String(Character.toChars(cp));
                    }
                } catch (Exception ignored) {}
            } else if (hex != null) {
                try {
                    int cp = Integer.parseInt(hex, 16);
                    if (cp > 0 && cp <= Character.MAX_CODE_POINT && !(cp >= Character.MIN_SURROGATE && cp <= Character.MAX_SURROGATE)) {
                        replacement = new String(Character.toChars(cp));
                    }
                } catch (Exception ignored) {}
            } else if (named != null) {
                switch (named.toLowerCase(Locale.ROOT)) {
                    case "amp": replacement = "&"; break;
                    case "lt": replacement = "<"; break;
                    case "gt": replacement = ">"; break;
                    case "quot": replacement = "\""; break;
                    case "apos": replacement = "'"; break;
                    case "nbsp": replacement = " "; break;
                    case "hearts": replacement = "\u2665"; break;
                    case "hellip": replacement = "\u2026"; break;
                    case "times": replacement = "\u00d7"; break;
                    case "mdash": replacement = "\u2014"; break;
                    case "ndash": replacement = "\u2013"; break;
                    case "ldquo": replacement = "\u201c"; break;
                    case "rdquo": replacement = "\u201d"; break;
                    case "lsquo": replacement = "\u2018"; break;
                    case "rsquo": replacement = "\u2019"; break;
                    case "yen": replacement = "\u00a5"; break;
                    case "copy": replacement = "\u00a9"; break;
                    case "reg": replacement = "\u00ae"; break;
                    case "trade": replacement = "\u2122"; break;
                    case "deg": replacement = "\u00b0"; break;
                    case "middot": replacement = "\u00b7"; break;
                    case "bull": replacement = "\u2022"; break;
                    case "plusmn": replacement = "\u00b1"; break;
                    default: break;
                }
            }
            m.appendReplacement(sb, Matcher.quoteReplacement(replacement));
        }
        m.appendTail(sb);
        return sb.toString().trim();
    }

    static String sanitizeKeyword(String raw) {
        if (raw == null) return "";
        String s = URL_UNSAFE_KEYWORD_RE.matcher(raw).replaceAll(" ");
        return WHITESPACE_RE.matcher(s).replaceAll(" ").trim();
    }

    static String buildSearchKeyword(String title) {
        String s = sanitizeKeyword(title);
        if (s.length() <= MAX_SEARCH_KEYWORD_LEN) return s;
        int end = MAX_SEARCH_KEYWORD_LEN;
        if (Character.isHighSurrogate(s.charAt(end - 1))) end--;
        return s.substring(0, end).trim();
    }

    static String normalizeExact(String raw) {
        if (raw == null) return "";
        String s = Normalizer.normalize(raw, Normalizer.Form.NFKC)
                .replace('\u301c', '~')
                .replace('\uff5e', '~');
        return WHITESPACE_RE.matcher(s).replaceAll(" ").trim().toLowerCase(Locale.JAPAN);
    }

    static String normalizeLoose(String raw) {
        if (raw == null) return "";
        String s = Normalizer.normalize(raw, Normalizer.Form.NFKC);
        return LOOSE_STRIP_RE.matcher(s).replaceAll("").toLowerCase(Locale.JAPAN);
    }

    private static String detectImageExtension(byte[] b) {
        if (b == null || b.length < 12) return null;
        if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) return "jpg";
        if ((b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "png";
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "webp";
        if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "gif";
        return null;
    }

    private void loadCache() {
        synchronized (cacheLock) {
            if (!cacheFile.exists() || cacheFile.length() == 0 || cacheFile.length() > MAX_JSON_BYTES * 2) {
                cacheData = new JSONObject();
                return;
            }
            try (FileInputStream in = new FileInputStream(cacheFile); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                long total = 0L;
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_JSON_BYTES * 2) {
                        cacheData = new JSONObject();
                        return;
                    }
                    out.write(buf, 0, n);
                }
                cacheData = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            } catch (Exception ignored) {
                cacheData = new JSONObject();
            }
        }
    }

    private void putCacheLocked(String key, JSONObject value) throws Exception {
        if (cacheData.length() >= MAX_CACHE_ENTRIES) {
            Iterator<String> it = cacheData.keys();
            List<String> drop = new ArrayList<>();
            int count = 0;
            while (it.hasNext() && count < 200) {
                drop.add(it.next());
                count++;
            }
            for (String k : drop) cacheData.remove(k);
        }
        cacheData.put(key, new JSONObject(value.toString()));
    }

    private void saveCacheLocked() {
        try {
            File dir = cacheFile.getParentFile();
            if (dir != null && !dir.mkdirs() && !dir.isDirectory()) return;
            File tmp = File.createTempFile("dlsite_cache_", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(cacheData.toString().getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            } catch (Exception err) {
                tmp.delete();
                throw err;
            }
            if (!tmp.renameTo(cacheFile)) {
                if (!cacheFile.exists() || !cacheFile.delete() || !tmp.renameTo(cacheFile)) {
                    tmp.delete();
                }
            }
        } catch (Exception ignored) {
            // Cache persistence failure should not abort matching.
        }
    }
}
