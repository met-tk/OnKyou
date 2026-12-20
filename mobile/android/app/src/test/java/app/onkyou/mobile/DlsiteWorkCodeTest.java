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
import java.util.List;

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
}
