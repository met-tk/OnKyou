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
        assertEquals("2026-01-01T00:00:00Z", recovered.getString("addedAt"));
        assertEquals("2026-02-01T00:00:00Z", recovered.getString("lastPlayedAt"));
        assertTrue(recovered.getBoolean("favorite"));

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
}
