package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

import static org.junit.Assert.*;

public class DlsiteWorkCodeTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Response jsonResponse(Request request, String json) {
        return new Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(ResponseBody.create(json, null))
                .build();
    }

    private static void writeText(File file, String content) throws Exception {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String readText(File file) throws Exception {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    @Test
    public void extractWorkCodeHandlesSixEightTenDigitsAndBoundaries() {
        assertEquals("RJ382764", DlsiteMetadataClient.extractWorkCode("RJ382764"));
        assertEquals("RJ01669388", DlsiteMetadataClient.extractWorkCode("RJ01669388"));
        assertEquals("RJ01669388", DlsiteMetadataClient.extractWorkCode("rj01669388"));
        assertEquals("BJ01234567", DlsiteMetadataClient.extractWorkCode("BJ01234567"));
        assertEquals("VJ01234567", DlsiteMetadataClient.extractWorkCode("VJ01234567"));
        assertEquals("RJ0123456789", DlsiteMetadataClient.extractWorkCode("RJ0123456789"));

        assertEquals("RJ01669388", DlsiteMetadataClient.extractWorkCode("(R18)[社团][RJ01669388] 作品名"));
        assertEquals("RJ01669388", DlsiteMetadataClient.extractWorkCode("中文前缀/rj01669388_ver2"));
        assertEquals("RJ01669388", DlsiteMetadataClient.extractWorkCode("https://www.dlsite.com/maniax/work/=/product_id/RJ01669388.html"));

        assertNull(DlsiteMetadataClient.extractWorkCode("RJ12345"));
        assertNull(DlsiteMetadataClient.extractWorkCode("RJ01669388999"));
        assertNull(DlsiteMetadataClient.extractWorkCode("ARJ01669388"));
        assertNull(DlsiteMetadataClient.extractWorkCode("1RJ01669388"));
        assertNull(DlsiteMetadataClient.extractWorkCode(""));
        assertNull(DlsiteMetadataClient.extractWorkCode(null));
    }

    @Test
    public void parseManualWorkCodeAcceptsCleanFormsAndRejectsMalformedInputs() {
        assertEquals("RJ382764", DlsiteMetadataClient.parseManualWorkCode("RJ382764"));
        assertEquals("RJ01669388", DlsiteMetadataClient.parseManualWorkCode("  rj01669388  "));
        assertEquals("BJ01234567", DlsiteMetadataClient.parseManualWorkCode("[bj01234567]"));
        assertEquals("VJ01234567", DlsiteMetadataClient.parseManualWorkCode("（VJ01234567）"));
        assertEquals("RJ0123456789", DlsiteMetadataClient.parseManualWorkCode("【RJ0123456789】"));
        assertEquals("RJ01669388", DlsiteMetadataClient.parseManualWorkCode("https://www.dlsite.com/maniax/work/=/product_id/RJ01669388.html"));
        assertEquals("RJ01669388", DlsiteMetadataClient.parseManualWorkCode("dlsite.jp/maniax/work/=/product_id/rj01669388.html"));

        assertNull(DlsiteMetadataClient.parseManualWorkCode(""));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("   "));
        assertNull(DlsiteMetadataClient.parseManualWorkCode(null));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("RJ016693 88"));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("RJ01669388abc"));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("RJ01669388999"));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("RJ12345"));
        assertNull(DlsiteMetadataClient.parseManualWorkCode("XX01669388"));
    }

    @Test
    public void lookupByIdRequestsFullEightDigitCodeAndCachesUnderFullKey() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "dlsite_cache.json");
        List<String> requestedUrls = new ArrayList<>();

        String transJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01669388")
                .put("work_name", "八位翻译作品")
                .put("maker_name", "翻译社团")
                .put("translation_info", new JSONObject()
                        .put("is_translation", true)
                        .put("original_workno", "RJ01554433"))).toString();
        String origJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01554433")
                .put("work_name", "原版作品")
                .put("maker_name", "原版社团")
                .put("series_id", "SRI123")
                .put("series_name", "测试系列")
                .put("creaters", new JSONObject().put("voice_by", new JSONArray().put(new JSONObject().put("name", "声优甲"))))
                .put("genres", new JSONArray().put(new JSONObject().put("name", "耳舐め")))).toString();

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request request = chain.request();
            String url = request.url().toString();
            requestedUrls.add(url);
            String workno = request.url().queryParameter("workno");
            if ("RJ01669388".equals(workno)) {
                return jsonResponse(request, transJson);
            }
            if ("RJ01554433".equals(workno)) {
                return jsonResponse(request, origJson);
            }
            return jsonResponse(request, "[]");
        }).build();

        DlsiteMetadataClient metadataClient = new DlsiteMetadataClient(cacheFile, client);
        JSONObject info = metadataClient.lookupById("RJ01669388", "zh_cn", false);

        assertEquals("RJ01669388", info.getString("rjId"));
        assertEquals("八位翻译作品", info.getString("title"));
        assertEquals("测试系列", info.getString("seriesName"));
        assertEquals("声优甲", info.getJSONArray("cvs").getString(0));
        assertEquals("耳舐め", info.getJSONArray("tags").getString(0));

        assertEquals(2, requestedUrls.size());
        assertTrue(requestedUrls.get(0).contains("workno=RJ01669388"));
        assertFalse(requestedUrls.get(0).contains("workno=RJ016693&"));
        assertTrue(requestedUrls.get(1).contains("workno=RJ01554433"));

        String cachedText = readText(cacheFile);
        JSONObject cachedRoot = new JSONObject(cachedText);
        assertTrue(cachedRoot.has("RJ01669388:zh_cn"));
        assertFalse(cachedRoot.has("RJ016693:zh_cn"));

        requestedUrls.clear();
        JSONObject cacheHit = metadataClient.lookupById("RJ01669388", "zh_cn", true);
        assertEquals("RJ01669388", cacheHit.getString("rjId"));
        assertTrue(requestedUrls.isEmpty());
    }

    @Test
    public void parseFolderNameExtractsFullCodeWithoutLeavingTrailingDigits() {
        LocalLibraryStore.ParsedFolderName p8 = LocalLibraryStore.parseFolderName("[RJ01669388] 睡眠導入");
        assertEquals("RJ01669388", p8.rjId);
        assertEquals("睡眠導入", p8.title);
        assertFalse(p8.title.contains("88]"));

        LocalLibraryStore.ParsedFolderName pCircleCv = LocalLibraryStore.parseFolderName("[社团][RJ01669388] 作品名 (CV. 声优A)");
        assertEquals("RJ01669388", pCircleCv.rjId);
        assertEquals("社团", pCircleCv.circle);
        assertEquals("作品名", pCircleCv.title);
        assertEquals(Collections.singletonList("声优A"), pCircleCv.cvs);

        LocalLibraryStore.ParsedFolderName p6 = LocalLibraryStore.parseFolderName("[RJ382764] 六位作品");
        assertEquals("RJ382764", p6.rjId);
        assertEquals("六位作品", p6.title);

        LocalLibraryStore.ParsedFolderName p10 = LocalLibraryStore.parseFolderName("RJ0123456789 十位作品");
        assertEquals("RJ0123456789", p10.rjId);
        assertEquals("十位作品", p10.title);
    }

    @Test
    public void updateWorkAndSyncWorkMetadataPreserveFullEightDigitCode() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "library.json");
        File coverDir = new File(root, "covers");
        File thumbDir = new File(root, "thumbs");
        File cacheFile = new File(root, "dlsite_cache.json");
        String workId = "0123456789abcdef";

        JSONObject initialState = new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray())
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject()
                        .put("scraperLocale", "zh_cn")
                        .put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray().put(new JSONObject()
                        .put("id", workId)
                        .put("rootId", "root1")
                        .put("title", "本地旧标题")
                        .put("manualTitle", "")
                        .put("rjId", "RJ016693")
                        .put("manualRjId", "")
                        .put("circle", "旧社团")
                        .put("cvs", new JSONArray())
                        .put("tags", new JSONArray())
                        .put("description", "")
                        .put("makerId", "")
                        .put("seriesId", "")
                        .put("seriesName", "")
                        .put("releaseDate", "")
                        .put("ageCategory", "")
                        .put("coverEntryId", "")
                        .put("coverCacheFile", "")
                        .put("audioCount", 1)
                        .put("videoCount", 0)
                        .put("formats", new JSONArray().put("MP3"))
                        .put("addedAt", "2026-01-01T00:00:00Z")
                        .put("modifiedAt", "2026-01-01T00:00:00Z")
                        .put("lastPlayedAt", JSONObject.NULL)
                        .put("favorite", false)
                        .put("metadataStatus", "local")
                        .put("metadataError", "")
                        .put("entries", new JSONArray())));
        writeText(stateFile, initialState.toString());

        String rightJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01669388")
                .put("work_name", "正确的八位作品")
                .put("maker_name", "正确的社团")
                .put("regist_date", "2026-05-01 00:00:00")
                .put("age_category_string", "adult")).toString();
        String wrongJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ016693")
                .put("work_name", "错误的六位作品")
                .put("maker_name", "错误的社团")).toString();

        List<String> requestedUrls = new ArrayList<>();
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request request = chain.request();
            requestedUrls.add(request.url().toString());
            String workno = request.url().queryParameter("workno");
            if ("RJ01669388".equals(workno)) {
                return jsonResponse(request, rightJson);
            }
            if ("RJ016693".equals(workno)) {
                return jsonResponse(request, wrongJson);
            }
            return jsonResponse(request, "[]");
        }).build();

        DlsiteMetadataClient metadataClient = new DlsiteMetadataClient(cacheFile, client);
        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, metadataClient);

        JSONObject updated = store.updateWork(workId, new JSONObject().put("rjId", "rj01669388"));
        assertEquals("RJ01669388", updated.getString("rjId"));
        assertEquals("RJ01669388", updated.getString("manualRjId"));

        JSONObject persisted = new JSONObject(readText(stateFile)).getJSONArray("works").getJSONObject(0);
        assertEquals("RJ01669388", persisted.getString("rjId"));
        assertEquals("RJ01669388", persisted.getString("manualRjId"));

        JSONObject synced = store.syncWorkMetadata(workId, true);
        assertEquals("synced", synced.getString("metadataStatus"));
        assertEquals("RJ01669388", synced.getString("rjId"));
        assertEquals("正确的八位作品", synced.getString("title"));
        assertEquals("正确的社团", synced.getString("circle"));
        assertEquals(1, requestedUrls.size());
        assertTrue(requestedUrls.get(0).contains("workno=RJ01669388"));

        for (String badInput : Arrays.asList("RJ016693 88", "RJ01669388999")) {
            assertThrows(IllegalArgumentException.class,
                    () -> store.updateWork(workId, new JSONObject().put("rjId", badInput)));
        }
        JSONObject afterRejected = new JSONObject(readText(stateFile)).getJSONArray("works").getJSONObject(0);
        assertEquals("RJ01669388", afterRejected.getString("rjId"));
        assertEquals("RJ01669388", afterRejected.getString("manualRjId"));
    }

    @Test
    public void mergeScannedWorkRecoversTruncatedLegacyCodeWithoutOverridingManualOrValidSixDigit() throws Exception {
        File coverDir = tempFolder.newFolder("merge_covers");
        File dlCover = new File(coverDir, "dl_work1_RJ016693.jpg");
        File customCover = new File(coverDir, "custom_work1_123.jpg");
        writeText(dlCover, "dl");
        writeText(customCover, "custom");

        JSONObject scanned = new JSONObject()
                .put("id", "work1")
                .put("rjId", "RJ01669388")
                .put("title", "干净的新标题")
                .put("circle", "新扫描社团")
                .put("cvs", new JSONArray())
                .put("tags", new JSONArray())
                .put("description", "")
                .put("makerId", "")
                .put("seriesId", "")
                .put("seriesName", "")
                .put("releaseDate", "")
                .put("ageCategory", "")
                .put("coverCacheFile", "")
                .put("metadataStatus", "local")
                .put("metadataError", "");

        JSONObject oldTruncated = new JSONObject()
                .put("id", "work1")
                .put("rjId", "RJ016693")
                .put("manualRjId", "")
                .put("manualTitle", "")
                .put("title", "错配的六位标题")
                .put("circle", "错配社团")
                .put("description", "错配简介")
                .put("cvs", new JSONArray().put("错配声优"))
                .put("tags", new JSONArray().put("错配标签"))
                .put("coverCacheFile", dlCover.getName())
                .put("metadataStatus", "synced")
                .put("metadataError", "旧错误")
                .put("addedAt", "2026-01-01T00:00:00Z")
                .put("lastPlayedAt", "2026-02-01T00:00:00Z")
                .put("favorite", true);

        JSONObject recovered = LocalLibraryStore.mergeScannedWork(scanned, oldTruncated, coverDir);
        assertEquals("RJ01669388", recovered.getString("rjId"));
        assertEquals("干净的新标题", recovered.getString("title"));
        assertEquals("新扫描社团", recovered.getString("circle"));
        assertEquals("local", recovered.getString("metadataStatus"));
        assertEquals("", recovered.getString("metadataError"));
        assertEquals("", recovered.getString("description"));
        assertEquals(0, recovered.getJSONArray("cvs").length());
        assertEquals(0, recovered.getJSONArray("tags").length());
        assertEquals("", recovered.getString("coverCacheFile"));
        assertFalse("恢复时应删除旧的失效 dl_ 封面缓存", dlCover.exists());
        assertEquals("2026-01-01T00:00:00Z", recovered.getString("addedAt"));
        assertEquals("2026-02-01T00:00:00Z", recovered.getString("lastPlayedAt"));
        assertTrue(recovered.getBoolean("favorite"));

        JSONObject oldWithManualTitle = new JSONObject(oldTruncated.toString())
                .put("manualTitle", "用户手动标题")
                .put("coverCacheFile", "");
        JSONObject recoveredManualTitle = LocalLibraryStore.mergeScannedWork(scanned, oldWithManualTitle, coverDir);
        assertEquals("RJ01669388", recoveredManualTitle.getString("rjId"));
        assertEquals("用户手动标题", recoveredManualTitle.getString("title"));
        assertEquals("local", recoveredManualTitle.getString("metadataStatus"));

        JSONObject oldWithCustomCover = new JSONObject(oldTruncated.toString())
                .put("coverCacheFile", customCover.getName());
        JSONObject recoveredCustom = LocalLibraryStore.mergeScannedWork(scanned, oldWithCustomCover, coverDir);
        assertEquals(customCover.getName(), recoveredCustom.getString("coverCacheFile"));
        assertEquals("RJ01669388", recoveredCustom.getString("rjId"));
        assertEquals("local", recoveredCustom.getString("metadataStatus"));

        JSONObject oldWithManualRj = new JSONObject(oldTruncated.toString())
                .put("manualRjId", "RJ016693");
        JSONObject keptManual = LocalLibraryStore.mergeScannedWork(scanned, oldWithManualRj, coverDir);
        assertEquals("RJ016693", keptManual.getString("rjId"));
        assertEquals("synced", keptManual.getString("metadataStatus"));
        assertEquals("错配的六位标题", keptManual.getString("title"));

        JSONObject scannedSixDigit = new JSONObject(scanned.toString())
                .put("rjId", "RJ382764")
                .put("title", "六位作品扫描标题");
        JSONObject oldSixDigit = new JSONObject(oldTruncated.toString())
                .put("rjId", "RJ382764")
                .put("title", "已同步六位标题")
                .put("metadataStatus", "synced");
        JSONObject keptSixDigit = LocalLibraryStore.mergeScannedWork(scannedSixDigit, oldSixDigit, coverDir);
        assertEquals("RJ382764", keptSixDigit.getString("rjId"));
        assertEquals("synced", keptSixDigit.getString("metadataStatus"));
        assertEquals("已同步六位标题", keptSixDigit.getString("title"));
    }

    @Test
    public void parseFolderNameHandlesAgePrefixesFullWidthCvAndPreservesBrackets() {
        LocalLibraryStore.ParsedFolderName r18 = LocalLibraryStore.parseFolderName(
                "(R18)[悪女名鑑(常世常闇所々)][RJ01623073] 作品名 (CV. 声优A / 声优B)");
        assertEquals("RJ01623073", r18.rjId);
        assertEquals("悪女名鑑(常世常闇所々)", r18.circle);
        assertEquals("作品名", r18.title);
        assertEquals(Arrays.asList("声优A", "声优B"), r18.cvs);

        LocalLibraryStore.ParsedFolderName allAge = LocalLibraryStore.parseFolderName(
                "(全年龄)[Re：sound] 作品名（CV：声优甲）");
        assertNull(allAge.rjId);
        assertEquals("Re：sound", allAge.circle);
        assertEquals("作品名", allAge.title);
        assertEquals(Collections.singletonList("声优甲"), allAge.cvs);

        LocalLibraryStore.ParsedFolderName bracketedTitle = LocalLibraryStore.parseFolderName("【雨声】森林的一天");
        assertNull(bracketedTitle.rjId);
        assertEquals("", bracketedTitle.circle);
        assertEquals("【雨声】森林的一天", bracketedTitle.title);

        assertEquals("works/[RJ01669388] 作品名", LocalLibraryStore.findNumberedAncestor("works/[RJ01669388] 作品名/本編"));
        assertNull(LocalLibraryStore.findNumberedAncestor("works/[RJ01669388] 作品名"));
    }

    @Test
    public void searchByTitleUsesDesktopUaDecodesEntitiesAndHandlesBracketsLongTitlesPunctuationAndSites() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "search_cache.json");
        List<String> userAgents = new ArrayList<>();
        List<String> cookies = new ArrayList<>();
        List<String> requestedUrls = new ArrayList<>();

        String longTitle = "【超長タイトルテスト】" + "あいうえおかきくけこ".repeat(11);
        assertTrue(longTitle.length() > 110);

        String maniaxJpHtml = "<li data-list_item_product_id=\"RJ01700001\">"
                + "<dt class=\"work_name\"><a href=\"#\">【耳舐め】Bob&#039;s &amp; Alice&#x27;s 睡眠導入</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">テスト社团</a></dd></li>"
                + "<li data-list_item_product_id=\"RJ01700002\">"
                + "<dt class=\"work_name\"><a href=\"#\">" + longTitle + "</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">長文社</a></dd></li>"
                + "<li data-list_item_product_id=\"RJ01700003\">"
                + "<dt class=\"work_name\"><a href=\"#\">夜雨:秘密の部屋?</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">雨音堂</a></dd></li>"
                + "<li data-list_item_product_id=\"RJ01700004\">"
                + "<dt class=\"work_name\"><a href=\"#\">重複テスト作品</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">社团A</a></dd></li>"
                + "<li data-list_item_product_id=\"RJ01700005\">"
                + "<dt class=\"work_name\"><a href=\"#\">重複テスト作品</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">社团B</a></dd></li>";
        String maniaxAnyLangHtml = "<li data-list_item_product_id=\"RJ01700006\">"
                + "<dt class=\"work_name\"><a href=\"#\">【中文汉化】秘密耳语治愈夜</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">汉化社</a></dd></li>";
        String homeHtml = "<li data-list_item_product_id=\"RJ01700007\">"
                + "<dt class=\"work_name\"><a href=\"#\">全年齢向けやさしい睡眠音声</a></dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">癒し工房</a></dd></li>";

        String jpBody = new JSONObject().put("search_result", maniaxJpHtml)
                .put("page_info", new JSONObject().put("count", 5).put("last_indice", 30)).toString();
        String anyBody = new JSONObject().put("search_result", maniaxAnyLangHtml)
                .put("page_info", new JSONObject().put("count", 1).put("last_indice", 30)).toString();
        String homeBody = new JSONObject().put("search_result", homeHtml)
                .put("page_info", new JSONObject().put("count", 1).put("last_indice", 30)).toString();
        String emptyBody = new JSONObject().put("search_result", "")
                .put("page_info", new JSONObject().put("count", 0).put("last_indice", 30)).toString();

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            requestedUrls.add(url);
            userAgents.add(String.valueOf(req.header("User-Agent")));
            cookies.add(String.valueOf(req.header("Cookie")));
            if (url.contains("/maniax/fsr/ajax/=/language/jp/")) {
                if (url.contains("keyword/")) {
                    if (url.contains("%E6%B1%89%E5%8C%96") || url.contains("%E5%85%A8%E5%B9%B4%E9%BD%A2")) {
                        return jsonResponse(req, emptyBody);
                    }
                    return jsonResponse(req, jpBody);
                }
            }
            if (url.contains("/maniax/fsr/ajax/=/keyword/")) {
                if (url.contains("%E6%B1%89%E5%8C%96")) return jsonResponse(req, anyBody);
                return jsonResponse(req, emptyBody);
            }
            if (url.contains("/home/fsr/ajax/=/keyword/")) {
                if (url.contains("%E5%85%A8%E5%B9%B4%E9%BD%A2")) return jsonResponse(req, homeBody);
                return jsonResponse(req, emptyBody);
            }
            return jsonResponse(req, emptyBody);
        }).build();

        DlsiteMetadataClient metadataClient = new DlsiteMetadataClient(cacheFile, client);

        // 【...】前缀 + HTML 实体 &#039; / &#x27; / &amp;
        assertEquals("RJ01700001", metadataClient.searchUniqueWorkCodeByTitle("【耳舐め】Bob's & Alice's 睡眠導入", "テスト社团", "zh_cn"));
        // 超过 110 字长标题匹配
        assertEquals("RJ01700002", metadataClient.searchUniqueWorkCodeByTitle(longTitle, "長文社", "zh_cn"));
        // 全角/非法文件名符号归一化匹配
        assertEquals("RJ01700003", metadataClient.searchUniqueWorkCodeByTitle("夜雨：秘密の部屋？", "雨音堂", "zh_cn"));
        // 多候选同名不唯一时严格返回 null
        assertNull(metadataClient.searchUniqueWorkCodeByTitle("重複テスト作品", "", "zh_cn"));
        // 回退无 /language/jp/ 匹配中文标题
        assertEquals("RJ01700006", metadataClient.searchUniqueWorkCodeByTitle("【中文汉化】秘密耳语治愈夜", "汉化社", "zh_cn"));
        // 回退 home 全年龄站点
        assertEquals("RJ01700007", metadataClient.searchUniqueWorkCodeByTitle("全年齢向けやさしい睡眠音声", "癒し工房", "zh_cn"));

        assertFalse(userAgents.isEmpty());
        for (String ua : userAgents) {
            assertFalse("搜索请求不应使用 Android UA: " + ua, ua.contains("Android") || ua.contains("Mobile"));
        }
        for (String cookie : cookies) {
            assertFalse("搜索请求不应发送中文 locale Cookie: " + cookie, cookie.contains("locale=zh-cn"));
        }
    }

    @Test
    public void syncWorkMetadataFallsBackToFolderNameAndAncestorsAndPersistsErrors() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "nested_library.json");
        File coverDir = new File(root, "nested_covers");
        File thumbDir = new File(root, "nested_thumbs");
        File cacheFile = new File(root, "nested_dlsite_cache.json");

        JSONObject workWithCodeAncestor = new JSONObject()
                .put("id", "w_code")
                .put("rootId", "r1")
                .put("folderPath", "[社团][RJ01669388] 作品名/本編")
                .put("folderName", "本編")
                .put("title", "本編")
                .put("manualTitle", "")
                .put("rjId", JSONObject.NULL)
                .put("manualRjId", "")
                .put("circle", "")
                .put("cvs", new JSONArray())
                .put("tags", new JSONArray())
                .put("description", "")
                .put("makerId", "")
                .put("seriesId", "")
                .put("seriesName", "")
                .put("releaseDate", "")
                .put("ageCategory", "")
                .put("coverEntryId", "")
                .put("coverCacheFile", "")
                .put("audioCount", 1)
                .put("videoCount", 0)
                .put("formats", new JSONArray().put("MP3"))
                .put("addedAt", "2026-01-01T00:00:00Z")
                .put("modifiedAt", "2026-01-01T00:00:00Z")
                .put("lastPlayedAt", JSONObject.NULL)
                .put("favorite", false)
                .put("metadataStatus", "local")
                .put("metadataError", "")
                .put("entries", new JSONArray());

        JSONObject workWithTitleAncestor = new JSONObject(workWithCodeAncestor.toString())
                .put("id", "w_title")
                .put("folderPath", "(R18)[社团A] 【耳舐め】测试音声作品（CV：甲）/本編")
                .put("folderName", "本編")
                .put("title", "本編");

        JSONObject workMissing = new JSONObject(workWithCodeAncestor.toString())
                .put("id", "w_miss")
                .put("folderPath", "不存在的目录")
                .put("folderName", "不存在的目录")
                .put("title", "不存在的作品名");

        JSONObject initialState = new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray())
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray().put(workWithCodeAncestor).put(workWithTitleAncestor).put(workMissing));
        writeText(stateFile, initialState.toString());

        String p1Json = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01669388")
                .put("work_name", "从父目录编号同步成功")
                .put("maker_name", "社团")).toString();
        String p2Json = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01777777")
                .put("work_name", "【耳舐め】测试音声作品")
                .put("maker_name", "社团A")).toString();
        String searchHit = new JSONObject()
                .put("search_result", "<li data-list_item_product_id=\"RJ01777777\">"
                        + "<dt class=\"work_name\"><a href=\"#\">【耳舐め】测试音声作品</a></dt>"
                        + "<dd class=\"maker_name\"><a href=\"#\">社团A</a></dd></li>")
                .put("page_info", new JSONObject().put("count", 1).put("last_indice", 30)).toString();
        String searchEmpty = new JSONObject()
                .put("search_result", "")
                .put("page_info", new JSONObject().put("count", 0).put("last_indice", 30)).toString();

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            if (url.contains("product.json")) {
                String workno = req.url().queryParameter("workno");
                if ("RJ01669388".equals(workno)) return jsonResponse(req, p1Json);
                if ("RJ01777777".equals(workno)) return jsonResponse(req, p2Json);
                return jsonResponse(req, "[]");
            }
            if (url.contains("/fsr/ajax/")) {
                if (url.contains("%E6%B5%8B%E8%AF%95%E9%9F%B3%E5%A3%B0")) return jsonResponse(req, searchHit);
                return jsonResponse(req, searchEmpty);
            }
            return jsonResponse(req, "[]");
        }).build();

        LocalLibraryStore store = new LocalLibraryStore(
                stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, client));

        JSONObject resCode = store.syncWorkMetadata("w_code", true);
        assertEquals("synced", resCode.getString("metadataStatus"));
        assertEquals("RJ01669388", resCode.getString("rjId"));
        assertEquals("从父目录编号同步成功", resCode.getString("title"));

        JSONObject resTitle = store.syncWorkMetadata("w_title", true);
        assertEquals("synced", resTitle.getString("metadataStatus"));
        assertEquals("RJ01777777", resTitle.getString("rjId"));
        assertEquals("【耳舐め】测试音声作品", resTitle.getString("title"));
        assertEquals("社团A", resTitle.getString("circle"));

        JSONObject resMiss = store.syncWorkMetadata("w_miss", true);
        assertEquals("missing", resMiss.getString("metadataStatus"));
        assertFalse(resMiss.getString("metadataError").isEmpty());
    }

    @Test
    public void fetchProductJsonSupportsProductIdObjectMapAndRejectsHtmlChallenge() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "compat_cache.json");
        String productIdArray = new JSONArray().put(new JSONObject()
                .put("product_id", "RJ01669388")
                .put("work_name", "仅含 product_id 作品")
                .put("maker_name", "社团X")).toString();
        String keyedObject = new JSONObject().put("RJ01669389", new JSONObject()
                .put("work_name", "对象映射作品")
                .put("maker_name", "社团Y")).toString();
        String cfHtml = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cloudflare cf-challenge</body></html>";

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String workno = req.url().queryParameter("workno");
            if ("RJ01669388".equals(workno)) return jsonResponse(req, productIdArray);
            if ("RJ01669389".equals(workno)) return jsonResponse(req, keyedObject);
            if ("RJ01669390".equals(workno)) {
                return new Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                        .code(200).message("OK")
                        .header("Content-Type", "text/html; charset=utf-8")
                        .body(ResponseBody.create(cfHtml, null))
                        .build();
            }
            return jsonResponse(req, "[]");
        }).build();

        DlsiteMetadataClient dlsite = new DlsiteMetadataClient(cacheFile, client);
        JSONObject p1 = dlsite.lookupById("RJ01669388", "zh_cn", false);
        assertEquals("RJ01669388", p1.getString("rjId"));
        assertEquals("仅含 product_id 作品", p1.getString("title"));

        JSONObject p2 = dlsite.lookupById("RJ01669389", "zh_cn", false);
        assertEquals("RJ01669389", p2.getString("rjId"));
        assertEquals("对象映射作品", p2.getString("title"));

        Exception cfErr = assertThrows(Exception.class, () -> dlsite.lookupById("RJ01669390", "zh_cn", false));
        assertTrue("应给出可读的验证拦截页提示: " + cfErr.getMessage(), cfErr.getMessage().contains("验证拦截页"));
    }

    @Test
    public void lookupByIdPreservesRealFailureFailsFastAndUsesCleanInfoAjax() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "diag_cache.json");
        List<String> urls403 = new ArrayList<>();
        OkHttpClient client403 = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            urls403.add(req.url().toString());
            if (req.url().toString().contains("/maniax/api/=/product.json")) {
                return new Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                        .code(403).message("Forbidden").body(ResponseBody.create("", null)).build();
            }
            return new Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                    .code(404).message("Not Found").body(ResponseBody.create("", null)).build();
        }).build();
        DlsiteMetadataClient d403 = new DlsiteMetadataClient(cacheFile, client403);
        Exception err403 = assertThrows(Exception.class, () -> d403.lookupById("RJ01111111", "zh_cn", false));
        assertTrue("不得被后续 404 覆盖 403 错误: " + err403.getMessage(), err403.getMessage().contains("403"));

        List<String> urls429 = new ArrayList<>();
        OkHttpClient client429 = new OkHttpClient.Builder().addInterceptor(chain -> {
            urls429.add(chain.request().url().toString());
            return new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                    .code(429).message("Too Many Requests").body(ResponseBody.create("", null)).build();
        }).build();
        DlsiteMetadataClient d429 = new DlsiteMetadataClient(cacheFile, client429);
        Exception err429 = assertThrows(Exception.class, () -> d429.lookupById("RJ01222222", "zh_cn", false));
        assertTrue(err429.getMessage().contains("429"));
        assertEquals("遇到 HTTP 429 应立即中止而非继续重试 6 次", 1, urls429.size());

        List<String> urlsDns = new ArrayList<>();
        OkHttpClient clientDns = new OkHttpClient.Builder().addInterceptor(chain -> {
            urlsDns.add(chain.request().url().toString());
            throw new java.net.UnknownHostException("www.dlsite.com");
        }).build();
        DlsiteMetadataClient dDns = new DlsiteMetadataClient(cacheFile, clientDns);
        Exception errDns = assertThrows(Exception.class, () -> dDns.lookupById("RJ01333333", "zh_cn", false));
        assertTrue(errDns.getMessage().contains("域名解析失败"));
        assertEquals("DNS 失败应立即中止", 1, urlsDns.size());

        List<String> infoCookies = new ArrayList<>();
        List<String> infoUrls = new ArrayList<>();
        List<String> infoReferers = new ArrayList<>();
        String infoJson = new JSONObject().put("RJ01444444", new JSONObject()
                .put("work_name", "info ajax 回退作品")
                .put("maker_name", "社团Z")).toString();
        OkHttpClient clientInfo = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            if (url.contains("/product/info/ajax")) {
                infoUrls.add(url);
                infoCookies.add(String.valueOf(req.header("Cookie")));
                infoReferers.add(String.valueOf(req.header("Referer")));
                return jsonResponse(req, infoJson);
            }
            return jsonResponse(req, "[]");
        }).build();
        DlsiteMetadataClient dInfo = new DlsiteMetadataClient(cacheFile, clientInfo);
        JSONObject info = dInfo.lookupById("RJ01444444", "zh_cn", false);
        assertEquals("info ajax 回退作品", info.getString("title"));
        assertFalse(infoUrls.isEmpty());
        assertFalse("info/ajax 不应附带 cdn_cache_min=1", infoUrls.get(0).contains("cdn_cache_min"));
        assertFalse("info/ajax 不应附带 locale=zh-cn Cookie", infoCookies.get(0).contains("locale=zh-cn"));
        assertTrue("应携带 DLsite Referer", infoReferers.get(0).startsWith("https://www.dlsite.com/"));
    }

    @Test
    public void batchSyncMetadataReturnsReadableFailuresForFourBareRjFolders() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "batch_rj_library.json");
        File coverDir = new File(root, "batch_rj_covers");
        File thumbDir = new File(root, "batch_rj_thumbs");
        File cacheFile = new File(root, "batch_rj_cache.json");

        String[] codes = { "RJ01111111", "RJ01222222", "RJ01333333", "RJ01444444" };
        JSONArray works = new JSONArray();
        for (int i = 0; i < codes.length; i++) {
            String code = codes[i];
            LocalLibraryStore.ParsedFolderName parsed = LocalLibraryStore.parseFolderName(code);
            assertEquals(code, parsed.rjId);
            assertEquals(code, parsed.title);
            works.put(new JSONObject()
                    .put("id", "w_" + i)
                    .put("rootId", "r1")
                    .put("folderPath", code)
                    .put("folderName", code)
                    .put("title", parsed.title)
                    .put("manualTitle", "")
                    .put("rjId", parsed.rjId)
                    .put("manualRjId", "")
                    .put("circle", "")
                    .put("cvs", new JSONArray())
                    .put("tags", new JSONArray())
                    .put("description", "")
                    .put("makerId", "")
                    .put("seriesId", "")
                    .put("seriesName", "")
                    .put("releaseDate", "")
                    .put("ageCategory", "")
                    .put("coverEntryId", "")
                    .put("coverCacheFile", "")
                    .put("audioCount", 1)
                    .put("videoCount", 0)
                    .put("formats", new JSONArray().put("MP3"))
                    .put("addedAt", "2026-01-01T00:00:00Z")
                    .put("modifiedAt", "2026-01-01T00:00:00Z")
                    .put("lastPlayedAt", JSONObject.NULL)
                    .put("favorite", false)
                    .put("metadataStatus", "local")
                    .put("metadataError", "")
                    .put("entries", new JSONArray()));
        }
        writeText(stateFile, new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray())
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", works).toString());

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain ->
                new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                        .code(403).message("Forbidden").body(ResponseBody.create("", null)).build()).build();

        LocalLibraryStore store = new LocalLibraryStore(
                stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, client));
        JSONObject res = store.batchSyncMetadata(Collections.emptyList(), false, null);

        assertEquals(4, res.getInt("total"));
        assertEquals(0, res.getInt("synced"));
        assertEquals(4, res.getInt("failed"));
        JSONArray failures = res.getJSONArray("failures");
        assertEquals(4, failures.length());
        for (int i = 0; i < 4; i++) {
            JSONObject f = failures.getJSONObject(i);
            assertEquals(codes[i], f.getString("title"));
            assertTrue("失败原因应明确指出 HTTP 403: " + f.getString("error"), f.getString("error").contains("403"));
        }
    }

    @Test
    public void malformedFsrHtmlWithoutClosingAnchorDoesNotBleedAcrossTags() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "malformed_cache.json");
        String malformedHtml = "<li data-list_item_product_id=\"RJ01900001\">"
                + "<dt class=\"work_name\"><span>破损标题无链接</dt>"
                + "<dd class=\"maker_name\"><a href=\"#\">真实社团</a></dd></li>";
        String body = new JSONObject().put("search_result", malformedHtml)
                .put("page_info", new JSONObject().put("count", 1).put("last_indice", 30)).toString();
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> jsonResponse(chain.request(), body)).build();
        DlsiteMetadataClient dlsite = new DlsiteMetadataClient(cacheFile, client);
        assertNull(dlsite.searchUniqueWorkCodeByTitle("真实社团", "", "zh_cn"));
    }

    @Test
    public void rejectsCodeLessProductJsonHandlesBomAndReportsEmptySearchBody() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "codeless_cache.json");
        String codelessObj = new JSONObject().put("work_name", "无编号脏对象").put("maker_name", "未知社团").toString();
        String codelessArr = new JSONArray().put(new JSONObject().put("work_name", "数组无编号")).toString();
        String bomJson = "\uFEFF" + new JSONArray().put(new JSONObject()
                .put("workno", "RJ01669391")
                .put("work_name", "BOM 合法作品")
                .put("maker_name", "BOM 社团")).toString();

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            String workno = req.url().queryParameter("workno");
            if ("RJ01669391".equals(workno)) return jsonResponse(req, bomJson);
            if ("RJ01669392".equals(workno)) return jsonResponse(req, codelessObj);
            if ("RJ01669393".equals(workno)) return jsonResponse(req, codelessArr);
            if (url.contains("/fsr/ajax/")) return jsonResponse(req, "");
            return jsonResponse(req, "[]");
        }).build();

        DlsiteMetadataClient dlsite = new DlsiteMetadataClient(cacheFile, client);
        JSONObject bom = dlsite.lookupById("RJ01669391", "zh_cn", false);
        assertEquals("BOM 合法作品", bom.getString("title"));

        assertThrows(Exception.class, () -> dlsite.lookupById("RJ01669392", "zh_cn", false));
        assertThrows(Exception.class, () -> dlsite.lookupById("RJ01669393", "zh_cn", false));

        Exception emptySearchErr = assertThrows(Exception.class,
                () -> dlsite.searchUniqueWorkCodeByTitle("不存在但返回空体", "", "zh_cn"));
        assertTrue("空搜索响应应报错而非吞掉异常: " + emptySearchErr.getMessage(),
                emptySearchErr.getMessage().contains("空响应"));
    }

    @Test
    public void sevenDigitCodesPadLeadingZeroAcrossExtractManualFolderAndLookup() throws Exception {
        assertEquals("RJ01050727", DlsiteMetadataClient.extractWorkCode("RJ1050727"));
        assertEquals("RJ01084753", DlsiteMetadataClient.extractWorkCode("RJ1084753"));
        assertEquals("RJ01174121", DlsiteMetadataClient.extractWorkCode("RJ1174121"));
        assertEquals("RJ01339555", DlsiteMetadataClient.extractWorkCode("RJ1339555"));
        assertEquals("BJ01050727", DlsiteMetadataClient.extractWorkCode("bj1050727"));
        assertEquals("VJ01050727", DlsiteMetadataClient.extractWorkCode("vj1050727"));

        assertEquals("RJ01050727", DlsiteMetadataClient.parseManualWorkCode("RJ1050727"));
        assertEquals("BJ01050727", DlsiteMetadataClient.parseManualWorkCode("[bj1050727]"));
        assertEquals("VJ01050727", DlsiteMetadataClient.parseManualWorkCode("（VJ1050727）"));

        LocalLibraryStore.ParsedFolderName bare = LocalLibraryStore.parseFolderName("RJ1050727");
        assertEquals("RJ01050727", bare.rjId);
        assertEquals("RJ01050727", bare.title);

        LocalLibraryStore.ParsedFolderName wrapped = LocalLibraryStore.parseFolderName("[RJ1050727] 治愈音声");
        assertEquals("RJ01050727", wrapped.rjId);
        assertEquals("治愈音声", wrapped.title);
        assertFalse(wrapped.title.contains("RJ1050727"));

        File cacheFile = new File(tempFolder.getRoot(), "pad7_cache.json");
        List<String> requested = new ArrayList<>();
        String okJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01050727")
                .put("work_name", "补零成功作品")
                .put("maker_name", "补零社团")).toString();
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            requested.add(req.url().toString());
            if ("RJ01050727".equals(req.url().queryParameter("workno"))) return jsonResponse(req, okJson);
            return jsonResponse(req, "[]");
        }).build();
        DlsiteMetadataClient dlsite = new DlsiteMetadataClient(cacheFile, client);
        JSONObject info = dlsite.lookupById("RJ1050727", "zh_cn", false);
        assertEquals("RJ01050727", info.getString("rjId"));
        assertEquals("补零成功作品", info.getString("title"));
        assertTrue(requested.get(0).contains("workno=RJ01050727"));
    }

    @Test
    public void handlesNullJsonFieldsInfoAjaxBomAnd400MessageWithoutPermanentCache() throws Exception {
        File cacheFile = new File(tempFolder.getRoot(), "info_bom_cache.json");
        String introNullJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01888881")
                .put("work_name", "空字段测试")
                .put("maker_name", JSONObject.NULL)
                .put("intro_s", JSONObject.NULL)
                .put("intro", "完整简介回退")).toString();
        String bomInfoAjax = "\uFEFF" + new JSONObject().put("RJ01888882", new JSONObject()
                .put("work_name", "InfoAjax BOM 作品")
                .put("maker_name", "BOM 社团")).toString();

        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String url = req.url().toString();
            String workno = req.url().queryParameter("workno");
            if ("RJ01888881".equals(workno)) return jsonResponse(req, introNullJson);
            if (url.contains("/product/info/ajax")) {
                if (url.contains("RJ01888882")) return jsonResponse(req, bomInfoAjax);
                if (url.contains("RJ012345678")) {
                    return new Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                            .code(400).message("Bad Request").body(ResponseBody.create("[]", null)).build();
                }
            }
            return jsonResponse(req, "[]");
        }).build();

        DlsiteMetadataClient dlsite = new DlsiteMetadataClient(cacheFile, client);
        JSONObject nullSafe = dlsite.lookupById("RJ01888881", "zh_cn", false);
        assertEquals("", nullSafe.getString("circle"));
        assertEquals("完整简介回退", nullSafe.getString("description"));

        JSONObject infoFallback = dlsite.lookupById("RJ01888882", "zh_cn", false);
        assertEquals("InfoAjax BOM 作品", infoFallback.getString("title"));
        JSONObject cacheObj = cacheFile.exists() ? new JSONObject(readText(cacheFile)) : new JSONObject();
        assertTrue(cacheObj.has("RJ01888881:zh_cn"));
        assertFalse("info/ajax 回退结果不应永久写入缓存", cacheObj.has("RJ01888882:zh_cn"));

        Exception err400 = assertThrows(Exception.class, () -> dlsite.lookupById("RJ012345678", "zh_cn", false));
        assertTrue("位数异常 400 应给出明确说明: " + err400.getMessage(),
                err400.getMessage().contains("位数异常或不存在"));
    }

    @Test
    public void syncPreservesExistingFieldsOnPartialFallbackAndUpdateWorkResetsErrorOnRjChange() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "partial_library.json");
        File coverDir = new File(root, "partial_covers");
        File thumbDir = new File(root, "partial_thumbs");
        File cacheFile = new File(root, "partial_cache.json");
        String wid = "fedcba9876543210";

        JSONObject initial = new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray())
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray()
                        .put(new JSONObject()
                                .put("id", wid)
                                .put("rootId", "r1")
                                .put("title", "原有标题")
                                .put("manualTitle", "")
                                .put("rjId", "RJ01999999")
                                .put("manualRjId", "")
                                .put("circle", "原有社团")
                                .put("cvs", new JSONArray())
                                .put("tags", new JSONArray())
                                .put("description", "原有简介")
                                .put("makerId", "RG123")
                                .put("seriesId", "SRI999")
                                .put("seriesName", "保留系列")
                                .put("releaseDate", "2026-01-15")
                                .put("ageCategory", "adult")
                                .put("coverEntryId", "")
                                .put("coverCacheFile", "")
                                .put("audioCount", 1)
                                .put("videoCount", 0)
                                .put("formats", new JSONArray().put("MP3"))
                                .put("addedAt", "2026-01-01T00:00:00Z")
                                .put("modifiedAt", "2026-01-01T00:00:00Z")
                                .put("lastPlayedAt", JSONObject.NULL)
                                .put("favorite", false)
                                .put("metadataStatus", "failed")
                                .put("metadataError", "旧错误提示")
                                .put("entries", new JSONArray()))
                        .put(new JSONObject()
                                .put("id", "w_failed_reset")
                                .put("rootId", "r1")
                                .put("title", "失败作品")
                                .put("manualTitle", "")
                                .put("rjId", "RJ01999997")
                                .put("manualRjId", "RJ01999997")
                                .put("circle", "")
                                .put("cvs", new JSONArray())
                                .put("tags", new JSONArray())
                                .put("description", "")
                                .put("makerId", "")
                                .put("seriesId", "")
                                .put("seriesName", "")
                                .put("releaseDate", "")
                                .put("ageCategory", "")
                                .put("coverEntryId", "")
                                .put("coverCacheFile", "")
                                .put("audioCount", 1)
                                .put("videoCount", 0)
                                .put("formats", new JSONArray().put("MP3"))
                                .put("addedAt", "2026-01-01T00:00:00Z")
                                .put("modifiedAt", "2026-01-01T00:00:00Z")
                                .put("lastPlayedAt", JSONObject.NULL)
                                .put("favorite", false)
                                .put("metadataStatus", "failed")
                                .put("metadataError", "DLsite 返回状态码 400")
                                .put("entries", new JSONArray())));
        writeText(stateFile, initial.toString());

        String infoPartial = new JSONObject().put("RJ01999999", new JSONObject()
                .put("work_name", "部分更新标题")
                .put("maker_name", "新社团")).toString();
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            if (req.url().toString().contains("/product/info/ajax")) return jsonResponse(req, infoPartial);
            return jsonResponse(req, "[]");
        }).build();

        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, client));
        JSONObject synced = store.syncWorkMetadata(wid, true);
        assertEquals("部分更新标题", synced.getString("title"));
        assertEquals("保留系列", synced.getString("seriesName"));
        assertEquals("SRI999", synced.getString("seriesId"));
        assertEquals("2026-01-15", synced.getString("releaseDate"));
        assertEquals("adult", synced.getString("ageCategory"));

        JSONObject resetCheck = store.updateWork("w_failed_reset", new JSONObject().put("rjId", "RJ01999998"));
        assertEquals("RJ01999998", resetCheck.getString("manualRjId"));
        assertEquals("local", resetCheck.getString("metadataStatus"));
        assertEquals("", resetCheck.getString("metadataError"));
    }

    @Test
    public void naturalCompareIsTransitiveAcrossFullWidthDigits() {
        List<String> items = Arrays.asList("１a", "100", "A", "2", "10", "１b", "B");
        List<String> sorted = new ArrayList<>(items);
        sorted.sort(LocalLibraryStore::naturalCompare);
        for (int i = 0; i < sorted.size(); i++) {
            for (int j = 0; j < sorted.size(); j++) {
                int ij = Integer.signum(LocalLibraryStore.naturalCompare(sorted.get(i), sorted.get(j)));
                int ji = Integer.signum(LocalLibraryStore.naturalCompare(sorted.get(j), sorted.get(i)));
                assertEquals("反对称性违反: " + sorted.get(i) + " vs " + sorted.get(j), -ij, ji);
                for (int k = 0; k < sorted.size(); k++) {
                    int jk = Integer.signum(LocalLibraryStore.naturalCompare(sorted.get(j), sorted.get(k)));
                    int ik = Integer.signum(LocalLibraryStore.naturalCompare(sorted.get(i), sorted.get(k)));
                    if (ij <= 0 && jk <= 0) {
                        assertTrue("传递性违反: " + sorted.get(i) + ", " + sorted.get(j) + ", " + sorted.get(k), ik <= 0);
                    }
                }
            }
        }
    }

    @Test
    public void batchSyncAbortsEarlyOnFatalHostFailureAndSupportsEntitiesAndChildBackfill() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "fatal_batch_lib.json");
        File coverDir = new File(root, "fatal_batch_covers");
        File thumbDir = new File(root, "fatal_batch_thumbs");
        File cacheFile = new File(root, "fatal_batch_cache.json");

        JSONArray works = new JSONArray();
        for (int i = 0; i < 4; i++) {
            works.put(new JSONObject()
                    .put("id", "fw_" + i)
                    .put("rootId", "r1")
                    .put("title", "作品" + i)
                    .put("manualTitle", "")
                    .put("rjId", "RJ0155555" + i)
                    .put("manualRjId", "")
                    .put("circle", "")
                    .put("cvs", new JSONArray())
                    .put("tags", new JSONArray())
                    .put("description", "")
                    .put("makerId", "")
                    .put("seriesId", "")
                    .put("seriesName", "")
                    .put("releaseDate", "")
                    .put("ageCategory", "")
                    .put("coverEntryId", "")
                    .put("coverCacheFile", "")
                    .put("audioCount", 1)
                    .put("videoCount", 0)
                    .put("formats", new JSONArray().put("MP3"))
                    .put("addedAt", "2026-01-01T00:00:00Z")
                    .put("modifiedAt", "2026-01-01T00:00:00Z")
                    .put("lastPlayedAt", JSONObject.NULL)
                    .put("favorite", false)
                    .put("metadataStatus", "local")
                    .put("metadataError", "")
                    .put("entries", new JSONArray()));
        }
        writeText(stateFile, new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray().put(new JSONObject().put("id", "r1").put("treeUri", "content://test/r1").put("name", "r1")))
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", works).toString());

        java.util.concurrent.atomic.AtomicInteger hits = new java.util.concurrent.atomic.AtomicInteger();
        OkHttpClient client429 = new OkHttpClient.Builder().addInterceptor(chain -> {
            hits.incrementAndGet();
            return new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                    .code(429).message("Too Many Requests").body(ResponseBody.create("", null)).build();
        }).build();

        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, client429));
        JSONObject res = store.batchSyncMetadata(Collections.emptyList(), false, null);
        assertEquals("遇到 HTTP 429 应提前中止剩余作品请求", 1, hits.get());
        assertEquals(4, res.getInt("failed"));
        assertEquals(4, res.getJSONArray("failures").length());
        for (int i = 0; i < 4; i++) {
            assertTrue(res.getJSONArray("failures").getJSONObject(i).getString("error").contains("429"));
        }

        assertEquals("A\u00d7B \u2014 \u201cC\u201d \u00a5100\n第二行\u2665",
                DlsiteMetadataClient.stripHtmlEntities("A&times;B &mdash; &ldquo;C&rdquo; &yen;100<br>第二行&#X2665;", true));

        // Verify is_child original_workno backfill when is_translation is absent.
        File childCache = new File(root, "child_cache.json");
        String childJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01600002")
                .put("work_name", "子版本作品")
                .put("maker_name", "社团")
                .put("translation_info", new JSONObject()
                        .put("is_child", true)
                        .put("original_workno", "RJ01600001"))).toString();
        String origJson = new JSONArray().put(new JSONObject()
                .put("workno", "RJ01600001")
                .put("work_name", "原版")
                .put("maker_name", "社团")
                .put("series_name", "原版系列")).toString();
        OkHttpClient childClient = new OkHttpClient.Builder().addInterceptor(chain -> {
            String w = chain.request().url().queryParameter("workno");
            if ("RJ01600002".equals(w)) return jsonResponse(chain.request(), childJson);
            if ("RJ01600001".equals(w)) return jsonResponse(chain.request(), origJson);
            return jsonResponse(chain.request(), "[]");
        }).build();
        JSONObject childInfo = new DlsiteMetadataClient(childCache, childClient).lookupById("RJ01600002", "zh_cn", false);
        assertEquals("原版系列", childInfo.getString("seriesName"));
    }

    @Test
    public void addWorksToPlaylistIsAtomicAndRemoveRootPrunesOrphanCoversAndPlaylists() throws Exception {
        File root = tempFolder.getRoot();
        File stateFile = new File(root, "atomic_lib.json");
        File coverDir = tempFolder.newFolder("atomic_covers");
        File thumbDir = tempFolder.newFolder("atomic_thumbs");
        File cacheFile = new File(root, "atomic_cache.json");

        File orphanCover = new File(coverDir, "dl_w1_RJ01666661.jpg");
        writeText(orphanCover, "img");

        JSONObject initial = new JSONObject()
                .put("revision", 5L)
                .put("roots", new JSONArray()
                        .put(new JSONObject().put("id", "r_rm").put("treeUri", "content://test/rm").put("name", "rm"))
                        .put(new JSONObject().put("id", "r_keep").put("treeUri", "content://test/keep").put("name", "keep")))
                .put("playlists", new JSONArray()
                        .put(new JSONObject().put("id", "pl_1").put("name", "收藏夹").put("workIds", new JSONArray().put("w_rm"))))
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray()
                        .put(new JSONObject().put("id", "w_rm").put("rootId", "r_rm").put("title", "待移出").put("coverCacheFile", orphanCover.getName()))
                        .put(new JSONObject().put("id", "w_keep1").put("rootId", "r_keep").put("title", "保留1"))
                        .put(new JSONObject().put("id", "w_keep2").put("rootId", "r_keep").put("title", "保留2")));
        writeText(stateFile, initial.toString());

        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, new OkHttpClient()));
        JSONObject afterAdd = store.addWorksToPlaylist("pl_1", Arrays.asList("w_keep1", "w_keep2", "w_keep1"));
        assertEquals("批量加入播放列表只应递增一次 revision", 6L, afterAdd.getLong("revision"));
        JSONArray plIds = afterAdd.getJSONArray("playlists").getJSONObject(0).getJSONArray("workIds");
        assertEquals(3, plIds.length());

        JSONObject afterRm = store.removeRoot("r_rm");
        assertEquals(2, afterRm.getJSONArray("works").length());
        JSONArray keptIds = afterRm.getJSONArray("playlists").getJSONObject(0).getJSONArray("workIds");
        assertEquals(2, keptIds.length());
        assertEquals("w_keep1", keptIds.getString(0));
        assertEquals("w_keep2", keptIds.getString(1));
        assertFalse("移出根目录应清理不再引用的封面文件", orphanCover.exists());

        JSONObject oldNoCode = new JSONObject().put("id", "w_nc").put("rjId", JSONObject.NULL)
                .put("manualRjId", "").put("metadataStatus", "missing").put("metadataError", "未匹配");
        JSONObject scannedWithCode = new JSONObject().put("id", "w_nc").put("rjId", "RJ01777778")
                .put("title", "新编号作品").put("metadataStatus", "local").put("metadataError", "");
        JSONObject merged = LocalLibraryStore.mergeScannedWork(scannedWithCode, oldNoCode, coverDir);
        assertEquals("local", merged.getString("metadataStatus"));
        assertEquals("", merged.getString("metadataError"));
    }

    @Test
    public void testLocalRelocationFingerprintCacheHealsPlaylistsAndClearCache() throws Exception {
        File tmp = Files.createTempDirectory("onkyou-reloc-test-").toFile();
        File stateFile = new File(tmp, "state.json");
        File fpCacheFile = new File(tmp, "onkyou_fingerprint_cache.json");
        File coverDir = new File(tmp, "covers");
        File thumbDir = new File(tmp, "thumbs");
        File cacheFile = new File(tmp, "dlsite-cache.json");
        assertTrue(coverDir.mkdirs());
        File savedCover = new File(coverDir, "custom_w_old_1.jpg");
        writeText(savedCover, "jpeg-data");
        File vanishedOrphanCover = new File(coverDir, "custom_vanished_2.jpg");
        writeText(vanishedOrphanCover, "orphan-jpeg");

        JSONArray entriesA = new JSONArray()
                .put(new JSONObject().put("id", "e1").put("path", "WAV/01.wav").put("name", "01.wav")
                        .put("parent", "WAV").put("type", "audio").put("size", 2048).put("extension", ".wav"));
        JSONArray entriesB = new JSONArray()
                .put(new JSONObject().put("id", "e2").put("path", "01.mp3").put("name", "01.mp3")
                        .put("parent", "").put("type", "audio").put("size", 4096).put("extension", ".mp3"));

        JSONObject initial = new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray()
                        .put(new JSONObject().put("id", "r1").put("treeUri", "content://test/r1").put("name", "目录A"))
                        .put(new JSONObject().put("id", "r2").put("treeUri", "content://test/r2").put("name", "目录B")))
                .put("playlists", new JSONArray()
                        .put(new JSONObject().put("id", "pl_1").put("name", "自建列表")
                                .put("workIds", new JSONArray().put("w_old_1").put("w_old_2"))))
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray()
                        .put(new JSONObject().put("id", "w_old_1").put("rootId", "r1").put("folderPath", "原目录名")
                                .put("title", "已匹配标题").put("circle", "测试社团").put("favorite", true)
                                .put("metadataStatus", "synced").put("coverCacheFile", savedCover.getName())
                                .put("entries", entriesA))
                        .put(new JSONObject().put("id", "w_old_2").put("rootId", "r1").put("folderPath", "将移出作品")
                                .put("title", "两步迁移作品").put("favorite", true).put("metadataStatus", "synced")
                                .put("coverCacheFile", vanishedOrphanCover.getName())
                                .put("entries", entriesB)));
        writeText(stateFile, initial.toString());

        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, new OkHttpClient()));

        // 第 1 次重扫：w_old_1 移动到目录 B 并改名；w_old_2 暂时移出（进入 vanished 缓存）
        JSONObject moved1 = new JSONObject()
                .put("id", "w_new_1").put("rootId", "r2").put("folderPath", "搬家后的目录名").put("folderName", "搬家后的目录名")
                .put("title", "搬家后的目录名").put("rjId", JSONObject.NULL).put("manualTitle", "").put("manualRjId", "")
                .put("circle", "").put("cvs", new JSONArray()).put("tags", new JSONArray()).put("description", "")
                .put("coverEntryId", "").put("coverCacheFile", "").put("audioCount", 1).put("videoCount", 0)
                .put("formats", new JSONArray().put("WAV")).put("addedAt", "2026-12-28T00:00:00Z")
                .put("modifiedAt", "2026-12-28T00:00:00Z").put("lastPlayedAt", JSONObject.NULL)
                .put("favorite", false).put("metadataStatus", "local").put("metadataError", "")
                .put("entries", entriesA);

        Map<String, List<JSONObject>> scan1 = new HashMap<>();
        scan1.put("r1", Collections.emptyList());
        scan1.put("r2", Collections.singletonList(moved1));
        JSONObject res1 = store.applyScannedResultsLocked(scan1, new HashMap<>(), "2026-12-28T01:00:00Z");

        assertTrue("应生成独立指纹缓存文件", fpCacheFile.exists());
        assertEquals(1, res1.getJSONArray("works").length());
        JSONObject w1 = res1.getJSONArray("works").getJSONObject(0);
        assertEquals("w_new_1", w1.getString("id"));
        assertEquals("已匹配标题", w1.getString("title"));
        assertEquals("测试社团", w1.getString("circle"));
        assertTrue(w1.getBoolean("favorite"));
        assertEquals("synced", w1.getString("metadataStatus"));
        assertTrue("迁移后的自定义封面必须保留", savedCover.exists());
        assertTrue("暂时失踪作品的封面在指纹缓存清理前应保留", vanishedOrphanCover.exists());

        JSONArray plAfter1 = res1.getJSONArray("playlists").getJSONObject(0).getJSONArray("workIds");
        assertEquals(2, plAfter1.length());
        assertEquals("w_new_1", plAfter1.getString(0));
        assertEquals("w_old_2", plAfter1.getString(1));

        // 第 2 次重扫：w_old_2 重新出现在目录 B，自动从 vanished 缓存认领并修复播放列表
        JSONObject moved2 = new JSONObject()
                .put("id", "w_new_2").put("rootId", "r2").put("folderPath", "移回来的作品").put("folderName", "移回来的作品")
                .put("title", "移回来的作品").put("rjId", JSONObject.NULL).put("manualTitle", "").put("manualRjId", "")
                .put("circle", "").put("cvs", new JSONArray()).put("tags", new JSONArray()).put("description", "")
                .put("coverEntryId", "").put("coverCacheFile", "").put("audioCount", 1).put("videoCount", 0)
                .put("formats", new JSONArray().put("MP3")).put("addedAt", "2026-12-28T02:00:00Z")
                .put("modifiedAt", "2026-12-28T02:00:00Z").put("lastPlayedAt", JSONObject.NULL)
                .put("favorite", false).put("metadataStatus", "local").put("metadataError", "")
                .put("entries", entriesB);
        Map<String, List<JSONObject>> scan2 = new HashMap<>();
        scan2.put("r1", Collections.emptyList());
        scan2.put("r2", Arrays.asList(moved1, moved2));
        JSONObject res2 = store.applyScannedResultsLocked(scan2, new HashMap<>(), "2026-12-28T02:00:00Z");

        JSONArray plAfter2 = res2.getJSONArray("playlists").getJSONObject(0).getJSONArray("workIds");
        assertEquals(2, plAfter2.length());
        assertEquals("w_new_1", plAfter2.getString(0));
        assertEquals("w_new_2", plAfter2.getString(1));

        // 模拟额外残留一个不再引用的孤儿封面，调用清理指纹缓存应删除缓存文件与孤儿封面，但保留活跃封面与播放列表
        File strayCover = new File(coverDir, "dl_stray_999.jpg");
        writeText(strayCover, "stray");
        store.clearFingerprintCache();
        assertFalse("清理后应删除指纹缓存文件", fpCacheFile.exists());
        assertFalse("清理后应清理无引用的孤儿封面", strayCover.exists());
        assertTrue("清理指纹缓存不应影响活跃作品封面", savedCover.exists());
        assertEquals(2, store.getLibrary().getJSONArray("works").length());
        assertEquals(2, store.getLibrary().getJSONArray("playlists").getJSONObject(0).getJSONArray("workIds").length());
    }

    @Test
    public void testScopedBatchSyncSkipsSyncedWhenForceFalseAndRefreshesWhenForceTrue() throws Exception {
        File tmp = Files.createTempDirectory("onkyou-scoped-sync-").toFile();
        File stateFile = new File(tmp, "state.json");
        File coverDir = new File(tmp, "covers");
        File thumbDir = new File(tmp, "thumbs");
        File cacheFile = new File(tmp, "cache.json");

        JSONObject initial = new JSONObject()
                .put("revision", 1L)
                .put("roots", new JSONArray()
                        .put(new JSONObject().put("id", "r1").put("treeUri", "content://test/r1").put("name", "目录1"))
                        .put(new JSONObject().put("id", "r2").put("treeUri", "content://test/r2").put("name", "目录2")))
                .put("playlists", new JSONArray())
                .put("settings", new JSONObject().put("scraperLocale", "zh_cn").put("scraperSleepIntervalMs", 0))
                .put("works", new JSONArray()
                        .put(new JSONObject().put("id", "w1").put("rootId", "r1").put("title", "已同步1").put("rjId", "RJ111111").put("metadataStatus", "synced"))
                        .put(new JSONObject().put("id", "w2").put("rootId", "r1").put("title", "待同步2").put("rjId", "RJ222222").put("metadataStatus", "local"))
                        .put(new JSONObject().put("id", "w3").put("rootId", "r2").put("title", "另一目录3").put("rjId", "RJ333333").put("metadataStatus", "local")));
        writeText(stateFile, initial.toString());

        List<String> requested = new ArrayList<>();
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request req = chain.request();
            String code = req.url().queryParameter("workno");
            if (code == null) code = req.url().queryParameter("product_id");
            requested.add(code);
            return jsonResponse(req, "[{\"workno\":\"" + code + "\",\"work_name\":\"名称-" + code + "\",\"maker_name\":\"社团\"}]");
        }).build();

        LocalLibraryStore store = new LocalLibraryStore(stateFile, coverDir, thumbDir, new DlsiteMetadataClient(cacheFile, client));

        // 传入目录 1 的全部作品（含已 synced 的 w1 和 local 的 w2），force=false 仅匹配 w2 且不触碰目录 2 的 w3
        JSONObject resNonForce = store.batchSyncMetadata(Arrays.asList("w1", "w2"), false, null);
        assertEquals(1, resNonForce.getInt("total"));
        assertEquals(1, resNonForce.getInt("synced"));
        assertEquals(Collections.singletonList("RJ222222"), requested);

        // force=true 时允许强制重新匹配已 synced 的 w1
        requested.clear();
        JSONObject resForce = store.batchSyncMetadata(Collections.singletonList("w1"), true, null);
        assertEquals(1, resForce.getInt("total"));
        assertEquals(1, resForce.getInt("synced"));
        assertEquals(Collections.singletonList("RJ111111"), requested);
    }
}
