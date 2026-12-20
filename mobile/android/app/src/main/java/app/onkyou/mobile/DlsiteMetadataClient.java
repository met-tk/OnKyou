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
import java.net.URI;
import java.net.URLEncoder;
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

import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

final class DlsiteMetadataClient {
    static final List<String> SUPPORTED_LOCALES = Arrays.asList("ja_jp", "zh_cn", "zh_tw", "en_us", "ko_kr");
    private static final Pattern WORK_CODE_RE = Pattern.compile("(?i)(?<![a-zA-Z0-9])(?:RJ|BJ|VJ)\\d{6,10}(?!\\d)");
    private static final Pattern STRICT_WORK_CODE_RE = Pattern.compile("(?i)^(?:RJ|BJ|VJ)\\d{6,10}$");
    private static final Pattern BRACKETED_WORK_CODE_RE = Pattern.compile("(?i)^[\\[\\(（【]\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*[\\]\\)）】]$");
    private static final Pattern FSR_ITEM_RE = Pattern.compile("(?i)<li\\b(?=[^>]*data-list_item_product_id=\"((?:RJ|BJ|VJ)\\d{6,10})\")[^>]*>");
    private static final Pattern FSR_WORK_NAME_RE = Pattern.compile("(?is)<(?:dt|dd|div)\\b[^>]*class=\"[^\"]*\\bwork_name\\b[^\"]*\"[^>]*>.*?<a\\b[^>]*>(.*?)</a>");
    private static final Pattern FSR_MAKER_NAME_RE = Pattern.compile("(?is)<(?:dd|div)\\b[^>]*class=\"[^\"]*\\bmaker_name\\b[^\"]*\"[^>]*>.*?<a\\b[^>]*>(.*?)</a>");
    private static final Pattern HTML_BR_RE = Pattern.compile("(?i)<br\\s*/?>");
    private static final Pattern HTML_TAG_RE = Pattern.compile("<[^>]+>");
    private static final Pattern HTML_ENTITY_RE = Pattern.compile("&(?:#(\\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos|nbsp|hearts|hellip));");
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

    private static OkHttpClient buildDefaultHttpClient() {
        return new OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .callTimeout(20, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
    }

    static String normalizeLocale(String locale) {
        if (locale == null) return "zh_cn";
        String lower = locale.trim().toLowerCase(Locale.ROOT).replace('-', '_');
        return SUPPORTED_LOCALES.contains(lower) ? lower : "zh_cn";
    }

    static String extractWorkCode(String text) {
        if (text == null || text.isEmpty()) return null;
        Matcher m = WORK_CODE_RE.matcher(text);
        return m.find() ? m.group().toUpperCase(Locale.ROOT) : null;
    }

    static boolean isStrictWorkCode(String code) {
        return code != null && STRICT_WORK_CODE_RE.matcher(code).matches();
    }

    static String parseManualWorkCode(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        if (STRICT_WORK_CODE_RE.matcher(trimmed).matches()) {
            return trimmed.toUpperCase(Locale.ROOT);
        }
        Matcher bracketed = BRACKETED_WORK_CODE_RE.matcher(trimmed);
        if (bracketed.matches()) {
            return bracketed.group(1).toUpperCase(Locale.ROOT);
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
        Exception lastFailure = null;
        for (String site : targetSitesForCode(code)) {
            try {
                parsed = fetchProductJson(site, code, normLocale);
                if (parsed != null) break;
            } catch (Exception failure) {
                lastFailure = failure;
            }
        }
        if (parsed == null) {
            for (String site : targetSitesForCode(code)) {
                try {
                    parsed = fetchInfoAjax(site, code, normLocale);
                    if (parsed != null) break;
                } catch (Exception failure) {
                    lastFailure = failure;
                }
            }
        }
        if (parsed == null) {
            if (lastFailure != null) throw lastFailure;
            throw new IOException("DLsite 未找到作品 " + code);
        }

        String originalWorkno = parsed.optString("originalWorkno", "");
        if (!originalWorkno.isEmpty() && !originalWorkno.equals(code)
                && (parsed.optJSONArray("cvs") == null || parsed.optJSONArray("cvs").length() == 0
                || parsed.optJSONArray("tags") == null || parsed.optJSONArray("tags").length() == 0
                || parsed.optString("seriesName", "").isEmpty())) {
            try {
                JSONObject orig = null;
                for (String site : targetSitesForCode(originalWorkno)) {
                    try {
                        orig = fetchProductJson(site, originalWorkno, normLocale);
                        if (orig != null) break;
                    } catch (Exception ignored) {}
                }
                if (orig != null) {
                    if (parsed.optJSONArray("cvs").length() == 0) parsed.put("cvs", orig.optJSONArray("cvs"));
                    if (parsed.optJSONArray("tags").length() == 0) parsed.put("tags", orig.optJSONArray("tags"));
                    if (parsed.optString("seriesName", "").isEmpty()) {
                        parsed.put("seriesName", orig.optString("seriesName", ""));
                        parsed.put("seriesId", orig.optString("seriesId", ""));
                    }
                    if (parsed.optString("description", "").isEmpty()) parsed.put("description", orig.optString("description", ""));
                    if (parsed.optString("coverUrl", "").isEmpty()) parsed.put("coverUrl", orig.optString("coverUrl", ""));
                }
            } catch (Exception ignored) {
                // Keep translation work fields even if original backfill fails.
            }
        }
        parsed.remove("originalWorkno");

        synchronized (cacheLock) {
            putCacheLocked(cacheKey, parsed);
            saveCacheLocked();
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
        Exception lastFailure = null;
        for (String url : urls) {
            try {
                String body = fetchVerifiedString(url, MAX_JSON_BYTES * 2, normLocale, false);
                anySucceeded = true;
                String matched = parseUniqueSearchMatch(body, targetExact, targetLoose, targetCircleExact, targetCircleLoose);
                if (matched != null) return matched;
            } catch (Exception failure) {
                lastFailure = failure;
            }
        }
        if (!anySucceeded && lastFailure != null) throw lastFailure;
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
        if (!coverDir.exists() && !coverDir.mkdirs()) throw new IOException("无法创建封面目录");
        String fileName = fileBase + "." + ext;
        File dest = new File(coverDir, fileName);
        File tmp = File.createTempFile("dlcover_", ".tmp", coverDir);
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
        } catch (Exception failure) {
            tmp.delete();
            throw failure;
        }
        if (dest.exists()) dest.delete();
        if (!tmp.renameTo(dest)) {
            tmp.delete();
            throw new IOException("无法保存下载的封面");
        }
        return fileName;
    }

    private JSONObject fetchProductJson(String site, String code, String locale) throws Exception {
        String url = "https://www.dlsite.com/" + site + "/api/=/product.json?workno="
                + URLEncoder.encode(code, "UTF-8")
                + "&locale=" + URLEncoder.encode(locale, "UTF-8");
        String body = fetchVerifiedString(url, MAX_JSON_BYTES, locale);
        String trimmed = body.trim();
        if (trimmed.isEmpty() || "[]".equals(trimmed) || "null".equals(trimmed)) return null;

        JSONObject work;
        if (trimmed.startsWith("[")) {
            JSONArray arr = new JSONArray(trimmed);
            if (arr.length() == 0) return null;
            work = arr.getJSONObject(0);
        } else {
            work = new JSONObject(trimmed);
        }
        String returnedWorkno = extractWorkCode(work.optString("workno", ""));
        if (returnedWorkno == null || !returnedWorkno.equals(code)) return null;

        String title = work.optString("work_name", "").trim();
        if (title.isEmpty()) return null;

        String circle = work.optString("maker_name", "").trim();
        String makerId = work.optString("maker_id", "").trim();
        String seriesId = work.optString("series_id", "").trim();
        String seriesName = work.optString("series_name", "").trim();
        String releaseDate = normalizeReleaseDate(work.optString("regist_date", ""));
        String ageCategory = mapAgeCategory(work.optString("age_category_string", ""), work.optInt("age_category", 0));
        String description = work.optString("intro_s", "").trim();
        if (description.isEmpty()) description = work.optString("intro", "").trim();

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
        if (mainImg != null) coverUrl = normalizeHttpsImageUrl(mainImg.optString("url", ""));
        if (coverUrl.isEmpty()) coverUrl = normalizeHttpsImageUrl(work.optString("work_image", ""));

        String originalWorkno = "";
        JSONObject trans = work.optJSONObject("translation_info");
        if (trans != null && trans.optBoolean("is_translation", false)) {
            String orig = extractWorkCode(trans.optString("original_workno", ""));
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
                + URLEncoder.encode(code, "UTF-8") + "&cdn_cache_min=1";
        String body = fetchVerifiedString(url, MAX_JSON_BYTES, locale);
        JSONObject root = new JSONObject(body);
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
        String title = entry.optString("work_name", "").trim();
        if (title.isEmpty()) return null;

        String circle = entry.optString("maker_name", "").trim();
        String makerId = entry.optString("maker_id", "").trim();
        String coverUrl = normalizeHttpsImageUrl(entry.optString("work_image", ""));
        String ageCat = mapAgeCategory(entry.optString("age_category_string", ""), entry.optInt("age_category", 0));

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
        String acceptHeader = sendLocaleCookie ? "application/json, */*;q=0.1" : "application/json, text/html;q=0.9, */*;q=0.1";
        String acceptLangHeader = sendLocaleCookie ? "zh-CN,zh;q=0.9,ja;q=0.8" : "ja,zh-CN;q=0.9,en;q=0.8";
        String userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) OnKyou/" + BuildConfig.VERSION_NAME;
        String currentUrl = startUrl;
        for (int hops = 0; hops <= MAX_REDIRECTS; hops++) {
            HttpUrl parsed = HttpUrl.parse(currentUrl);
            if (parsed == null || !"https".equalsIgnoreCase(parsed.scheme()) || !isAllowedDlsiteHost(parsed.host())) {
                throw new SecurityException("已拦截非可信 DLsite 域名请求");
            }
            Request request = new Request.Builder()
                    .url(parsed)
                    .header("User-Agent", userAgent)
                    .header("Cookie", cookieHeader)
                    .header("Accept", acceptHeader)
                    .header("Accept-Language", acceptLangHeader)
                    .get()
                    .build();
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
                    throw new IOException("DLsite 返回状态码 " + code);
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
                    String name = ((JSONObject) item).optString("name", "").trim();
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
                    String name = ((JSONObject) val).optString("name", "").trim();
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
        if (raw == null || raw.isEmpty()) return "";
        String noTags = HTML_TAG_RE.matcher(HTML_BR_RE.matcher(raw).replaceAll(" ")).replaceAll("");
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
                switch (named) {
                    case "amp": replacement = "&"; break;
                    case "lt": replacement = "<"; break;
                    case "gt": replacement = ">"; break;
                    case "quot": replacement = "\""; break;
                    case "apos": replacement = "'"; break;
                    case "nbsp": replacement = " "; break;
                    case "hearts": replacement = "\u2665"; break;
                    case "hellip": replacement = "\u2026"; break;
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
            if (!cacheFile.exists() || cacheFile.length() == 0) {
                cacheData = new JSONObject();
                return;
            }
            try (FileInputStream in = new FileInputStream(cacheFile); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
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
            if (dir != null && !dir.exists()) dir.mkdirs();
            File tmp = File.createTempFile("dlsite_cache_", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(cacheData.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (cacheFile.exists()) cacheFile.delete();
            tmp.renameTo(cacheFile);
        } catch (Exception ignored) {
            // Cache persistence failure should not abort matching.
        }
    }
}
