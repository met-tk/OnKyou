package app.onkyou.mobile;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.DocumentsContract;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class LocalLibraryStore {
    interface BatchProgressListener {
        void onProgress(int completed, int total, String workId, String title, String status);
    }

    static final class MediaResolution {
        final Uri uri;
        final String mimeType;
        final String coverToken;

        MediaResolution(Uri uri, String mimeType, String coverToken) {
            this.uri = uri;
            this.mimeType = mimeType;
            this.coverToken = coverToken;
        }
    }

    private static final Set<String> AUDIO_EXTS = new HashSet<>(Arrays.asList(
            ".mp3", ".wav", ".flac", ".aac", ".m4a", ".ogg", ".opus", ".wma"));
    private static final Set<String> IMAGE_EXTS = new HashSet<>(Arrays.asList(
            ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".jfif"));
    private static final Set<String> TEXT_EXTS = new HashSet<>(Arrays.asList(
            ".txt", ".md", ".lrc", ".vtt", ".srt", ".ass", ".ssa", ".nfo", ".json", ".cue"));
    private static final Set<String> IGNORED_NAMES = new HashSet<>(Arrays.asList(
            "node_modules", "__macosx", "temp", "tmp", ".data", "desktop.ini"));

    private static final Pattern FOLDER_ICON_RE = Pattern.compile("(?i)^@folder-icon-.*\\.ico$");
    private static final Pattern FORMAT_ONLY_RE = Pattern.compile(
            "(?i)^(?:(?:wav|mp3|flac|aac|mp4|ogg|opus|wma|alac|aiff|m4a|audio|audios|voice|voices|sound|sounds|tracks?|bgm|se|hq|high|low|16bit|24bit|disc\\s*\\d+|cd\\s*\\d+|disk\\s*\\d+|bonus|tokuten|omake|おまけ|特典|高音质|高音質|无损|無損|音声|音源|本編|本编|seあり|seなし|効果音あり|効果音なし|バイノーラル|立体音響|mp3版|wav版|flac版|差分)|\\d{1,2}[._\\-\\s]*(?:本編|本编|特典|おまけ|wav|mp3|flac|seあり|seなし))$");
    private static final Pattern COVER_NAME_RE = Pattern.compile("(?i)^(?:cover|folder|jacket|front|poster|thumb|main|メイン|表紙|封面).*");
    private static final Pattern AGE_PREFIX_RE = Pattern.compile(
            "^\\s*(?:\\(\\s*(?:全年[龄齢]|全年齢向け|R[-‐]?18\\+?|R[-‐]?15|18禁|成人向け|同人音声)\\s*\\)|（\\s*(?:全年[龄齢]|全年齢向け|R[-‐]?18\\+?|R[-‐]?15|18禁|成人向け|同人音声)\\s*）|\\[\\s*(?:全年[龄齢]|全年齢向け|R[-‐]?18\\+?|R[-‐]?15|18禁|成人向け|同人音声)\\s*]|【\\s*(?:全年[龄齢]|全年齢向け|R[-‐]?18\\+?|R[-‐]?15|18禁|成人向け|同人音声)\\s*】)\\s*",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern BRACKETED_CODE_RE = Pattern.compile(
            "(?i)(?:\\[\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*]|【\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*】|\\(\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*\\)|（\\s*((?:RJ|BJ|VJ)\\d{6,10})\\s*）)");
    private static final Pattern CIRCLE_BLOCK_ONLY_RE = Pattern.compile("^(?:\\[([^\\]]+)]|【([^】]+)】)$");
    private static final Pattern CIRCLE_PREFIX_RE = Pattern.compile("^\\[([^\\]]+)]\\s*(.+)$");
    private static final Pattern CV_SUFFIX_RE = Pattern.compile(
            "(?:【\\s*CV\\s*[:：.．\\s]\\s*([^】]+)】|\\[\\s*CV\\s*[:：.．\\s]\\s*([^\\]]+)]|（\\s*CV\\s*[:：.．\\s]\\s*([^）]+)）|\\(\\s*CV\\s*[:：.．\\s]\\s*([^)]+)\\))",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern EDGE_TRIM_RE = Pattern.compile("^[\\s_\\-]+|[\\s_\\-]+$");
    private static final Pattern CODE_TAG_STRIP_RE = Pattern.compile("(?i)(?:[\\[\\(（【]\\s*(?:RJ|BJ|VJ)\\d{6,10}\\s*[\\]\\)）】]|(?<![a-zA-Z0-9])(?:RJ|BJ|VJ)\\d{6,10}(?!\\d))\\s*");
    private static final Pattern NATURAL_TOKEN_RE = Pattern.compile("(\\d+|\\D+)");

    private static final long MAX_TEXT_BYTES = 1024 * 1024L;
    private static final long MAX_SUBTITLE_BYTES = 2 * 1024 * 1024L;
    private static final long MAX_IMAGE_BYTES = 16 * 1024 * 1024L;
    private static final long MAX_COVER_UPLOAD_BYTES = 12 * 1024 * 1024L;
    private static final long MAX_THUMB_CACHE_BYTES = 128 * 1024 * 1024L;
    private static final int THUMB_MAX_DIM = 768;
    private static final int FINGERPRINT_CACHE_VERSION = 1;
    private static final int MAX_VANISHED_FINGERPRINTS = 5000;

    static final class WorkFingerprint {
        final String contentSig;
        final String basenameSig;
        final int mediaCount;
        final long totalBytes;

        WorkFingerprint(String contentSig, String basenameSig, int mediaCount, long totalBytes) {
            this.contentSig = contentSig;
            this.basenameSig = basenameSig;
            this.mediaCount = mediaCount;
            this.totalBytes = totalBytes;
        }
    }

    private static LocalLibraryStore instance;
    private final Context context;
    private final DlsiteMetadataClient dlsite;
    private final File stateFile;
    private final File fingerprintCacheFile;
    private final File coverDir;
    private final File thumbCacheDir;
    private final Object stateLock = new Object();
    private final Object scanLock = new Object();
    private final Object thumbLock = new Object();
    private final Set<String> inflightThumbKeys = new HashSet<>();
    private int inflightCoverWrites = 0;
    private JSONObject state;
    private JSONObject fingerprintCache;

    static synchronized LocalLibraryStore getInstance(Context context) {
        if (instance == null) {
            instance = new LocalLibraryStore(context.getApplicationContext());
        }
        return instance;
    }

    private LocalLibraryStore(Context context) {
        this.context = context.getApplicationContext();
        this.dlsite = new DlsiteMetadataClient(this.context);
        this.stateFile = new File(this.context.getFilesDir(), "onkyou_local_library.json");
        this.fingerprintCacheFile = new File(this.context.getFilesDir(), "onkyou_fingerprint_cache.json");
        this.coverDir = new File(this.context.getFilesDir(), "local_covers");
        this.thumbCacheDir = new File(this.context.getCacheDir(), "onkyou-local-thumbs");
        loadState();
    }

    LocalLibraryStore(File stateFile, File coverDir, File thumbCacheDir, DlsiteMetadataClient dlsite) {
        this.context = null;
        this.dlsite = dlsite;
        this.stateFile = stateFile;
        File parent = stateFile != null ? stateFile.getParentFile() : null;
        this.fingerprintCacheFile = parent != null
                ? new File(parent, "onkyou_fingerprint_cache.json")
                : new File("onkyou_fingerprint_cache.json");
        this.coverDir = coverDir;
        this.thumbCacheDir = thumbCacheDir;
        loadState();
    }

    DlsiteMetadataClient dlsiteClient() {
        return dlsite;
    }

    JSONObject getLibrary() throws Exception {
        synchronized (stateLock) {
            return buildPublicLibraryLocked();
        }
    }

    JSONObject getSettings() throws Exception {
        synchronized (stateLock) {
            JSONObject s = state.optJSONObject("settings");
            if (s == null) s = defaultSettings();
            return new JSONObject(s.toString());
        }
    }

    JSONObject saveSettings(JSONObject patch) throws Exception {
        synchronized (stateLock) {
            JSONObject s = state.optJSONObject("settings");
            if (s == null) s = defaultSettings();
            if (patch != null) {
                if (patch.has("scraperLocale")) {
                    s.put("scraperLocale", DlsiteMetadataClient.normalizeLocale(patch.optString("scraperLocale", "zh_cn")));
                }
                if (patch.has("scraperSleepIntervalMs")) {
                    int ms = patch.optInt("scraperSleepIntervalMs", 300);
                    s.put("scraperSleepIntervalMs", Math.max(0, Math.min(10000, ms)));
                }
            }
            state.put("settings", s);
            saveStateLocked();
            return new JSONObject(s.toString());
        }
    }

    void clearMetadataCache() {
        dlsite.clearCache();
    }

    void clearFingerprintCache() {
        synchronized (scanLock) {
            synchronized (stateLock) {
                Set<String> releasedVanishedCovers = collectVanishedCoverNamesLocked(loadFingerprintCacheLocked());
                fingerprintCache = emptyFingerprintCache();
                if (fingerprintCacheFile != null && fingerprintCacheFile.exists()) {
                    fingerprintCacheFile.delete();
                }
                sweepUnreferencedCoversLocked(releasedVanishedCovers);
            }
        }
    }

    JSONObject addRootUri(Uri treeUri) throws Exception {
        if (treeUri == null) throw new IllegalArgumentException("未选择文件夹");
        try {
            context.getContentResolver().takePersistableUriPermission(
                    treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException writeUnavailable) {
            try {
                context.getContentResolver().takePersistableUriPermission(
                        treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Some providers return transient read permission or already persisted grant.
            }
        }
        String rootName = queryTreeName(treeUri);
        String treeString = treeUri.toString();
        String rootId = sha256Hex(treeString).substring(0, 16);

        synchronized (stateLock) {
            JSONArray roots = state.optJSONArray("roots");
            if (roots == null) roots = new JSONArray();
            boolean exists = false;
            for (int i = 0; i < roots.length(); i++) {
                JSONObject r = roots.optJSONObject(i);
                if (r != null && treeString.equals(r.optString("treeUri"))) {
                    r.put("name", rootName);
                    r.put("error", "");
                    exists = true;
                    break;
                }
            }
            if (!exists) {
                roots.put(new JSONObject()
                        .put("id", rootId)
                        .put("treeUri", treeString)
                        .put("name", rootName)
                        .put("lastScannedAt", JSONObject.NULL)
                        .put("workCount", 0)
                        .put("error", ""));
            }
            state.put("roots", roots);
            saveStateLocked();
        }
        return rescanAll();
    }

    JSONObject removeRoot(String rootId) throws Exception {
        synchronized (scanLock) {
            return removeRootLocked(rootId);
        }
    }

    private JSONObject removeRootLocked(String rootId) throws Exception {
        if (rootId == null || rootId.isEmpty()) throw new IllegalArgumentException("无效的目录标识");
        synchronized (stateLock) {
            JSONArray roots = state.optJSONArray("roots");
            JSONArray nextRoots = new JSONArray();
            String removedTreeUri = null;
            if (roots != null) {
                for (int i = 0; i < roots.length(); i++) {
                    JSONObject r = roots.optJSONObject(i);
                    if (r == null) continue;
                    if (rootId.equals(r.optString("id"))) {
                        removedTreeUri = r.optString("treeUri", null);
                    } else {
                        nextRoots.put(r);
                    }
                }
            }
            JSONArray works = state.optJSONArray("works");
            JSONArray nextWorks = new JSONArray();
            Set<String> validWorkIds = new HashSet<>();
            List<JSONObject> removedWorks = new ArrayList<>();
            if (works != null) {
                for (int i = 0; i < works.length(); i++) {
                    JSONObject w = works.optJSONObject(i);
                    if (w == null) continue;
                    if (!rootId.equals(w.optString("rootId"))) {
                        nextWorks.put(w);
                        validWorkIds.add(w.optString("id"));
                    } else {
                        removedWorks.add(w);
                    }
                }
            }
            JSONArray ignored = ensureIgnoredWorksLocked();
            JSONArray nextIgnored = new JSONArray();
            for (int i = 0; i < ignored.length(); i++) {
                JSONObject item = ignored.optJSONObject(i);
                if (item == null) continue;
                if (!rootId.equals(item.optString("rootId"))) {
                    nextIgnored.put(item);
                } else {
                    String cachedCover = DlsiteMetadataClient.optCleanString(item, "coverCacheFile");
                    if (!cachedCover.isEmpty()) deleteSafeCoverFile(cachedCover);
                }
            }
            state.put("roots", nextRoots);
            state.put("works", nextWorks);
            state.put("ignoredWorks", nextIgnored);
            Set<String> removedRootWorkIds = new HashSet<>();
            for (JSONObject rw : removedWorks) {
                if (rw != null && !rw.optString("id", "").isEmpty()) removedRootWorkIds.add(rw.optString("id"));
            }
            removeIdsFromFingerprintCacheLocked(removedRootWorkIds);
            pruneOrphanWorksAndCoversLocked(validWorkIds, removedWorks, true);
            bumpRevisionLocked();
            saveStateLocked();
            // 仅在状态成功落盘后释放持久授权，避免写盘失败导致目录记录仍在但失去权限。
            if (removedTreeUri != null && context != null) {
                try {
                    context.getContentResolver().releasePersistableUriPermission(
                            Uri.parse(removedTreeUri),
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } catch (Exception ignoredRelease) {
                    try {
                        context.getContentResolver().releasePersistableUriPermission(
                                Uri.parse(removedTreeUri), Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    } catch (Exception ignoredRead) {}
                }
            }
            return buildPublicLibraryLocked();
        }
    }

    JSONObject removeWorks(List<String> rawWorkIds) throws Exception {
        synchronized (scanLock) {
            return removeWorksLocked(rawWorkIds);
        }
    }

    private JSONObject removeWorksLocked(List<String> rawWorkIds) throws Exception {
        if (rawWorkIds == null || rawWorkIds.isEmpty()) {
            throw new IllegalArgumentException("请选择要移出的作品");
        }
        Set<String> removeSet = new HashSet<>();
        for (String id : rawWorkIds) {
            if (id != null && !id.trim().isEmpty()) removeSet.add(id.trim());
        }
        if (removeSet.isEmpty()) {
            throw new IllegalArgumentException("请选择要移出的作品");
        }
        synchronized (stateLock) {
            JSONArray works = state.optJSONArray("works");
            JSONArray nextWorks = new JSONArray();
            Set<String> validWorkIds = new HashSet<>();
            List<JSONObject> removedWorks = new ArrayList<>();
            Map<String, Integer> countByRoot = new HashMap<>();
            if (works != null) {
                for (int i = 0; i < works.length(); i++) {
                    JSONObject w = works.optJSONObject(i);
                    if (w == null) continue;
                    String wid = w.optString("id");
                    if (removeSet.contains(wid)) {
                        removedWorks.add(w);
                    } else {
                        nextWorks.put(w);
                        validWorkIds.add(wid);
                        String rid = w.optString("rootId", "");
                        countByRoot.put(rid, countByRoot.getOrDefault(rid, 0) + 1);
                    }
                }
            }
            if (removedWorks.isEmpty()) {
                return buildPublicLibraryLocked();
            }
            JSONArray ignored = ensureIgnoredWorksLocked();
            Set<String> existingIgnoredIds = new HashSet<>();
            for (int i = 0; i < ignored.length(); i++) {
                JSONObject item = ignored.optJSONObject(i);
                if (item != null) existingIgnoredIds.add(item.optString("id"));
            }
            String nowIso = isoNow();
            for (JSONObject removed : removedWorks) {
                String wid = removed.optString("id");
                if (!existingIgnoredIds.add(wid)) continue;
                ignored.put(buildIgnoredWorkSnapshotLocked(removed, nowIso));
            }
            JSONArray roots = state.optJSONArray("roots");
            if (roots != null) {
                for (int i = 0; i < roots.length(); i++) {
                    JSONObject r = roots.optJSONObject(i);
                    if (r != null && r.optString("error", "").isEmpty()) {
                        r.put("workCount", countByRoot.getOrDefault(r.optString("id", ""), 0));
                    }
                }
            }
            state.put("works", nextWorks);
            state.put("ignoredWorks", ignored);
            removeIdsFromFingerprintCacheLocked(removeSet);
            pruneOrphanWorksAndCoversLocked(validWorkIds, removedWorks, true);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    JSONObject restoreIgnoredWorks(List<String> rawWorkIds) throws Exception {
        synchronized (scanLock) {
            return restoreIgnoredWorksLocked(rawWorkIds);
        }
    }

    private JSONObject restoreIgnoredWorksLocked(List<String> rawWorkIds) throws Exception {
        if (rawWorkIds == null || rawWorkIds.isEmpty()) {
            throw new IllegalArgumentException("请选择要恢复的作品");
        }
        Set<String> restoreSet = new HashSet<>();
        for (String id : rawWorkIds) {
            if (id != null && !id.trim().isEmpty()) restoreSet.add(id.trim());
        }
        boolean changed = false;
        synchronized (stateLock) {
            JSONArray ignored = ensureIgnoredWorksLocked();
            JSONArray nextIgnored = new JSONArray();
            for (int i = 0; i < ignored.length(); i++) {
                JSONObject item = ignored.optJSONObject(i);
                if (item == null) continue;
                if (restoreSet.contains(item.optString("id"))) {
                    changed = true;
                } else {
                    nextIgnored.put(item);
                }
            }
            if (!changed) return buildPublicLibraryLocked();
            state.put("ignoredWorks", nextIgnored);
            saveStateLocked();
        }
        return rescanAll();
    }

    private boolean hasWritePermission(Uri treeUri) {
        if (context == null || treeUri == null) return false;
        String target = treeUri.toString();
        try {
            List<android.content.UriPermission> perms = context.getContentResolver().getPersistedUriPermissions();
            for (android.content.UriPermission perm : perms) {
                if (target.equals(perm.getUri().toString()) && perm.isWritePermission()) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    JSONObject deleteWorks(List<String> rawWorkIds) throws Exception {
        // 与 rescanAll 保持一致的锁顺序（scanLock -> stateLock），避免并发重扫复活已删作品或与 removeRoot 竞争。
        synchronized (scanLock) {
            return deleteWorksLocked(rawWorkIds);
        }
    }

    private JSONObject deleteWorksLocked(List<String> rawWorkIds) throws Exception {
        if (rawWorkIds == null || rawWorkIds.isEmpty()) {
            throw new IllegalArgumentException("请选择要删除的作品");
        }
        Set<String> targetSet = new LinkedHashSet<>();
        for (String id : rawWorkIds) {
            if (id != null && !id.trim().isEmpty()) targetSet.add(id.trim());
        }
        if (targetSet.isEmpty()) {
            throw new IllegalArgumentException("请选择要删除的作品");
        }

        List<JSONObject> validatedTargets = new ArrayList<>();
        Map<String, String> docUriByWorkId = new HashMap<>();
        ContentResolver resolver = context.getContentResolver();

        synchronized (stateLock) {
            JSONArray works = state.optJSONArray("works");
            JSONArray roots = state.optJSONArray("roots");
            JSONArray ignored = ensureIgnoredWorksLocked();
            Map<String, JSONObject> rootMap = new HashMap<>();
            if (roots != null) {
                for (int i = 0; i < roots.length(); i++) {
                    JSONObject r = roots.optJSONObject(i);
                    if (r != null) rootMap.put(r.optString("id"), r);
                }
            }
            Map<String, JSONObject> workMap = new HashMap<>();
            if (works != null) {
                for (int i = 0; i < works.length(); i++) {
                    JSONObject w = works.optJSONObject(i);
                    if (w != null) workMap.put(w.optString("id"), w);
                }
            }

            for (String wid : targetSet) {
                JSONObject w = workMap.get(wid);
                if (w == null) throw new IllegalArgumentException("选中的作品不在音声库中，请刷新后重试");
                String folderPath = w.optString("folderPath", "");
                String title = w.optString("title", "未命名作品");
                if (folderPath.isEmpty()) {
                    throw new IllegalArgumentException("「" + title + "」直接位于音声库根目录，为保护目录结构已禁止删除");
                }
                String rootId = w.optString("rootId", "");
                for (JSONObject other : workMap.values()) {
                    if (wid.equals(other.optString("id"))) continue;
                    String otherPath = other.optString("folderPath", "");
                    if (rootId.equals(other.optString("rootId", "")) && otherPath.startsWith(folderPath + "/")) {
                        throw new IllegalArgumentException("「" + title + "」目录包含其他作品，已取消删除");
                    }
                }
                for (int i = 0; i < ignored.length(); i++) {
                    JSONObject item = ignored.optJSONObject(i);
                    if (item == null || wid.equals(item.optString("id"))) continue;
                    if (!rootId.equals(item.optString("rootId", ""))) continue;
                    String ignoredFolder = item.optString("folderPath", "");
                    if (ignoredFolder.isEmpty() || ignoredFolder.startsWith(folderPath + "/")) {
                        throw new IllegalArgumentException("「" + title + "」目录可能包含已隐藏作品，请先恢复或确认后重试");
                    }
                }
                JSONObject rootObj = rootMap.get(rootId);
                if (rootObj == null) {
                    throw new IllegalArgumentException("「" + title + "」所属目录未登记，已取消删除");
                }
                Uri treeUri = Uri.parse(rootObj.optString("treeUri", ""));
                if (!"content".equals(treeUri.getScheme()) || !hasWritePermission(treeUri)) {
                    throw new IllegalArgumentException("「" + rootObj.optString("name", "本地目录") + "」当前仅具有只读权限，请在「管理本地目录」中重新添加并授权读写权限后再删除源文件");
                }
                String rawWorkDocUri = w.optString("_workDocUri", "");
                if (rawWorkDocUri.isEmpty()) {
                    throw new IllegalArgumentException("「" + title + "」缺少目录索引，请先在「管理本地目录」中重新扫描");
                }
                Uri parsedDocUri = Uri.parse(rawWorkDocUri);
                String treeAuthority = treeUri.getAuthority();
                if (!"content".equals(parsedDocUri.getScheme())
                        || treeAuthority == null || !treeAuthority.equals(parsedDocUri.getAuthority())
                        || !DocumentsContract.isTreeUri(parsedDocUri)) {
                    throw new IllegalArgumentException("「" + title + "」目录授权不匹配，已取消删除");
                }
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                String parsedTreeDocId = DocumentsContract.getTreeDocumentId(parsedDocUri);
                String workDocId = DocumentsContract.getDocumentId(parsedDocUri);
                if (rootDocId == null || !rootDocId.equals(parsedTreeDocId)
                        || workDocId == null || workDocId.isEmpty() || workDocId.equals(rootDocId)) {
                    throw new IllegalArgumentException("「" + title + "」目录树归属校验失败，已禁止删除");
                }
                // 跨根防重叠校验：避免删除的目录包含其他已登记的根目录。
                for (JSONObject otherRoot : rootMap.values()) {
                    if (rootId.equals(otherRoot.optString("id"))) continue;
                    Uri otherTree = Uri.parse(otherRoot.optString("treeUri", ""));
                    if (treeAuthority.equals(otherTree.getAuthority())) {
                        String otherRootDocId = DocumentsContract.getTreeDocumentId(otherTree);
                        if (otherRootDocId != null && (otherRootDocId.equals(workDocId) || otherRootDocId.startsWith(workDocId + "/"))) {
                            throw new IllegalArgumentException("「" + title + "」目录包含其他已登记根目录，已禁止删除");
                        }
                    }
                }
                Uri safeDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, workDocId);
                try (Cursor cursor = resolver.query(
                        safeDocUri,
                        new String[] { DocumentsContract.Document.COLUMN_MIME_TYPE },
                        null, null, null)) {
                    if (cursor == null || !cursor.moveToFirst()
                            || !DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(0))) {
                        throw new IllegalArgumentException("「" + title + "」目标不是有效的文件夹，已取消删除");
                    }
                }
                validatedTargets.add(new JSONObject(w.toString()));
                docUriByWorkId.put(wid, safeDocUri.toString());
            }
        }

        List<String> deletedIds = new ArrayList<>();
        JSONArray failures = new JSONArray();
        for (JSONObject target : validatedTargets) {
            String wid = target.optString("id");
            String title = target.optString("title", "未命名作品");
            try {
                Uri safeDocUri = Uri.parse(docUriByWorkId.get(wid));
                boolean ok = DocumentsContract.deleteDocument(resolver, safeDocUri);
                if (!ok) throw new IOException("系统拒绝删除或文件已占用");
                deletedIds.add(wid);
            } catch (Exception err) {
                String msg = err.getMessage();
                failures.put(title + "：" + (msg == null || msg.isEmpty() ? "删除失败" : msg));
            }
        }

        synchronized (stateLock) {
            if (!deletedIds.isEmpty()) {
                Set<String> deletedSet = new HashSet<>(deletedIds);
                JSONArray works = state.optJSONArray("works");
                JSONArray nextWorks = new JSONArray();
                Set<String> validWorkIds = new HashSet<>();
                List<JSONObject> removedWorks = new ArrayList<>();
                Map<String, Integer> countByRoot = new HashMap<>();
                if (works != null) {
                    for (int i = 0; i < works.length(); i++) {
                        JSONObject w = works.optJSONObject(i);
                        if (w == null) continue;
                        String wid = w.optString("id");
                        if (deletedSet.contains(wid)) {
                            removedWorks.add(w);
                        } else {
                            nextWorks.put(w);
                            validWorkIds.add(wid);
                            String rid = w.optString("rootId", "");
                            countByRoot.put(rid, countByRoot.getOrDefault(rid, 0) + 1);
                        }
                    }
                }
                JSONArray ignored = ensureIgnoredWorksLocked();
                JSONArray nextIgnored = new JSONArray();
                for (int i = 0; i < ignored.length(); i++) {
                    JSONObject item = ignored.optJSONObject(i);
                    if (item != null && !deletedSet.contains(item.optString("id"))) {
                        nextIgnored.put(item);
                    }
                }
                JSONArray roots = state.optJSONArray("roots");
                if (roots != null) {
                    for (int i = 0; i < roots.length(); i++) {
                        JSONObject r = roots.optJSONObject(i);
                        if (r != null && r.optString("error", "").isEmpty()) {
                            r.put("workCount", countByRoot.getOrDefault(r.optString("id", ""), 0));
                        }
                    }
                }
                state.put("works", nextWorks);
                state.put("ignoredWorks", nextIgnored);
                removeIdsFromFingerprintCacheLocked(deletedSet);
                pruneOrphanWorksAndCoversLocked(validWorkIds, removedWorks, true);
                bumpRevisionLocked();
                saveStateLocked();
            }
            JSONArray deletedArr = new JSONArray();
            for (String wid : deletedIds) deletedArr.put(wid);
            return new JSONObject()
                    .put("deletedIds", deletedArr)
                    .put("failures", failures)
                    .put("library", buildPublicLibraryLocked());
        }
    }

    JSONObject rescanAll() throws Exception {
        synchronized (scanLock) {
            return rescanAllLocked();
        }
    }

    private JSONObject rescanAllLocked() throws Exception {
        List<JSONObject> rootSnapshots = new ArrayList<>();
        synchronized (stateLock) {
            JSONArray roots = state.optJSONArray("roots");
            if (roots != null) {
                for (int i = 0; i < roots.length(); i++) {
                    JSONObject r = roots.optJSONObject(i);
                    if (r != null) rootSnapshots.add(new JSONObject(r.toString()));
                }
            }
        }

        Map<String, List<JSONObject>> scannedByRoot = new HashMap<>();
        Map<String, String> rootErrors = new HashMap<>();
        for (JSONObject root : rootSnapshots) {
            String rootId = root.optString("id");
            String treeUriStr = root.optString("treeUri");
            String rootName = root.optString("name", "本地音声");
            try {
                List<JSONObject> works = scanTree(rootId, Uri.parse(treeUriStr), rootName);
                scannedByRoot.put(rootId, works);
                rootErrors.put(rootId, "");
            } catch (Exception failure) {
                String msg = failure.getMessage();
                rootErrors.put(rootId, msg == null || msg.isEmpty() ? "无法访问该目录，请重新授权" : msg);
            }
        }

        String nowIso = isoNow();
        synchronized (stateLock) {
            return applyScannedResultsLocked(scannedByRoot, rootErrors, nowIso);
        }
    }

    JSONObject applyScannedResultsLocked(
            Map<String, List<JSONObject>> scannedByRoot,
            Map<String, String> rootErrors,
            String nowIso
    ) throws Exception {
        JSONObject fpCache = loadFingerprintCacheLocked();
        Map<String, JSONObject> existingById = new HashMap<>();
        JSONArray existingWorks = state.optJSONArray("works");
        if (existingWorks != null) {
            for (int i = 0; i < existingWorks.length(); i++) {
                JSONObject w = existingWorks.optJSONObject(i);
                if (w != null) existingById.put(w.optString("id"), w);
            }
        }

        List<JSONObject> nextWorksList = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        Set<String> failedRootIds = new HashSet<>();
        Set<String> ignoredIds = new HashSet<>();
        Map<String, JSONObject> ignoredById = new HashMap<>();
        JSONArray ignoredArr = ensureIgnoredWorksLocked();
        for (int i = 0; i < ignoredArr.length(); i++) {
            JSONObject item = ignoredArr.optJSONObject(i);
            if (item != null) {
                String iid = item.optString("id", "");
                if (!iid.isEmpty()) {
                    ignoredIds.add(iid);
                    ignoredById.put(iid, item);
                }
            }
        }
        Map<String, WorkFingerprint> freshFingerprints = new HashMap<>();
        JSONArray roots = state.optJSONArray("roots");
        if (roots != null) {
            for (int i = 0; i < roots.length(); i++) {
                JSONObject root = roots.optJSONObject(i);
                if (root == null) continue;
                String rootId = root.optString("id");
                boolean wasScanned = scannedByRoot.containsKey(rootId) || rootErrors.containsKey(rootId);
                String err = rootErrors.get(rootId);
                if (!wasScanned || (err != null && !err.isEmpty())) {
                    failedRootIds.add(rootId);
                    if (wasScanned && err != null && !err.isEmpty()) {
                        root.put("error", err);
                    }
                    // Preserve works from offline or concurrently added roots so favorites & metadata are not lost.
                    if (existingWorks != null) {
                        for (int j = 0; j < existingWorks.length(); j++) {
                            JSONObject old = existingWorks.optJSONObject(j);
                            if (old != null && rootId.equals(old.optString("rootId")) && !ignoredIds.contains(old.optString("id")) && seenIds.add(old.optString("id"))) {
                                nextWorksList.add(old);
                            }
                        }
                    }
                } else {
                    root.put("error", "");
                    root.put("lastScannedAt", nowIso);
                    List<JSONObject> fresh = scannedByRoot.get(rootId);
                    int count = 0;
                    if (fresh != null) {
                        for (JSONObject scannedWork : fresh) {
                            String id = scannedWork.optString("id");
                            if (ignoredIds.contains(id)) {
                                // 静默补齐已隐藏作品（含旧版本老记录）的封面与详情快照，不放回主库。
                                JSONObject existingIgnored = ignoredById.get(id);
                                if (existingIgnored != null) {
                                    refreshIgnoredSnapshotLocked(existingIgnored, scannedWork);
                                }
                                continue;
                            }
                            if (!seenIds.add(id)) continue;
                            WorkFingerprint fp = computeWorkFingerprint(scannedWork);
                            if (fp != null) freshFingerprints.put(id, fp);
                            JSONObject old = existingById.get(id);
                            JSONObject merged = mergeScannedWork(scannedWork, old);
                            nextWorksList.add(merged);
                            count++;
                        }
                    }
                    root.put("workCount", count);
                }
            }
        }

        boolean shouldSaveFpCache = reconcileRelocatedWorksLocked(existingById, nextWorksList, freshFingerprints, failedRootIds, ignoredIds, fpCache, nowIso);

        JSONArray nextWorks = new JSONArray();
        for (JSONObject w : nextWorksList) nextWorks.put(w);
        List<JSONObject> removedWorks = new ArrayList<>();
        if (existingWorks != null) {
            for (int i = 0; i < existingWorks.length(); i++) {
                JSONObject old = existingWorks.optJSONObject(i);
                if (old != null && !seenIds.contains(old.optString("id"))) {
                    removedWorks.add(old);
                }
            }
        }
        state.put("works", nextWorks);
        pruneOrphanWorksAndCoversLocked(seenIds, removedWorks, false);
        bumpRevisionLocked();
        try {
            saveStateLocked();
        } catch (Exception err) {
            // 主库写盘失败时丢弃内存中的未提交指纹变更，避免覆盖磁盘上的旧指纹缓存。
            fingerprintCache = null;
            throw err;
        }
        if (shouldSaveFpCache) {
            saveFingerprintCacheLocked();
        }
        return buildPublicLibraryLocked();
    }

    JSONArray getEntries(String workId) throws Exception {
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            JSONArray raw = work.optJSONArray("entries");
            JSONArray pub = new JSONArray();
            if (raw == null) return pub;
            for (int i = 0; i < raw.length(); i++) {
                JSONObject e = raw.optJSONObject(i);
                if (e != null) pub.put(sanitizeEntry(workId, e));
            }
            return pub;
        }
    }

    String getText(String workId, String entryId) throws Exception {
        Uri docUri;
        long size;
        String ext;
        synchronized (stateLock) {
            JSONObject entry = findEntryLocked(workId, entryId);
            if (entry == null) throw new IllegalArgumentException("未找到文本文件");
            ext = entry.optString("extension", "");
            if (!"text".equals(entry.optString("type")) && !TEXT_EXTS.contains(ext)) {
                throw new IllegalArgumentException("不是受支持的文本文件");
            }
            size = entry.optLong("size", 0L);
            if (size > MAX_TEXT_BYTES) throw new IOException("文本文件超过 1MB 上限");
            docUri = Uri.parse(entry.getString("_uri"));
        }
        byte[] bytes = readUriBytes(docUri, MAX_TEXT_BYTES);
        return SubtitleEngine.decodeTextBytes(bytes);
    }

    JSONObject getTrackSubtitles(String workId, String trackId) throws Exception {
        if (workId == null || workId.isEmpty()) throw new IllegalArgumentException("未找到作品");
        if (trackId == null || trackId.isEmpty()) throw new IllegalArgumentException("未找到音轨");
        JSONObject trackCopy = null;
        List<JSONObject> subCopies = new ArrayList<>();
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            JSONArray entries = work.optJSONArray("entries");
            if (entries != null) {
                for (int i = 0; i < entries.length(); i++) {
                    JSONObject e = entries.optJSONObject(i);
                    if (e == null) continue;
                    String eid = e.optString("id");
                    if (trackId.equals(eid)) trackCopy = new JSONObject(e.toString());
                    if (SubtitleEngine.isSubtitleExtension(e.optString("extension", ""))) {
                        subCopies.add(new JSONObject(e.toString()));
                    }
                }
            }
        }
        if (trackCopy == null) throw new IllegalArgumentException("未找到音轨");
        JSONArray matched = SubtitleEngine.matchSubtitles(workId, trackCopy, subCopies);
        return new JSONObject()
                .put("trackId", trackId)
                .put("subtitles", matched);
    }

    JSONObject getSubtitle(String workId, String subEntryId) throws Exception {
        Uri docUri;
        String path;
        String name;
        String ext;
        synchronized (stateLock) {
            JSONObject entry = findEntryLocked(workId, subEntryId);
            if (entry == null) throw new IllegalArgumentException("未找到字幕文件");
            ext = entry.optString("extension", "");
            if (!SubtitleEngine.isSubtitleExtension(ext)) throw new IllegalArgumentException("不支持的字幕格式");
            if (entry.optLong("size", 0L) > MAX_SUBTITLE_BYTES) throw new IOException("字幕文件过大");
            docUri = Uri.parse(entry.getString("_uri"));
            path = entry.optString("path", "");
            name = entry.optString("name", "");
        }
        byte[] bytes = readUriBytes(docUri, MAX_SUBTITLE_BYTES);
        String text = SubtitleEngine.decodeTextBytes(bytes);
        JSONObject parsed = SubtitleEngine.parseSubtitle(ext, text);
        parsed.put("id", subEntryId);
        parsed.put("path", path);
        parsed.put("name", name);
        return parsed;
    }

    MediaResolution resolveTrack(String workId, String entryId) throws Exception {
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            JSONObject entry = findEntryInWorkLocked(work, entryId);
            if (entry == null || !"audio".equals(entry.optString("type"))) {
                throw new IllegalArgumentException("未找到音频文件");
            }
            String coverToken = hasCoverLocked(work) ? ("local://cover/" + workId) : null;
            return new MediaResolution(Uri.parse(entry.getString("_uri")), entry.optString("_mime", "audio/*"), coverToken);
        }
    }

    MediaResolution resolveVideo(String workId, String entryId) throws Exception {
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            JSONObject entry = findEntryInWorkLocked(work, entryId);
            if (entry == null || !"video".equals(entry.optString("type"))) {
                throw new IllegalArgumentException("未找到视频文件");
            }
            String mime = VideoFormats.mimeType(entry.optString("extension", ""));
            String coverToken = hasCoverLocked(work) ? ("local://cover/" + workId) : null;
            return new MediaResolution(Uri.parse(entry.getString("_uri")), mime, coverToken);
        }
    }

    void recordWorkPlayed(String workId) {
        if (workId == null || workId.isEmpty()) return;
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) return;
            try {
                work.put("lastPlayedAt", isoNow());
                bumpRevisionLocked();
                saveStateLocked();
            } catch (Exception ignored) {}
        }
    }

    File getImageFile(String token, boolean requestedThumb) throws Exception {
        if (token == null) throw new IllegalArgumentException("无效的本地图片地址");
        boolean thumb = requestedThumb;
        Uri sourceDocUri = null;
        File localCoverFile = null;
        String cacheKeySource;

        synchronized (stateLock) {
            if (token.startsWith("local://cover/")) {
                String workId = token.substring("local://cover/".length());
                if (workId.endsWith("/thumb")) {
                    thumb = true;
                    workId = workId.substring(0, workId.length() - "/thumb".length());
                }
                JSONObject work = findWorkLocked(workId);
                if (work == null) work = findIgnoredWorkLocked(workId);
                if (work == null) throw new IllegalArgumentException("未找到作品");
                String cacheName = work.optString("coverCacheFile", "");
                if (!cacheName.isEmpty()) {
                    File candidate = new File(coverDir, new File(cacheName).getName());
                    if (candidate.exists() && candidate.length() > 0) {
                        localCoverFile = candidate;
                    }
                }
                if (localCoverFile == null) {
                    String coverEntryId = work.optString("coverEntryId", "");
                    if (coverEntryId.isEmpty()) throw new IOException("该作品没有封面");
                    JSONObject entry = findEntryInWorkLocked(work, coverEntryId);
                    if (entry != null) {
                        sourceDocUri = Uri.parse(entry.getString("_uri"));
                        cacheKeySource = "entry:" + workId + ":" + coverEntryId + ":" + entry.optLong("mtime", 0L) + ":" + entry.optLong("size", 0L);
                    } else {
                        String rawCoverUri = work.optString("_coverUri", "");
                        if (rawCoverUri.isEmpty()) throw new IOException("封面文件已不存在");
                        Uri parsedCover = Uri.parse(rawCoverUri);
                        if (!"content".equals(parsedCover.getScheme())) throw new IOException("封面地址无效");
                        sourceDocUri = parsedCover;
                        cacheKeySource = "ignored:" + workId + ":" + coverEntryId + ":" + work.optLong("_coverMtime", 0L) + ":" + work.optLong("_coverSize", 0L);
                    }
                } else {
                    cacheKeySource = "file:" + workId + ":" + localCoverFile.getName() + ":" + localCoverFile.lastModified() + ":" + localCoverFile.length();
                }
            } else if (token.startsWith("local://entry/")) {
                String rest = token.substring("local://entry/".length());
                if (rest.endsWith("/thumb")) {
                    thumb = true;
                    rest = rest.substring(0, rest.length() - "/thumb".length());
                }
                int slash = rest.indexOf('/');
                if (slash <= 0 || slash >= rest.length() - 1) throw new IllegalArgumentException("无效的图片令牌");
                String workId = rest.substring(0, slash);
                String entryId = rest.substring(slash + 1);
                JSONObject entry = findEntryLocked(workId, entryId);
                if (entry == null || !"image".equals(entry.optString("type"))) {
                    throw new IllegalArgumentException("未找到图片文件");
                }
                sourceDocUri = Uri.parse(entry.getString("_uri"));
                cacheKeySource = "entry:" + workId + ":" + entryId + ":" + entry.optLong("mtime", 0L) + ":" + entry.optLong("size", 0L);
            } else {
                throw new IllegalArgumentException("无效的本地图片令牌");
            }
        }

        if (!thumbCacheDir.exists() && !thumbCacheDir.mkdirs() && !thumbCacheDir.isDirectory()) {
            throw new IOException("无法创建图片缓存目录");
        }
        String hash = sha256Hex(cacheKeySource);
        String prefix = hash + (thumb ? "_t" : "_o");
        while (true) {
            synchronized (thumbLock) {
                File[] existing = thumbCacheDir.listFiles((dir, name) -> name.startsWith(prefix + "."));
                if (existing != null && existing.length > 0 && existing[0].length() > 0) {
                    existing[0].setLastModified(System.currentTimeMillis());
                    return existing[0];
                }
                if (inflightThumbKeys.add(prefix)) break;
                try {
                    thumbLock.wait(5000L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new IOException("图片读取被中断", ie);
                }
            }
        }

        try {
            File outFile;
            if (thumb) {
                outFile = new File(thumbCacheDir, prefix + ".jpg");
                byte[] raw = localCoverFile != null ? readFileBytes(localCoverFile, MAX_IMAGE_BYTES) : readUriBytes(sourceDocUri, MAX_IMAGE_BYTES);
                writeThumbnailJpeg(raw, outFile);
            } else {
                if (localCoverFile != null) return localCoverFile;
                byte[] raw = readUriBytes(sourceDocUri, MAX_IMAGE_BYTES);
                String ext = detectImageExtension(raw);
                if (ext == null) ext = "jpg";
                outFile = new File(thumbCacheDir, prefix + "." + ext);
                writeBytesAtomic(outFile, raw);
            }

            synchronized (thumbLock) {
                outFile.setLastModified(System.currentTimeMillis());
                trimThumbCacheLocked();
            }
            return outFile;
        } finally {
            synchronized (thumbLock) {
                inflightThumbKeys.remove(prefix);
                thumbLock.notifyAll();
            }
        }
    }

    JSONObject updateWork(String workId, JSONObject patch) throws Exception {
        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            if (patch.has("favorite")) {
                work.put("favorite", patch.optBoolean("favorite", false));
            }
            if (patch.has("title")) {
                String title = DlsiteMetadataClient.optCleanString(patch, "title");
                work.put("manualTitle", title);
                if (!title.isEmpty()) work.put("title", title);
            }
            if (patch.has("rjId")) {
                String rawRj = DlsiteMetadataClient.optCleanString(patch, "rjId");
                String prevManualRj = DlsiteMetadataClient.optCleanString(work, "manualRjId");
                if (rawRj.isEmpty()) {
                    work.put("manualRjId", "");
                    work.put("rjId", JSONObject.NULL);
                } else {
                    String valid = DlsiteMetadataClient.parseManualWorkCode(rawRj);
                    if (valid == null) throw new IllegalArgumentException("作品编号格式无效（应为 RJ/BJ/VJ 开头加 6-10 位数字）");
                    work.put("manualRjId", valid);
                    work.put("rjId", valid);
                }
                String nextManualRj = DlsiteMetadataClient.optCleanString(work, "manualRjId");
                if (!prevManualRj.equals(nextManualRj)) {
                    String st = DlsiteMetadataClient.optCleanString(work, "metadataStatus");
                    if ("failed".equals(st) || "missing".equals(st)) {
                        work.put("metadataStatus", "local");
                    }
                    work.put("metadataError", "");
                }
            }
            if (patch.has("circle")) work.put("circle", DlsiteMetadataClient.optCleanString(patch, "circle"));
            if (patch.has("description")) work.put("description", DlsiteMetadataClient.optCleanString(patch, "description"));
            if (patch.has("cvs") && patch.optJSONArray("cvs") != null) {
                work.put("cvs", cleanStringArray(patch.optJSONArray("cvs")));
            }
            if (patch.has("tags") && patch.optJSONArray("tags") != null) {
                work.put("tags", cleanStringArray(patch.optJSONArray("tags")));
            }
            bumpRevisionLocked();
            saveStateLocked();
            return sanitizeWork(work);
        }
    }

    JSONObject setCoverFromUri(String workId, Uri imageUri) throws Exception {
        if (workId == null || !workId.matches("[0-9a-fA-F]{8,64}")) {
            throw new IllegalArgumentException("无效的作品标识");
        }
        if (imageUri == null) throw new IllegalArgumentException("未选择图片");
        synchronized (stateLock) {
            if (findWorkLocked(workId) == null) throw new IllegalArgumentException("未找到作品");
        }
        byte[] bytes = readUriBytes(imageUri, MAX_COVER_UPLOAD_BYTES);
        String ext = detectImageExtension(bytes);
        if (ext == null) throw new IOException("不支持的封面格式");
        if (!coverDir.mkdirs() && !coverDir.isDirectory()) throw new IOException("无法创建封面目录");
        String fileName = "custom_" + workId + "_" + System.currentTimeMillis() + "." + ext;
        File dest = new File(coverDir, fileName);
        synchronized (stateLock) {
            inflightCoverWrites++;
        }
        try {
            writeBytesAtomic(dest, bytes);
            String oldCoverFile = null;
            synchronized (stateLock) {
                JSONObject work = findWorkLocked(workId);
                if (work == null) {
                    dest.delete();
                    throw new IllegalArgumentException("未找到作品");
                }
                oldCoverFile = work.optString("coverCacheFile", "");
                work.put("coverCacheFile", fileName);
                bumpRevisionLocked();
                saveStateLocked();
                if (!oldCoverFile.isEmpty() && !oldCoverFile.equals(fileName)) {
                    deleteSafeCoverFile(oldCoverFile);
                }
                return sanitizeWork(work);
            }
        } finally {
            synchronized (stateLock) {
                inflightCoverWrites = Math.max(0, inflightCoverWrites - 1);
            }
        }
    }

    JSONObject createPlaylist(String name) throws Exception {
        String clean = validatePlaylistName(name);
        synchronized (stateLock) {
            JSONArray playlists = ensurePlaylistsLocked();
            for (int i = 0; i < playlists.length(); i++) {
                JSONObject p = playlists.optJSONObject(i);
                if (p != null && clean.equalsIgnoreCase(p.optString("name"))) {
                    throw new IllegalArgumentException("播放列表名称已存在");
                }
            }
            playlists.put(new JSONObject()
                    .put("id", "pl_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12))
                    .put("name", clean)
                    .put("workIds", new JSONArray()));
            state.put("playlists", playlists);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    JSONObject renamePlaylist(String playlistId, String name) throws Exception {
        if (playlistId == null || playlistId.isEmpty()) throw new IllegalArgumentException("未找到播放列表");
        String clean = validatePlaylistName(name);
        synchronized (stateLock) {
            JSONArray playlists = ensurePlaylistsLocked();
            JSONObject target = null;
            for (int i = 0; i < playlists.length(); i++) {
                JSONObject p = playlists.optJSONObject(i);
                if (p == null) continue;
                if (playlistId.equals(p.optString("id"))) {
                    target = p;
                } else if (clean.equalsIgnoreCase(p.optString("name"))) {
                    throw new IllegalArgumentException("播放列表名称已存在");
                }
            }
            if (target == null) throw new IllegalArgumentException("未找到播放列表");
            target.put("name", clean);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    JSONObject deletePlaylist(String playlistId) throws Exception {
        if (playlistId == null || playlistId.isEmpty()) throw new IllegalArgumentException("未找到播放列表");
        synchronized (stateLock) {
            JSONArray playlists = ensurePlaylistsLocked();
            JSONArray next = new JSONArray();
            boolean removed = false;
            for (int i = 0; i < playlists.length(); i++) {
                JSONObject p = playlists.optJSONObject(i);
                if (p == null) continue;
                if (playlistId.equals(p.optString("id"))) removed = true;
                else next.put(p);
            }
            if (!removed) throw new IllegalArgumentException("未找到播放列表");
            state.put("playlists", next);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    JSONObject addWorkToPlaylist(String playlistId, String workId) throws Exception {
        return addWorksToPlaylist(playlistId, workId == null ? Collections.emptyList() : Collections.singletonList(workId));
    }

    JSONObject addWorksToPlaylist(String playlistId, List<String> workIds) throws Exception {
        if (playlistId == null || playlistId.isEmpty()) throw new IllegalArgumentException("未找到播放列表");
        synchronized (stateLock) {
            JSONObject playlist = findPlaylistLocked(playlistId);
            if (playlist == null) throw new IllegalArgumentException("未找到播放列表");
            JSONArray ids = playlist.optJSONArray("workIds");
            if (ids == null) ids = new JSONArray();
            Set<String> existing = new HashSet<>();
            for (int i = 0; i < ids.length(); i++) existing.add(ids.optString(i));
            boolean changed = false;
            if (workIds != null) {
                for (String wid : workIds) {
                    if (wid == null || wid.isEmpty()) continue;
                    if (findWorkLocked(wid) == null) throw new IllegalArgumentException("未找到作品");
                    if (existing.add(wid)) {
                        ids.put(wid);
                        changed = true;
                    }
                }
            }
            if (!changed) return buildPublicLibraryLocked();
            playlist.put("workIds", ids);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    JSONObject removeWorkFromPlaylist(String playlistId, String workId) throws Exception {
        if (playlistId == null || playlistId.isEmpty()) throw new IllegalArgumentException("未找到播放列表");
        if (workId == null || workId.isEmpty()) throw new IllegalArgumentException("未找到作品");
        synchronized (stateLock) {
            JSONObject playlist = findPlaylistLocked(playlistId);
            if (playlist == null) throw new IllegalArgumentException("未找到播放列表");
            JSONArray ids = playlist.optJSONArray("workIds");
            JSONArray next = new JSONArray();
            if (ids != null) {
                for (int i = 0; i < ids.length(); i++) {
                    String id = ids.optString(i);
                    if (!workId.equals(id)) next.put(id);
                }
            }
            playlist.put("workIds", next);
            bumpRevisionLocked();
            saveStateLocked();
            return buildPublicLibraryLocked();
        }
    }

    private static final class SearchCandidate {
        final String title;
        final String circle;

        SearchCandidate(String title, String circle) {
            this.title = title;
            this.circle = circle == null ? "" : circle;
        }
    }

    private static void addSearchCandidate(List<SearchCandidate> list, Set<String> seen, String title, String circle) {
        if (title == null) return;
        String cleanTitle = title.trim();
        if (cleanTitle.isEmpty()) return;
        String cleanCircle = circle == null ? "" : circle.trim();
        String key = cleanTitle.toLowerCase(Locale.JAPAN) + "\0" + cleanCircle.toLowerCase(Locale.JAPAN);
        if (seen.add(key)) list.add(new SearchCandidate(cleanTitle, cleanCircle));
    }

    private static String extractCodeFromPathAncestors(String folderPath) {
        if (folderPath == null || folderPath.isEmpty()) return null;
        String curr = parentOfPath(folderPath);
        while (!curr.isEmpty()) {
            String code = DlsiteMetadataClient.extractWorkCode(baseNameOfPath(curr));
            if (code != null) return code;
            curr = parentOfPath(curr);
        }
        return null;
    }

    JSONObject syncWorkMetadata(String workId, boolean forceRefresh) throws Exception {
        return syncWorkMetadataInternal(workId, forceRefresh, null);
    }

    private JSONObject syncWorkMetadataInternal(
            String workId,
            boolean forceRefresh,
            java.util.concurrent.atomic.AtomicBoolean fatalHostOut
    ) throws Exception {
        final String snapshotRj;
        final String snapshotManualRj;
        final String snapshotManualTitle;
        final String snapshotTitle;
        final String snapshotCircle;
        final String snapshotFolderName;
        final String snapshotFolderPath;
        final String snapshotStatus;
        final String locale;

        synchronized (stateLock) {
            JSONObject work = findWorkLocked(workId);
            if (work == null) throw new IllegalArgumentException("未找到作品");
            snapshotRj = work.isNull("rjId") ? "" : work.optString("rjId", "");
            snapshotManualRj = work.optString("manualRjId", "");
            snapshotManualTitle = work.optString("manualTitle", "");
            snapshotTitle = work.optString("title", "");
            snapshotCircle = work.optString("circle", "");
            snapshotFolderName = work.optString("folderName", "");
            snapshotFolderPath = work.optString("folderPath", "");
            snapshotStatus = work.optString("metadataStatus", "local");
            locale = getSettings().optString("scraperLocale", "zh_cn");
        }

        String code;
        if (!snapshotManualRj.isEmpty()) {
            code = DlsiteMetadataClient.extractWorkCode(snapshotManualRj);
        } else {
            code = DlsiteMetadataClient.extractWorkCode(snapshotRj);
            if (code == null) code = DlsiteMetadataClient.extractWorkCode(snapshotFolderName);
            if (code == null) code = extractCodeFromPathAncestors(snapshotFolderPath);
            if (code == null) code = DlsiteMetadataClient.extractWorkCode(snapshotTitle);
        }

        Exception searchFailure = null;
        if (code == null) {
            List<SearchCandidate> candidates = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            if (!snapshotManualTitle.isEmpty()) {
                addSearchCandidate(candidates, seen, snapshotManualTitle, snapshotCircle);
            }
            if (!snapshotFolderName.isEmpty()) {
                ParsedFolderName pf = parseFolderName(snapshotFolderName);
                String folderCircle = !pf.circle.isEmpty() ? pf.circle : snapshotCircle;
                addSearchCandidate(candidates, seen, pf.title, folderCircle);
            }
            if (!snapshotTitle.isEmpty()) {
                ParsedFolderName pt = parseFolderName(snapshotTitle);
                String titleCircle = !pt.circle.isEmpty() ? pt.circle : snapshotCircle;
                addSearchCandidate(candidates, seen, pt.title, titleCircle);
                addSearchCandidate(candidates, seen, snapshotTitle, snapshotCircle);
            }
            if (!snapshotFolderPath.isEmpty()) {
                String curr = parentOfPath(snapshotFolderPath);
                while (!curr.isEmpty()) {
                    String seg = baseNameOfPath(curr);
                    if (!seg.isEmpty() && !FORMAT_ONLY_RE.matcher(seg.trim()).matches()) {
                        ParsedFolderName pp = parseFolderName(seg);
                        addSearchCandidate(candidates, seen, pp.title, pp.circle);
                    }
                    curr = parentOfPath(curr);
                }
            }

            for (int i = 0; i < candidates.size() && i < 4; i++) {
                SearchCandidate candidate = candidates.get(i);
                try {
                    code = dlsite.searchUniqueWorkCodeByTitle(candidate.title, candidate.circle, locale);
                    if (code != null) break;
                } catch (Exception failure) {
                    searchFailure = failure;
                    if (DlsiteMetadataClient.isFatalHostFailure(failure)
                            || (failure instanceof DlsiteMetadataClient.HttpStatusException
                            && ((DlsiteMetadataClient.HttpStatusException) failure).statusCode == 403)) {
                        break;
                    }
                }
            }
        }
        if (code == null) {
            synchronized (stateLock) {
                JSONObject work = findWorkLocked(workId);
                if (work != null) {
                    if (searchFailure != null) {
                        if (fatalHostOut != null && DlsiteMetadataClient.isFatalHostFailure(searchFailure)) {
                            fatalHostOut.set(true);
                        }
                        work.put("metadataStatus", "failed");
                        String msg = DlsiteMetadataClient.describeFailure(searchFailure);
                        work.put("metadataError", msg != null && !msg.isEmpty() ? msg : "DLsite 搜索请求失败");
                    } else {
                        work.put("metadataStatus", "missing");
                        work.put("metadataError", "未能从名称或编号匹配到唯一的 DLsite 作品");
                    }
                    bumpRevisionLocked();
                    saveStateLocked();
                    return sanitizeWork(work);
                }
            }
            throw new IllegalArgumentException("未找到作品");
        }

        boolean allowCache = !forceRefresh && !"synced".equals(snapshotStatus);
        JSONObject info;
        try {
            info = dlsite.lookupById(code, locale, allowCache);
        } catch (Exception failure) {
            if (fatalHostOut != null && DlsiteMetadataClient.isFatalHostFailure(failure)) {
                fatalHostOut.set(true);
            }
            synchronized (stateLock) {
                JSONObject work = findWorkLocked(workId);
                if (work != null) {
                    work.put("metadataStatus", "failed");
                    String msg = DlsiteMetadataClient.describeFailure(failure);
                    work.put("metadataError", msg != null && !msg.isEmpty() ? msg : "DLsite 请求失败");
                    bumpRevisionLocked();
                    saveStateLocked();
                    return sanitizeWork(work);
                }
            }
            throw failure;
        }

        String downloadedCoverFile = null;
        String coverUrl = DlsiteMetadataClient.optCleanString(info, "coverUrl");
        boolean hasCustomCoverSnapshot;
        boolean coverWriteTracked = false;
        synchronized (stateLock) {
            JSONObject w = findWorkLocked(workId);
            hasCustomCoverSnapshot = w != null && DlsiteMetadataClient.optCleanString(w, "coverCacheFile").startsWith("custom_");
            if (!coverUrl.isEmpty() && !hasCustomCoverSnapshot) {
                inflightCoverWrites++;
                coverWriteTracked = true;
            }
        }
        try {
            if (coverWriteTracked) {
                try {
                    downloadedCoverFile = dlsite.downloadCover(coverUrl, coverDir, "dl_" + workId + "_" + code);
                } catch (Exception ignored) {
                    // Non-fatal: keep metadata even if cover download fails.
                }
            }

            synchronized (stateLock) {
                JSONObject work = findWorkLocked(workId);
                if (work == null) {
                    deleteSafeCoverFile(downloadedCoverFile);
                    throw new IllegalArgumentException("未找到作品");
                }
                // Concurrent user edit guard: if user changed manualRjId while network call ran, discard stale metadata.
                String latestManualRj = DlsiteMetadataClient.optCleanString(work, "manualRjId");
                if (!latestManualRj.equals(snapshotManualRj)) {
                    deleteSafeCoverFile(downloadedCoverFile);
                    return sanitizeWork(work);
                }
                String existingCover = DlsiteMetadataClient.optCleanString(work, "coverCacheFile");
                boolean keepCustomCover = existingCover.startsWith("custom_");

                work.put("rjId", code);
                String latestManualTitle = DlsiteMetadataClient.optCleanString(work, "manualTitle");
                if (latestManualTitle.isEmpty() && latestManualTitle.equals(snapshotManualTitle)) {
                    String infoTitle = DlsiteMetadataClient.optCleanString(info, "title");
                    if (!infoTitle.isEmpty()) work.put("title", infoTitle);
                }
                String infoCircle = DlsiteMetadataClient.optCleanString(info, "circle");
                if (!infoCircle.isEmpty()) work.put("circle", infoCircle);
                String infoMakerId = DlsiteMetadataClient.optCleanString(info, "makerId");
                if (!infoMakerId.isEmpty()) work.put("makerId", infoMakerId);
                String infoSeriesId = DlsiteMetadataClient.optCleanString(info, "seriesId");
                if (!infoSeriesId.isEmpty()) work.put("seriesId", infoSeriesId);
                String infoSeriesName = DlsiteMetadataClient.optCleanString(info, "seriesName");
                if (!infoSeriesName.isEmpty()) work.put("seriesName", infoSeriesName);
                String infoReleaseDate = DlsiteMetadataClient.optCleanString(info, "releaseDate");
                if (!infoReleaseDate.isEmpty()) work.put("releaseDate", infoReleaseDate);
                String infoAgeCategory = DlsiteMetadataClient.optCleanString(info, "ageCategory");
                if (!infoAgeCategory.isEmpty()) work.put("ageCategory", infoAgeCategory);
                String infoDescription = DlsiteMetadataClient.optCleanString(info, "description");
                if (!infoDescription.isEmpty()) work.put("description", infoDescription);
                JSONArray cvs = info.optJSONArray("cvs");
                if (cvs != null && cvs.length() > 0) work.put("cvs", cvs);
                JSONArray tags = info.optJSONArray("tags");
                if (tags != null && tags.length() > 0) work.put("tags", tags);
                if (!keepCustomCover && downloadedCoverFile != null && !downloadedCoverFile.isEmpty()) {
                    if (!existingCover.isEmpty() && !existingCover.equals(downloadedCoverFile)) {
                        deleteSafeCoverFile(existingCover);
                    }
                    work.put("coverCacheFile", downloadedCoverFile);
                } else if (keepCustomCover && downloadedCoverFile != null && !downloadedCoverFile.isEmpty()) {
                    deleteSafeCoverFile(downloadedCoverFile);
                }
                work.put("metadataStatus", "synced");
                work.put("metadataError", "");
                bumpRevisionLocked();
                saveStateLocked();
                return sanitizeWork(work);
            }
        } finally {
            if (coverWriteTracked) {
                synchronized (stateLock) {
                    inflightCoverWrites = Math.max(0, inflightCoverWrites - 1);
                }
            }
        }
    }

    JSONObject batchSyncMetadata(List<String> requestedIds, boolean forceRefresh, BatchProgressListener listener) throws Exception {
        List<String> targetIds = new ArrayList<>();
        int sleepMs;
        synchronized (stateLock) {
            sleepMs = getSettings().optInt("scraperSleepIntervalMs", 300);
            JSONArray works = state.optJSONArray("works");
            Set<String> filter = requestedIds != null && !requestedIds.isEmpty() ? new HashSet<>(requestedIds) : null;
            if (works != null) {
                for (int i = 0; i < works.length(); i++) {
                    JSONObject w = works.optJSONObject(i);
                    if (w == null) continue;
                    String id = w.optString("id");
                    if (filter != null && !filter.contains(id)) continue;
                    if (filter == null && !forceRefresh && "synced".equals(w.optString("metadataStatus"))) continue;
                    targetIds.add(id);
                }
            }
        }

        int total = targetIds.size();
        int synced = 0;
        int failed = 0;
        int skipped = 0;
        JSONArray failures = new JSONArray();

        String fatalHostError = null;
        for (int i = 0; i < total; i++) {
            String id = targetIds.get(i);
            String title = id;
            synchronized (stateLock) {
                JSONObject w = findWorkLocked(id);
                if (w != null) title = w.optString("title", id);
            }
            if (fatalHostError != null) {
                failed++;
                failures.put(new JSONObject().put("id", id).put("title", title).put("error", fatalHostError));
                if (listener != null) listener.onProgress(i + 1, total, id, title, "failed");
                continue;
            }
            java.util.concurrent.atomic.AtomicBoolean fatalFlag = new java.util.concurrent.atomic.AtomicBoolean(false);
            try {
                JSONObject updated = syncWorkMetadataInternal(id, forceRefresh, fatalFlag);
                String st = updated.optString("metadataStatus", "local");
                if ("synced".equals(st)) {
                    synced++;
                } else if ("missing".equals(st)) {
                    skipped++;
                    String errText = updated.optString("metadataError", "").trim();
                    if (errText.isEmpty()) errText = "未能从名称或编号匹配到唯一的 DLsite 作品";
                    failures.put(new JSONObject().put("id", id).put("title", title).put("error", errText));
                } else {
                    failed++;
                    String errText = updated.optString("metadataError", "").trim();
                    if (errText.isEmpty()) errText = "DLsite 请求失败";
                    failures.put(new JSONObject().put("id", id).put("title", title).put("error", errText));
                    if (fatalFlag.get()) fatalHostError = errText;
                }
                if (listener != null) listener.onProgress(i + 1, total, id, updated.optString("title", title), st);
            } catch (Exception err) {
                failed++;
                String errText = DlsiteMetadataClient.describeFailure(err);
                failures.put(new JSONObject().put("id", id).put("title", title).put("error", errText));
                if (DlsiteMetadataClient.isFatalHostFailure(err)) fatalHostError = errText;
                if (listener != null) listener.onProgress(i + 1, total, id, title, "failed");
            }
            if (fatalHostError == null && i + 1 < total && sleepMs > 0) {
                try { Thread.sleep(sleepMs); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
        }

        JSONObject lib = getLibrary();
        return new JSONObject()
                .put("total", total)
                .put("synced", synced)
                .put("failed", failed)
                .put("skipped", skipped)
                .put("failures", failures)
                .put("library", lib);
    }

    // ---- SAF Scanning & Grouping ----

    private static final class ScannedFile {
        final String relPath;
        final String parentRel;
        final String name;
        final String type;
        final String extension;
        final String uri;
        final String mime;
        final long size;
        final long mtime;

        ScannedFile(String relPath, String parentRel, String name, String type, String extension,
                    String uri, String mime, long size, long mtime) {
            this.relPath = relPath;
            this.parentRel = parentRel;
            this.name = name;
            this.type = type;
            this.extension = extension;
            this.uri = uri;
            this.mime = mime;
            this.size = size;
            this.mtime = mtime;
        }
    }

    private List<JSONObject> scanTree(String rootId, Uri treeUri, String rootName) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);

        // Traverse tree iteratively storing files grouped by relative directory path.
        Map<String, List<ScannedFile>> filesByDir = new LinkedHashMap<>();
        Map<String, Long> dirMtimes = new HashMap<>();
        Map<String, String> dirDocIds = new HashMap<>();
        List<String[]> queue = new ArrayList<>();
        Set<String> visitedDocIds = new HashSet<>();
        visitedDocIds.add(rootDocId);
        queue.add(new String[] { rootDocId, "" });
        dirMtimes.put("", System.currentTimeMillis());
        dirDocIds.put("", rootDocId);

        String[] projection = {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };

        for (int qIdx = 0; qIdx < queue.size(); qIdx++) {
            String[] pair = queue.get(qIdx);
            String parentDocId = pair[0];
            String relDir = pair[1];
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
            try (Cursor cursor = resolver.query(childrenUri, projection, null, null, null)) {
                if (cursor == null) {
                    throw new IOException(qIdx == 0 ? "无法读取所选文件夹内容" : ("无法读取子目录内容：" + relDir));
                }
                int idCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
                int nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                int mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                int sizeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
                int timeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);

                while (cursor.moveToNext()) {
                    String docId = idCol >= 0 ? cursor.getString(idCol) : null;
                    String name = nameCol >= 0 ? cursor.getString(nameCol) : null;
                    String mime = mimeCol >= 0 ? cursor.getString(mimeCol) : "";
                    long size = sizeCol >= 0 && !cursor.isNull(sizeCol) ? cursor.getLong(sizeCol) : 0L;
                    long mtime = timeCol >= 0 && !cursor.isNull(timeCol) ? cursor.getLong(timeCol) : 0L;
                    if (docId == null || name == null || name.isEmpty()) continue;
                    if (name.startsWith(".") || IGNORED_NAMES.contains(name.toLowerCase(Locale.ROOT))
                            || FOLDER_ICON_RE.matcher(name).matches()) {
                        continue;
                    }
                    String relPath = relDir.isEmpty() ? name : (relDir + "/" + name);
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                        if (depthOf(relPath) <= 24 && visitedDocIds.add(docId)) {
                            queue.add(new String[] { docId, relPath });
                            dirMtimes.put(relPath, mtime);
                            dirDocIds.put(relPath, docId);
                        }
                    } else {
                        String ext = extensionOf(name);
                        Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                        String type = classifyExtension(ext, resolver, docUri);
                        List<ScannedFile> bucket = filesByDir.get(relDir);
                        if (bucket == null) {
                            bucket = new ArrayList<>();
                            filesByDir.put(relDir, bucket);
                        }
                        bucket.add(new ScannedFile(relPath, relDir, name, type, ext, docUri.toString(), mime != null ? mime : "", size, mtime));
                    }
                }
            } catch (Exception err) {
                throw err;
            }
        }

        // Determine candidate work folders (any folder directly containing audio or video).
        Set<String> candidateWorkDirs = new LinkedHashSet<>();
        for (Map.Entry<String, List<ScannedFile>> entry : filesByDir.entrySet()) {
            for (ScannedFile file : entry.getValue()) {
                if ("audio".equals(file.type) || "video".equals(file.type)) {
                    candidateWorkDirs.add(entry.getKey());
                    break;
                }
            }
        }

        // Collapse pure-format or sibling-format subfolders (e.g. WAV / MP3) into parent work folder.
        Map<String, String> collapsedToParent = new HashMap<>();
        List<String> sortedCandidates = new ArrayList<>(candidateWorkDirs);
        Collections.sort(sortedCandidates, new Comparator<String>() {
            @Override public int compare(String a, String b) {
                return Integer.compare(depthOf(a), depthOf(b));
            }
        });

        // If root itself has no direct media, check if all top-level candidate subdirs are pure format folders (e.g. WAV/ + MP3/).
        if (!candidateWorkDirs.isEmpty() && !candidateWorkDirs.contains("")) {
            boolean allDirectFormatSubdirs = true;
            for (String dir : candidateWorkDirs) {
                if (depthOf(dir) != 1 || DlsiteMetadataClient.extractWorkCode(baseNameOfPath(dir)) != null
                        || !FORMAT_ONLY_RE.matcher(baseNameOfPath(dir).trim()).matches()) {
                    allDirectFormatSubdirs = false;
                    break;
                }
            }
            if (allDirectFormatSubdirs) {
                for (String dir : new ArrayList<>(candidateWorkDirs)) {
                    collapsedToParent.put(dir, "");
                }
                candidateWorkDirs.add("");
            }
        }

        boolean collapseChanged = true;
        int collapsePass = 0;
        while (collapseChanged && collapsePass++ < 4) {
            collapseChanged = false;
            List<String> passCandidates = new ArrayList<>(candidateWorkDirs);
            Collections.sort(passCandidates, new Comparator<String>() {
                @Override public int compare(String a, String b) {
                    return Integer.compare(depthOf(a), depthOf(b));
                }
            });
            for (String dir : passCandidates) {
                if (dir.isEmpty() || collapsedToParent.containsKey(dir)) continue;
                String folderName = baseNameOfPath(dir);
                String parentDir = parentOfPath(dir);
                if (DlsiteMetadataClient.extractWorkCode(folderName) != null) continue;

                String numberedAncestor = findNumberedAncestor(dir);
                if (numberedAncestor != null) {
                    collapsedToParent.put(dir, numberedAncestor);
                    candidateWorkDirs.add(numberedAncestor);
                    collapseChanged = true;
                    continue;
                }

                boolean isFormatFolder = FORMAT_ONLY_RE.matcher(folderName.trim()).matches();
                if (isFormatFolder && !parentDir.isEmpty()) {
                    String owner = resolveCollapsedOwner(parentDir, collapsedToParent);
                    collapsedToParent.put(dir, owner);
                    candidateWorkDirs.add(owner);
                    collapseChanged = true;
                    continue;
                }
                if (isFormatFolder && candidateWorkDirs.contains("")) {
                    collapsedToParent.put(dir, "");
                    collapseChanged = true;
                }
            }
        }
        // Normalize chained collapse pointers (e.g. CD1/WAV -> CD1 -> MyWork).
        for (Map.Entry<String, String> entry : new ArrayList<>(collapsedToParent.entrySet())) {
            entry.setValue(resolveCollapsedOwner(entry.getValue(), collapsedToParent));
        }

        Set<String> finalWorkDirs = new LinkedHashSet<>();
        for (String dir : candidateWorkDirs) {
            if (!collapsedToParent.containsKey(dir)) finalWorkDirs.add(dir);
        }

        // Assign every scanned file to its closest owning work folder (or keep nested non-work asset folders).
        Map<String, List<ScannedFile>> workFiles = new LinkedHashMap<>();
        for (String wd : finalWorkDirs) workFiles.put(wd, new ArrayList<>());

        List<String> allDirs = new ArrayList<>(filesByDir.keySet());
        for (String dir : allDirs) {
            String owner = findOwningWorkDir(dir, finalWorkDirs, collapsedToParent);
            if (owner != null) {
                workFiles.get(owner).addAll(filesByDir.get(dir));
            }
        }

        String nowIso = isoNow();
        List<JSONObject> builtWorks = new ArrayList<>();
        for (Map.Entry<String, List<ScannedFile>> entry : workFiles.entrySet()) {
            String workDir = entry.getKey();
            List<ScannedFile> files = entry.getValue();
            if (files.isEmpty()) continue;

            Collections.sort(files, new Comparator<ScannedFile>() {
                @Override public int compare(ScannedFile a, ScannedFile b) {
                    return naturalCompare(a.relPath, b.relPath);
                }
            });

            String folderDisplayName = workDir.isEmpty() ? rootName : baseNameOfPath(workDir);
            String workId = sha256Hex(treeUri.toString() + "|" + workDir).substring(0, 16);
            ParsedFolderName parsedName = parseFolderName(folderDisplayName);

            int audioCount = 0;
            int videoCount = 0;
            Set<String> formatSet = new LinkedHashSet<>();
            long latestMtime = dirMtimes.containsKey(workDir) ? dirMtimes.get(workDir) : 0L;
            JSONArray jsonEntries = new JSONArray();
            List<JSONObject> imageEntries = new ArrayList<>();
            Set<String> recordedSubfolders = new LinkedHashSet<>();

            for (ScannedFile file : files) {
                String relToWork = workDir.isEmpty()
                        ? file.relPath
                        : (file.relPath.startsWith(workDir + "/") ? file.relPath.substring(workDir.length() + 1) : file.name);
                String parentRel = parentOfPath(relToWork);
                collectSubfolders(parentRel, recordedSubfolders);

                if (file.mtime > latestMtime) latestMtime = file.mtime;
                if ("audio".equals(file.type)) {
                    audioCount++;
                    formatSet.add(file.extension.startsWith(".") ? file.extension.substring(1).toUpperCase(Locale.ROOT) : "");
                } else if ("video".equals(file.type)) {
                    videoCount++;
                    formatSet.add(file.extension.startsWith(".") ? file.extension.substring(1).toUpperCase(Locale.ROOT) : "");
                }

                String entryId = sha256Hex(workId + "|" + relToWork).substring(0, 16);
                JSONObject eObj = new JSONObject()
                        .put("id", entryId)
                        .put("path", relToWork)
                        .put("name", file.name)
                        .put("parent", parentRel)
                        .put("type", file.type)
                        .put("size", file.size)
                        .put("extension", file.extension)
                        .put("mtime", file.mtime)
                        .put("_uri", file.uri)
                        .put("_mime", file.mime);
                jsonEntries.put(eObj);
                if ("image".equals(file.type)) imageEntries.add(eObj);
            }

            if (audioCount == 0 && videoCount == 0) continue;

            List<String> sortedFolders = new ArrayList<>(recordedSubfolders);
            Collections.sort(sortedFolders, LocalLibraryStore::naturalCompare);
            JSONArray folderAndFileEntries = new JSONArray();
            for (String sf : sortedFolders) {
                folderAndFileEntries.put(new JSONObject()
                        .put("id", "dir_" + sha256Hex(workId + "|" + sf).substring(0, 12))
                        .put("path", sf)
                        .put("name", baseNameOfPath(sf))
                        .put("parent", parentOfPath(sf))
                        .put("type", "folder")
                        .put("size", 0)
                        .put("extension", ""));
            }
            for (int i = 0; i < jsonEntries.length(); i++) {
                folderAndFileEntries.put(jsonEntries.getJSONObject(i));
            }

            String coverEntryId = chooseCoverEntryId(imageEntries);
            String modIso = latestMtime > 0 ? isoFromMs(latestMtime) : nowIso;

            String workDocId = dirDocIds.get(workDir);
            String workDocUri = (!workDir.isEmpty() && workDocId != null && !workDocId.isEmpty() && !workDocId.equals(rootDocId))
                    ? DocumentsContract.buildDocumentUriUsingTree(treeUri, workDocId).toString()
                    : "";

            JSONObject workObj = new JSONObject()
                    .put("id", workId)
                    .put("rootId", rootId)
                    .put("folderPath", workDir)
                    .put("folderName", folderDisplayName)
                    .put("_workDocUri", workDocUri)
                    .put("title", parsedName.title)
                    .put("manualTitle", "")
                    .put("rjId", parsedName.rjId == null ? JSONObject.NULL : parsedName.rjId)
                    .put("manualRjId", "")
                    .put("circle", parsedName.circle)
                    .put("cvs", new JSONArray(parsedName.cvs))
                    .put("tags", new JSONArray(parsedName.tags))
                    .put("description", "")
                    .put("makerId", "")
                    .put("seriesId", "")
                    .put("seriesName", "")
                    .put("releaseDate", "")
                    .put("ageCategory", "")
                    .put("coverEntryId", coverEntryId == null ? "" : coverEntryId)
                    .put("coverCacheFile", "")
                    .put("audioCount", audioCount)
                    .put("videoCount", videoCount)
                    .put("formats", new JSONArray(formatSet))
                    .put("addedAt", nowIso)
                    .put("modifiedAt", modIso)
                    .put("lastPlayedAt", JSONObject.NULL)
                    .put("favorite", false)
                    .put("metadataStatus", "local")
                    .put("metadataError", "")
                    .put("entries", folderAndFileEntries);
            builtWorks.add(workObj);
        }
        return builtWorks;
    }

    static boolean isTruncatedLegacyWorkCode(String oldRj, String scannedRj) {
        if (oldRj == null || scannedRj == null) return false;
        String normOld = oldRj.trim().toUpperCase(Locale.ROOT);
        String normScanned = scannedRj.trim().toUpperCase(Locale.ROOT);
        return normOld.length() == 8
                && normScanned.length() > 8
                && DlsiteMetadataClient.isStrictWorkCode(normOld)
                && DlsiteMetadataClient.isStrictWorkCode(normScanned)
                && normScanned.startsWith(normOld);
    }

    private JSONObject mergeScannedWork(JSONObject scanned, JSONObject old) throws Exception {
        return mergeScannedWork(scanned, old, coverDir);
    }

    private static boolean isValidCoverCacheFile(File coverDir, String fileName) {
        if (coverDir == null || fileName == null) return false;
        String trimmed = fileName.trim();
        if (trimmed.isEmpty() || ".".equals(trimmed) || "..".equals(trimmed)
                || trimmed.contains("/") || trimmed.contains("\\") || trimmed.contains("\0")) {
            return false;
        }
        try {
            File target = new File(coverDir, trimmed);
            String dirPrefix = coverDir.getCanonicalPath() + File.separator;
            return target.isFile() && target.length() > 0 && target.getCanonicalPath().startsWith(dirPrefix);
        } catch (Exception ignored) {
            return false;
        }
    }

    static JSONObject mergeScannedWork(JSONObject scanned, JSONObject old, File coverDir) throws Exception {
        if (old == null) return scanned;
        JSONObject merged = new JSONObject(scanned.toString());
        String oldAddedAt = DlsiteMetadataClient.optCleanString(old, "addedAt");
        merged.put("addedAt", oldAddedAt.isEmpty() ? DlsiteMetadataClient.optCleanString(scanned, "addedAt") : oldAddedAt);
        merged.put("favorite", old.optBoolean("favorite", false));
        merged.put("lastPlayedAt", old.isNull("lastPlayedAt") ? JSONObject.NULL : old.opt("lastPlayedAt"));

        String manualTitle = DlsiteMetadataClient.optCleanString(old, "manualTitle");
        String manualRjId = DlsiteMetadataClient.optCleanString(old, "manualRjId");
        merged.put("manualTitle", manualTitle);
        merged.put("manualRjId", manualRjId);

        String oldRj = DlsiteMetadataClient.optCleanString(old, "rjId");
        String scannedRj = DlsiteMetadataClient.optCleanString(scanned, "rjId");
        if (manualRjId.isEmpty() && isTruncatedLegacyWorkCode(oldRj, scannedRj)) {
            merged.put("rjId", scannedRj.trim().toUpperCase(Locale.ROOT));
            if (!manualTitle.isEmpty()) merged.put("title", manualTitle);
            merged.put("metadataStatus", "local");
            merged.put("metadataError", "");
            String coverCacheFile = DlsiteMetadataClient.optCleanString(old, "coverCacheFile");
            if (coverCacheFile.startsWith("custom_") && isValidCoverCacheFile(coverDir, coverCacheFile)) {
                merged.put("coverCacheFile", coverCacheFile);
            } else if (coverCacheFile.startsWith("dl_") && isValidCoverCacheFile(coverDir, coverCacheFile)) {
                new File(coverDir, coverCacheFile).delete();
            }
            return merged;
        }

        if (!manualRjId.isEmpty()) merged.put("rjId", manualRjId);
        else if (!oldRj.isEmpty()) merged.put("rjId", oldRj);

        String status = DlsiteMetadataClient.optCleanString(old, "metadataStatus");
        if (status.isEmpty()) status = "local";
        if (manualRjId.isEmpty() && oldRj.isEmpty() && !scannedRj.isEmpty()
                && ("failed".equals(status) || "missing".equals(status))) {
            merged.put("metadataStatus", "local");
            merged.put("metadataError", "");
        } else {
            merged.put("metadataStatus", status);
            merged.put("metadataError", DlsiteMetadataClient.optCleanString(old, "metadataError"));
        }
        if ("synced".equals(status) || !manualTitle.isEmpty()) {
            String oldTitle = DlsiteMetadataClient.optCleanString(old, "title");
            merged.put("title", !manualTitle.isEmpty() ? manualTitle : (!oldTitle.isEmpty() ? oldTitle : scanned.optString("title")));
        }
        String oldCircle = DlsiteMetadataClient.optCleanString(old, "circle");
        if ("synced".equals(status) || !oldCircle.isEmpty()) {
            if (!oldCircle.isEmpty()) merged.put("circle", oldCircle);
        }
        JSONArray oldCvs = old.optJSONArray("cvs");
        if (oldCvs != null && oldCvs.length() > 0) merged.put("cvs", oldCvs);
        JSONArray oldTags = old.optJSONArray("tags");
        if (oldTags != null && oldTags.length() > 0) merged.put("tags", oldTags);
        String oldDesc = DlsiteMetadataClient.optCleanString(old, "description");
        if (!oldDesc.isEmpty()) merged.put("description", oldDesc);
        String oldMakerId = DlsiteMetadataClient.optCleanString(old, "makerId");
        if (!oldMakerId.isEmpty()) merged.put("makerId", oldMakerId);
        String oldSeriesId = DlsiteMetadataClient.optCleanString(old, "seriesId");
        if (!oldSeriesId.isEmpty()) merged.put("seriesId", oldSeriesId);
        String oldSeriesName = DlsiteMetadataClient.optCleanString(old, "seriesName");
        if (!oldSeriesName.isEmpty()) merged.put("seriesName", oldSeriesName);
        String oldReleaseDate = DlsiteMetadataClient.optCleanString(old, "releaseDate");
        if (!oldReleaseDate.isEmpty()) merged.put("releaseDate", oldReleaseDate);
        String oldAgeCat = DlsiteMetadataClient.optCleanString(old, "ageCategory");
        if (!oldAgeCat.isEmpty()) merged.put("ageCategory", oldAgeCat);

        String coverCacheFile = DlsiteMetadataClient.optCleanString(old, "coverCacheFile");
        if (isValidCoverCacheFile(coverDir, coverCacheFile)) {
            merged.put("coverCacheFile", coverCacheFile);
        }
        return merged;
    }

    private static String resolveCollapsedOwner(String dir, Map<String, String> collapsed) {
        String curr = dir;
        int guard = 0;
        while (collapsed.containsKey(curr) && guard++ < 16) {
            curr = collapsed.get(curr);
        }
        return curr;
    }

    private static String findOwningWorkDir(String fileDir, Set<String> finalWorkDirs, Map<String, String> collapsedToParent) {
        String curr = fileDir;
        if (collapsedToParent.containsKey(curr)) return collapsedToParent.get(curr);
        while (true) {
            if (finalWorkDirs.contains(curr)) return curr;
            if (curr.isEmpty()) return null;
            curr = parentOfPath(curr);
        }
    }

    private static void collectSubfolders(String parentRel, Set<String> out) {
        if (parentRel == null || parentRel.isEmpty()) return;
        String curr = parentRel;
        while (!curr.isEmpty()) {
            out.add(curr);
            curr = parentOfPath(curr);
        }
    }

    private static String chooseCoverEntryId(List<JSONObject> images) {
        if (images.isEmpty()) return null;
        String namedRoot = null;
        String anyRoot = null;
        String namedDeep = null;
        for (JSONObject img : images) {
            String name = img.optString("name", "");
            String parent = img.optString("parent", "");
            boolean isRoot = parent.isEmpty();
            boolean isNamed = COVER_NAME_RE.matcher(name).matches();
            if (isRoot && isNamed && namedRoot == null) namedRoot = img.optString("id");
            else if (isRoot && anyRoot == null) anyRoot = img.optString("id");
            else if (!isRoot && isNamed && namedDeep == null) namedDeep = img.optString("id");
        }
        if (namedRoot != null) return namedRoot;
        if (anyRoot != null) return anyRoot;
        if (namedDeep != null) return namedDeep;
        return images.get(0).optString("id");
    }

    static final class ParsedFolderName {
        String title;
        String rjId;
        String circle = "";
        final List<String> cvs = new ArrayList<>();
        final List<String> tags = new ArrayList<>();
    }

    static String findNumberedAncestor(String relDir) {
        if (relDir == null || relDir.isEmpty()) return null;
        String[] parts = relDir.split("/");
        StringBuilder acc = new StringBuilder();
        for (int i = 0; i < parts.length - 1; i++) {
            String part = parts[i];
            if (acc.length() > 0) acc.append('/');
            acc.append(part);
            if (DlsiteMetadataClient.extractWorkCode(part) != null) {
                return acc.toString();
            }
        }
        return null;
    }

    private static String stripLeadingAgePrefixes(String input) {
        String s = input == null ? "" : input.trim();
        for (int guard = 0; guard < 6; guard++) {
            Matcher m = AGE_PREFIX_RE.matcher(s);
            if (!m.find() || m.start() != 0) break;
            s = s.substring(m.end()).trim();
        }
        return s;
    }

    static ParsedFolderName parseFolderName(String folderName) {
        ParsedFolderName res = new ParsedFolderName();
        res.rjId = DlsiteMetadataClient.extractWorkCode(folderName);
        String work = folderName == null ? "" : folderName.trim();

        Matcher cvMatcher = CV_SUFFIX_RE.matcher(work);
        StringBuffer strippedCv = new StringBuffer();
        while (cvMatcher.find()) {
            String rawCv = null;
            for (int g = 1; g <= 4; g++) {
                if (cvMatcher.group(g) != null) {
                    rawCv = cvMatcher.group(g);
                    break;
                }
            }
            if (rawCv != null) {
                for (String token : rawCv.split("[,/／、，&＆\\s]+")) {
                    String c = token.trim();
                    if (!c.isEmpty() && !res.cvs.contains(c)) res.cvs.add(c);
                }
            }
            cvMatcher.appendReplacement(strippedCv, " ");
        }
        cvMatcher.appendTail(strippedCv);
        work = stripLeadingAgePrefixes(strippedCv.toString());

        Matcher bracketedCode = BRACKETED_CODE_RE.matcher(work);
        if (bracketedCode.find()) {
            String prefix = stripLeadingAgePrefixes(work.substring(0, bracketedCode.start()));
            String suffix = work.substring(bracketedCode.end()).trim();
            Matcher circleBlock = CIRCLE_BLOCK_ONLY_RE.matcher(prefix);
            if (prefix.isEmpty()) {
                work = suffix;
            } else if (circleBlock.matches()) {
                String extracted = circleBlock.group(1) != null ? circleBlock.group(1) : circleBlock.group(2);
                res.circle = extracted == null ? "" : extracted.trim();
                work = suffix;
            } else {
                work = (work.substring(0, bracketedCode.start()) + " " + suffix).trim();
            }
        } else {
            work = CODE_TAG_STRIP_RE.matcher(work).replaceAll(" ").trim();
        }

        work = stripLeadingAgePrefixes(work);
        if (res.circle.isEmpty()) {
            Matcher circleMatcher = CIRCLE_PREFIX_RE.matcher(work);
            if (circleMatcher.matches()) {
                res.circle = circleMatcher.group(1).trim();
                work = circleMatcher.group(2).trim();
            }
        }
        work = EDGE_TRIM_RE.matcher(work).replaceAll("").trim();
        if (work.isEmpty()) {
            res.title = res.rjId != null ? res.rjId : (folderName == null || folderName.isEmpty() ? "未命名作品" : folderName);
        } else {
            res.title = work;
        }
        return res;
    }

    // ---- JSON Building & Helpers ----

    private JSONObject buildPublicLibraryLocked() throws Exception {
        JSONArray publicWorks = new JSONArray();
        JSONArray works = state.optJSONArray("works");
        if (works != null) {
            for (int i = 0; i < works.length(); i++) {
                JSONObject w = works.optJSONObject(i);
                if (w != null) publicWorks.put(sanitizeWork(w));
            }
        }
        JSONArray playlists = ensurePlaylistsLocked();
        JSONArray ignoredWorks = ensureIgnoredWorksLocked();
        JSONArray publicIgnored = new JSONArray();
        for (int i = 0; i < ignoredWorks.length(); i++) {
            JSONObject item = ignoredWorks.optJSONObject(i);
            if (item != null) publicIgnored.put(sanitizeIgnoredWorkLocked(item));
        }
        JSONArray roots = state.optJSONArray("roots");
        JSONArray publicRoots = new JSONArray();
        if (roots != null) {
            for (int i = 0; i < roots.length(); i++) {
                JSONObject r = roots.optJSONObject(i);
                if (r == null) continue;
                JSONObject copy = new JSONObject(r.toString());
                String treeStr = copy.optString("treeUri", "");
                copy.put("canWrite", context != null && !treeStr.isEmpty() && hasWritePermission(Uri.parse(treeStr)));
                publicRoots.put(copy);
            }
        }

        return new JSONObject()
                .put("revision", state.optLong("revision", 1L))
                .put("works", publicWorks)
                .put("playlists", new JSONArray(playlists.toString()))
                .put("roots", publicRoots)
                .put("ignoredWorks", publicIgnored);
    }

    private JSONObject findIgnoredWorkLocked(String workId) {
        JSONArray ignored = state.optJSONArray("ignoredWorks");
        if (ignored == null || workId == null) return null;
        for (int i = 0; i < ignored.length(); i++) {
            JSONObject w = ignored.optJSONObject(i);
            if (w != null && workId.equals(w.optString("id"))) return w;
        }
        return null;
    }

    private JSONObject buildIgnoredWorkSnapshotLocked(JSONObject work, String removedAt) throws Exception {
        String wid = work.optString("id", "");
        String rj = work.isNull("rjId") ? "" : work.optString("rjId", "").trim();
        String coverEntryId = work.optString("coverEntryId", "");
        String coverUri = "";
        long coverMtime = 0L;
        long coverSize = 0L;
        if (!coverEntryId.isEmpty()) {
            JSONObject entry = findEntryInWorkLocked(work, coverEntryId);
            if (entry != null) {
                coverUri = entry.optString("_uri", "");
                coverMtime = entry.optLong("mtime", 0L);
                coverSize = entry.optLong("size", 0L);
            }
        }
        return new JSONObject()
                .put("id", wid)
                .put("rootId", work.optString("rootId", ""))
                .put("folderPath", work.optString("folderPath", ""))
                .put("title", work.optString("title", "未命名作品"))
                .put("rjId", rj.isEmpty() ? JSONObject.NULL : rj)
                .put("circle", work.optString("circle", ""))
                .put("cvs", work.optJSONArray("cvs") != null ? work.optJSONArray("cvs") : new JSONArray())
                .put("tags", work.optJSONArray("tags") != null ? work.optJSONArray("tags") : new JSONArray())
                .put("formats", work.optJSONArray("formats") != null ? work.optJSONArray("formats") : new JSONArray())
                .put("audioCount", work.optInt("audioCount", 0))
                .put("videoCount", work.optInt("videoCount", 0))
                .put("releaseDate", work.optString("releaseDate", ""))
                .put("coverCacheFile", work.optString("coverCacheFile", ""))
                .put("coverEntryId", coverEntryId)
                .put("_coverUri", coverUri)
                .put("_coverMtime", coverMtime)
                .put("_coverSize", coverSize)
                .put("removedAt", removedAt);
    }

    private void refreshIgnoredSnapshotLocked(JSONObject target, JSONObject scanned) throws Exception {
        if (target.optString("folderPath", "").isEmpty()) {
            target.put("folderPath", scanned.optString("folderPath", ""));
        }
        if (target.optString("circle", "").isEmpty() && !scanned.optString("circle", "").isEmpty()) {
            target.put("circle", scanned.optString("circle", ""));
        }
        JSONArray existingCvs = target.optJSONArray("cvs");
        JSONArray scannedCvs = scanned.optJSONArray("cvs");
        if ((existingCvs == null || existingCvs.length() == 0) && scannedCvs != null && scannedCvs.length() > 0) {
            target.put("cvs", scannedCvs);
        }
        target.put("audioCount", scanned.optInt("audioCount", 0));
        target.put("videoCount", scanned.optInt("videoCount", 0));
        target.put("formats", scanned.optJSONArray("formats") != null ? scanned.optJSONArray("formats") : new JSONArray());
        String coverEntryId = scanned.optString("coverEntryId", "");
        if (!coverEntryId.isEmpty()) {
            JSONObject entry = findEntryInWorkLocked(scanned, coverEntryId);
            if (entry != null) {
                target.put("coverEntryId", coverEntryId);
                target.put("_coverUri", entry.optString("_uri", ""));
                target.put("_coverMtime", entry.optLong("mtime", 0L));
                target.put("_coverSize", entry.optLong("size", 0L));
            }
        }
    }

    private JSONObject sanitizeIgnoredWorkLocked(JSONObject item) throws Exception {
        String id = item.optString("id", "");
        boolean hasCached = false;
        String cache = item.optString("coverCacheFile", "");
        if (!cache.isEmpty() && coverDir != null && new File(coverDir, new File(cache).getName()).exists()) {
            hasCached = true;
        }
        boolean hasLocalCover = !item.optString("_coverUri", "").isEmpty() && !item.optString("coverEntryId", "").isEmpty();
        boolean hasCover = hasCached || hasLocalCover;
        return new JSONObject()
                .put("id", id)
                .put("rootId", item.optString("rootId", ""))
                .put("title", item.optString("title", "未命名作品"))
                .put("rjId", item.isNull("rjId") || item.optString("rjId", "").isEmpty() ? JSONObject.NULL : item.optString("rjId"))
                .put("circle", item.optString("circle", ""))
                .put("cvs", item.optJSONArray("cvs") != null ? item.optJSONArray("cvs") : new JSONArray())
                .put("tags", item.optJSONArray("tags") != null ? item.optJSONArray("tags") : new JSONArray())
                .put("formats", item.optJSONArray("formats") != null ? item.optJSONArray("formats") : new JSONArray())
                .put("audioCount", item.optInt("audioCount", 0))
                .put("videoCount", item.optInt("videoCount", 0))
                .put("releaseDate", item.optString("releaseDate", ""))
                .put("coverUrl", hasCover ? ("local://cover/" + id) : JSONObject.NULL)
                .put("removedAt", item.optString("removedAt", ""));
    }

    private JSONObject sanitizeWork(JSONObject w) throws Exception {
        String id = w.getString("id");
        boolean hasCover = hasCoverLocked(w);
        JSONObject out = new JSONObject();
        out.put("id", id);
        out.put("rootId", w.optString("rootId", ""));
        out.put("title", w.optString("title", "未命名作品"));
        out.put("rjId", w.isNull("rjId") || w.optString("rjId", "").isEmpty() ? JSONObject.NULL : w.optString("rjId"));
        out.put("manualRjId", w.optString("manualRjId", ""));
        out.put("manualTitle", w.optString("manualTitle", ""));
        out.put("circle", w.optString("circle", ""));
        out.put("cvs", w.optJSONArray("cvs") != null ? w.optJSONArray("cvs") : new JSONArray());
        out.put("tags", w.optJSONArray("tags") != null ? w.optJSONArray("tags") : new JSONArray());
        out.put("description", w.optString("description", ""));
        out.put("makerId", w.optString("makerId", ""));
        out.put("seriesId", w.optString("seriesId", ""));
        out.put("seriesName", w.optString("seriesName", ""));
        out.put("releaseDate", w.optString("releaseDate", ""));
        out.put("ageCategory", w.optString("ageCategory", ""));
        out.put("metadataStatus", w.optString("metadataStatus", "local"));
        out.put("metadataError", w.optString("metadataError", ""));
        out.put("coverUrl", hasCover ? ("local://cover/" + id) : JSONObject.NULL);
        out.put("audioCount", w.optInt("audioCount", 0));
        out.put("videoCount", w.optInt("videoCount", 0));
        JSONArray trackNames = new JSONArray();
        JSONArray rawEntries = w.optJSONArray("entries");
        if (rawEntries != null) {
            java.util.Set<String> seenTracks = new java.util.HashSet<>();
            for (int i = 0; i < rawEntries.length(); i++) {
                JSONObject e = rawEntries.optJSONObject(i);
                if (e == null || !"audio".equals(e.optString("type"))) continue;
                String rawName = e.optString("name", "");
                int dot = rawName.lastIndexOf('.');
                String clean = (dot > 0 ? rawName.substring(0, dot) : rawName).trim();
                if (clean.isEmpty()) continue;
                String key = clean.toLowerCase(Locale.ROOT);
                if (seenTracks.add(key)) trackNames.put(clean);
            }
        }
        out.put("trackNames", trackNames);
        out.put("formats", w.optJSONArray("formats") != null ? w.optJSONArray("formats") : new JSONArray());
        out.put("addedAt", w.optString("addedAt", ""));
        out.put("modifiedAt", w.optString("modifiedAt", ""));
        out.put("lastPlayedAt", w.isNull("lastPlayedAt") ? JSONObject.NULL : w.optString("lastPlayedAt"));
        out.put("favorite", w.optBoolean("favorite", false));
        return out;
    }

    private JSONObject sanitizeEntry(String workId, JSONObject e) throws Exception {
        String id = e.getString("id");
        String type = e.optString("type", "file");
        String url = null;
        if ("image".equals(type)) url = "local://entry/" + workId + "/" + id;
        else if ("audio".equals(type)) url = "local://audio/" + workId + "/" + id;
        else if ("video".equals(type)) url = "local://video/" + workId + "/" + id;
        else if ("text".equals(type)) url = "local://text/" + workId + "/" + id;

        return new JSONObject()
                .put("id", id)
                .put("path", e.optString("path", ""))
                .put("name", e.optString("name", ""))
                .put("parent", e.optString("parent", ""))
                .put("type", type)
                .put("size", e.optLong("size", 0L))
                .put("extension", e.optString("extension", ""))
                .put("url", url == null ? JSONObject.NULL : url);
    }

    private boolean hasCoverLocked(JSONObject work) {
        String cache = work.optString("coverCacheFile", "");
        if (!cache.isEmpty() && new File(coverDir, new File(cache).getName()).exists()) return true;
        return !work.optString("coverEntryId", "").isEmpty();
    }

    private JSONObject findWorkLocked(String workId) {
        JSONArray works = state.optJSONArray("works");
        if (works == null || workId == null) return null;
        for (int i = 0; i < works.length(); i++) {
            JSONObject w = works.optJSONObject(i);
            if (w != null && workId.equals(w.optString("id"))) return w;
        }
        return null;
    }

    private JSONObject findEntryLocked(String workId, String entryId) {
        JSONObject work = findWorkLocked(workId);
        return work == null ? null : findEntryInWorkLocked(work, entryId);
    }

    private JSONObject findEntryInWorkLocked(JSONObject work, String entryId) {
        JSONArray entries = work.optJSONArray("entries");
        if (entries == null || entryId == null) return null;
        for (int i = 0; i < entries.length(); i++) {
            JSONObject e = entries.optJSONObject(i);
            if (e != null && entryId.equals(e.optString("id"))) return e;
        }
        return null;
    }

    private JSONArray ensurePlaylistsLocked() throws Exception {
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) {
            playlists = new JSONArray();
            state.put("playlists", playlists);
        }
        return playlists;
    }

    private JSONArray ensureIgnoredWorksLocked() throws Exception {
        JSONArray ignored = state.optJSONArray("ignoredWorks");
        if (ignored == null) {
            ignored = new JSONArray();
            state.put("ignoredWorks", ignored);
        }
        return ignored;
    }

    private JSONObject findPlaylistLocked(String playlistId) {
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null || playlistId == null) return null;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject p = playlists.optJSONObject(i);
            if (p != null && playlistId.equals(p.optString("id"))) return p;
        }
        return null;
    }

    private static String validatePlaylistName(String name) {
        String clean = name == null ? "" : name.trim();
        if (clean.isEmpty()) throw new IllegalArgumentException("播放列表名称不能为空");
        if (clean.length() > 64) throw new IllegalArgumentException("播放列表名称过长");
        return clean;
    }

    private static final class RelocationCandidate {
        final String id;
        final String rjId;
        final String contentSig;
        final String basenameSig;
        final int mediaCount;
        final long totalBytes;
        final JSONObject snapshot;

        RelocationCandidate(String id, String rjId, String contentSig, String basenameSig,
                            int mediaCount, long totalBytes, JSONObject snapshot) {
            this.id = id;
            this.rjId = rjId;
            this.contentSig = contentSig == null ? "" : contentSig;
            this.basenameSig = basenameSig == null ? "" : basenameSig;
            this.mediaCount = mediaCount;
            this.totalBytes = totalBytes;
            this.snapshot = snapshot;
        }
    }

    static WorkFingerprint computeWorkFingerprint(JSONObject work) {
        if (work == null) return null;
        JSONArray entries = work.optJSONArray("entries");
        if (entries == null || entries.length() == 0) return null;
        List<String> pathItems = new ArrayList<>();
        List<String> baseItems = new ArrayList<>();
        long totalBytes = 0L;
        for (int i = 0; i < entries.length(); i++) {
            JSONObject e = entries.optJSONObject(i);
            if (e == null) continue;
            String type = e.optString("type", "");
            if (!"audio".equals(type) && !"video".equals(type)) continue;
            String relPath = e.optString("path", "");
            long size = Math.max(0L, e.optLong("size", 0L));
            totalBytes += size;
            pathItems.add(relPath.toLowerCase(Locale.ROOT) + "\0" + size);
            baseItems.add(baseNameOfPath(relPath).toLowerCase(Locale.ROOT) + "\0" + size);
        }
        if (pathItems.isEmpty()) return null;
        Collections.sort(pathItems);
        Collections.sort(baseItems);
        try {
            String contentSig = sha256Hex(joinLines(pathItems)).substring(0, 32);
            String basenameSig = sha256Hex(joinLines(baseItems)).substring(0, 32);
            return new WorkFingerprint(contentSig, basenameSig, pathItems.size(), totalBytes);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String joinLines(List<String> items) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append('\n');
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    private static JSONObject emptyFingerprintCache() {
        try {
            return new JSONObject()
                    .put("version", FINGERPRINT_CACHE_VERSION)
                    .put("active", new JSONObject())
                    .put("vanished", new JSONObject());
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static JSONObject sanitizeFingerprintCacheObject(JSONObject parsed) {
        JSONObject clean = emptyFingerprintCache();
        if (parsed == null) return clean;
        JSONObject cleanActive = clean.optJSONObject("active");
        JSONObject rawActive = parsed.optJSONObject("active");
        if (rawActive != null && cleanActive != null) {
            Iterator<String> it = rawActive.keys();
            while (it.hasNext()) {
                String id = it.next();
                JSONObject item = rawActive.optJSONObject(id);
                if (id == null || id.isEmpty() || item == null) continue;
                String contentSig = DlsiteMetadataClient.optCleanString(item, "contentSig");
                String basenameSig = DlsiteMetadataClient.optCleanString(item, "basenameSig");
                String rjId = DlsiteMetadataClient.optCleanString(item, "rjId");
                if (contentSig.isEmpty() && basenameSig.isEmpty() && rjId.isEmpty()) continue;
                try {
                    cleanActive.put(id, new JSONObject()
                            .put("id", id)
                            .put("rjId", rjId)
                            .put("contentSig", contentSig)
                            .put("basenameSig", basenameSig)
                            .put("mediaCount", Math.max(0, item.optInt("mediaCount", 0)))
                            .put("totalBytes", Math.max(0L, item.optLong("totalBytes", 0L)))
                            .put("updatedAt", DlsiteMetadataClient.optCleanString(item, "updatedAt")));
                } catch (Exception ignored) {}
            }
        }
        JSONObject cleanVanished = clean.optJSONObject("vanished");
        JSONObject rawVanished = parsed.optJSONObject("vanished");
        if (rawVanished != null && cleanVanished != null) {
            Iterator<String> it = rawVanished.keys();
            while (it.hasNext()) {
                String id = it.next();
                JSONObject item = rawVanished.optJSONObject(id);
                JSONObject snap = item != null ? item.optJSONObject("snapshot") : null;
                if (id == null || id.isEmpty() || item == null || snap == null) continue;
                String contentSig = DlsiteMetadataClient.optCleanString(item, "contentSig");
                String basenameSig = DlsiteMetadataClient.optCleanString(item, "basenameSig");
                String rjId = DlsiteMetadataClient.optCleanString(item, "rjId");
                if (contentSig.isEmpty() && basenameSig.isEmpty() && rjId.isEmpty()) continue;
                try {
                    cleanVanished.put(id, new JSONObject()
                            .put("id", id)
                            .put("rjId", rjId)
                            .put("contentSig", contentSig)
                            .put("basenameSig", basenameSig)
                            .put("mediaCount", Math.max(0, item.optInt("mediaCount", 0)))
                            .put("totalBytes", Math.max(0L, item.optLong("totalBytes", 0L)))
                            .put("vanishedAt", DlsiteMetadataClient.optCleanString(item, "vanishedAt"))
                            .put("snapshot", buildRelocationSnapshot(snap)));
                } catch (Exception ignored) {}
            }
        }
        return clean;
    }

    private JSONObject loadFingerprintCacheLocked() {
        if (fingerprintCache != null) return fingerprintCache;
        if (fingerprintCacheFile == null || !fingerprintCacheFile.exists() || fingerprintCacheFile.length() == 0) {
            fingerprintCache = emptyFingerprintCache();
            return fingerprintCache;
        }
        try {
            byte[] raw = readFileBytes(fingerprintCacheFile, 32 * 1024 * 1024L);
            JSONObject parsed = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            fingerprintCache = sanitizeFingerprintCacheObject(parsed);
        } catch (Exception ignored) {
            fingerprintCache = emptyFingerprintCache();
        }
        return fingerprintCache;
    }

    private void saveFingerprintCacheLocked() {
        if (fingerprintCache == null || fingerprintCacheFile == null) return;
        try {
            JSONObject vanished = fingerprintCache.optJSONObject("vanished");
            if (vanished != null && vanished.length() > MAX_VANISHED_FINGERPRINTS) {
                Set<String> playlistRefs = new HashSet<>();
                JSONArray playlists = state.optJSONArray("playlists");
                if (playlists != null) {
                    for (int i = 0; i < playlists.length(); i++) {
                        JSONObject p = playlists.optJSONObject(i);
                        JSONArray ids = p != null ? p.optJSONArray("workIds") : null;
                        if (ids == null) continue;
                        for (int j = 0; j < ids.length(); j++) {
                            String wid = ids.optString(j, "");
                            if (!wid.isEmpty()) playlistRefs.add(wid);
                        }
                    }
                }
                List<String> keys = new ArrayList<>();
                Iterator<String> it = vanished.keys();
                while (it.hasNext()) keys.add(it.next());
                keys.sort((a, b) -> {
                    int ra = playlistRefs.contains(a) ? 1 : 0;
                    int rb = playlistRefs.contains(b) ? 1 : 0;
                    if (ra != rb) return Integer.compare(rb, ra);
                    JSONObject oa = vanished.optJSONObject(a);
                    JSONObject ob = vanished.optJSONObject(b);
                    String ta = oa != null ? oa.optString("vanishedAt", "") : "";
                    String tb = ob != null ? ob.optString("vanishedAt", "") : "";
                    return tb.compareTo(ta);
                });
                JSONObject trimmed = new JSONObject();
                for (int i = 0; i < Math.min(MAX_VANISHED_FINGERPRINTS, keys.size()); i++) {
                    String k = keys.get(i);
                    trimmed.put(k, vanished.opt(k));
                }
                fingerprintCache.put("vanished", trimmed);
            }
            writeBytesAtomic(fingerprintCacheFile, fingerprintCache.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {}
    }

    private static JSONObject buildRelocationSnapshot(JSONObject work) throws Exception {
        JSONObject snap = new JSONObject();
        snap.put("addedAt", DlsiteMetadataClient.optCleanString(work, "addedAt"));
        snap.put("favorite", work.optBoolean("favorite", false));
        snap.put("lastPlayedAt", work.isNull("lastPlayedAt") ? JSONObject.NULL : work.opt("lastPlayedAt"));
        snap.put("title", DlsiteMetadataClient.optCleanString(work, "title"));
        snap.put("manualTitle", DlsiteMetadataClient.optCleanString(work, "manualTitle"));
        String rj = DlsiteMetadataClient.optCleanString(work, "rjId");
        snap.put("rjId", rj.isEmpty() ? JSONObject.NULL : rj);
        snap.put("manualRjId", DlsiteMetadataClient.optCleanString(work, "manualRjId"));
        snap.put("circle", DlsiteMetadataClient.optCleanString(work, "circle"));
        snap.put("cvs", work.optJSONArray("cvs") != null ? cleanStringArray(work.optJSONArray("cvs")) : new JSONArray());
        snap.put("tags", work.optJSONArray("tags") != null ? cleanStringArray(work.optJSONArray("tags")) : new JSONArray());
        snap.put("description", DlsiteMetadataClient.optCleanString(work, "description"));
        snap.put("makerId", DlsiteMetadataClient.optCleanString(work, "makerId"));
        snap.put("seriesId", DlsiteMetadataClient.optCleanString(work, "seriesId"));
        snap.put("seriesName", DlsiteMetadataClient.optCleanString(work, "seriesName"));
        snap.put("releaseDate", DlsiteMetadataClient.optCleanString(work, "releaseDate"));
        snap.put("ageCategory", DlsiteMetadataClient.optCleanString(work, "ageCategory"));
        String st = DlsiteMetadataClient.optCleanString(work, "metadataStatus");
        snap.put("metadataStatus", st.isEmpty() ? "local" : st);
        snap.put("metadataError", DlsiteMetadataClient.optCleanString(work, "metadataError"));
        String coverName = DlsiteMetadataClient.optCleanString(work, "coverCacheFile");
        if (coverName.contains("/") || coverName.contains("\\") || ".".equals(coverName) || "..".equals(coverName)) {
            coverName = "";
        }
        snap.put("coverCacheFile", coverName);
        return snap;
    }

    private static String normalizedStrictRj(JSONObject work) {
        if (work == null || work.isNull("rjId")) return "";
        String raw = work.optString("rjId", "").trim();
        String norm = DlsiteMetadataClient.normalizeWorkCode(raw);
        return norm != null && DlsiteMetadataClient.isStrictWorkCode(norm) ? norm : "";
    }

    private void removeIdsFromFingerprintCacheLocked(Set<String> ids) {
        if (ids == null || ids.isEmpty()) return;
        JSONObject fpCache = loadFingerprintCacheLocked();
        JSONObject active = fpCache.optJSONObject("active");
        JSONObject vanished = fpCache.optJSONObject("vanished");
        boolean changed = false;
        for (String id : ids) {
            if (id == null || id.isEmpty()) continue;
            if (active != null && active.has(id)) { active.remove(id); changed = true; }
            if (vanished != null && vanished.has(id)) { vanished.remove(id); changed = true; }
        }
        if (changed) saveFingerprintCacheLocked();
    }

    private void rewritePlaylistWorkIdLocked(String oldId, String newId) {
        if (oldId == null || newId == null || oldId.isEmpty() || newId.isEmpty() || oldId.equals(newId)) return;
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject p = playlists.optJSONObject(i);
            if (p == null) continue;
            JSONArray workIds = p.optJSONArray("workIds");
            if (workIds == null) continue;
            boolean hasOld = false;
            for (int j = 0; j < workIds.length(); j++) {
                if (oldId.equals(workIds.optString(j, ""))) {
                    hasOld = true;
                    break;
                }
            }
            if (!hasOld) continue;
            JSONArray next = new JSONArray();
            Set<String> seen = new HashSet<>();
            for (int j = 0; j < workIds.length(); j++) {
                String wid = workIds.optString(j, "");
                if (wid.isEmpty()) continue;
                String mapped = oldId.equals(wid) ? newId : wid;
                if (seen.add(mapped)) next.put(mapped);
            }
            try { p.put("workIds", next); } catch (Exception ignored) {}
        }
    }

    private interface CandidateKeyFn {
        String key(RelocationCandidate c);
    }

    private interface NewWorkKeyFn {
        String key(JSONObject work);
    }

    private void matchRelocationsByKey(
            List<RelocationCandidate> pool,
            List<Integer> unmatchedIndices,
            List<JSONObject> nextWorksList,
            Set<String> matchedCandidateIds,
            Set<String> matchedNewIds,
            Set<String> occupiedKeys,
            CandidateKeyFn candKeyFn,
            NewWorkKeyFn newKeyFn,
            List<Map.Entry<RelocationCandidate, Integer>> outMatches
    ) {
        Map<String, List<RelocationCandidate>> candByKey = new HashMap<>();
        for (RelocationCandidate c : pool) {
            if (matchedCandidateIds.contains(c.id)) continue;
            String k = candKeyFn.key(c);
            if (k == null || k.isEmpty() || (occupiedKeys != null && occupiedKeys.contains(k))) continue;
            candByKey.computeIfAbsent(k, ignored -> new ArrayList<>()).add(c);
        }
        Map<String, List<Integer>> newByKey = new HashMap<>();
        for (int idx : unmatchedIndices) {
            JSONObject w = nextWorksList.get(idx);
            String wid = w.optString("id");
            if (matchedNewIds.contains(wid)) continue;
            String k = newKeyFn.key(w);
            if (k == null || k.isEmpty() || (occupiedKeys != null && occupiedKeys.contains(k))) continue;
            newByKey.computeIfAbsent(k, ignored -> new ArrayList<>()).add(idx);
        }
        for (Map.Entry<String, List<RelocationCandidate>> entry : candByKey.entrySet()) {
            List<RelocationCandidate> cands = entry.getValue();
            List<Integer> news = newByKey.get(entry.getKey());
            if (cands.size() == 1 && news != null && news.size() == 1) {
                RelocationCandidate cand = cands.get(0);
                int newIdx = news.get(0);
                matchedCandidateIds.add(cand.id);
                matchedNewIds.add(nextWorksList.get(newIdx).optString("id"));
                outMatches.add(new java.util.AbstractMap.SimpleEntry<>(cand, newIdx));
            }
        }
    }

    private boolean reconcileRelocatedWorksLocked(
            Map<String, JSONObject> existingById,
            List<JSONObject> nextWorksList,
            Map<String, WorkFingerprint> freshFingerprints,
            Set<String> failedRootIds,
            Set<String> ignoredIds,
            JSONObject fpCache,
            String nowIso
    ) throws Exception {
        JSONObject activeObj = fpCache.optJSONObject("active");
        if (activeObj == null) { activeObj = new JSONObject(); fpCache.put("active", activeObj); }
        JSONObject vanishedObj = fpCache.optJSONObject("vanished");
        if (vanishedObj == null) { vanishedObj = new JSONObject(); fpCache.put("vanished", vanishedObj); }

        Set<String> scannedIds = new HashSet<>();
        for (JSONObject w : nextWorksList) scannedIds.add(w.optString("id"));

        List<Integer> unmatchedNewIndices = new ArrayList<>();
        for (int i = 0; i < nextWorksList.size(); i++) {
            JSONObject w = nextWorksList.get(i);
            String wid = w.optString("id");
            if (existingById.containsKey(wid)) continue;
            JSONObject exactVanished = vanishedObj.optJSONObject(wid);
            JSONObject exactSnap = exactVanished != null ? exactVanished.optJSONObject("snapshot") : null;
            if (exactSnap != null) {
                nextWorksList.set(i, mergeScannedWork(w, exactSnap));
                vanishedObj.remove(wid);
            } else {
                unmatchedNewIndices.add(i);
            }
        }

        List<RelocationCandidate> disappeared = new ArrayList<>();
        Set<String> disappearedIdSet = new HashSet<>();
        for (Map.Entry<String, JSONObject> entry : existingById.entrySet()) {
            String oldId = entry.getKey();
            JSONObject old = entry.getValue();
            if (scannedIds.contains(oldId) || ignoredIds.contains(oldId)) continue;
            if (failedRootIds.contains(old.optString("rootId", ""))) continue;
            WorkFingerprint fp = computeWorkFingerprint(old);
            JSONObject stored = activeObj.optJSONObject(oldId);
            String contentSig = fp != null ? fp.contentSig : (stored != null ? stored.optString("contentSig", "") : "");
            String basenameSig = fp != null ? fp.basenameSig : (stored != null ? stored.optString("basenameSig", "") : "");
            int mediaCount = fp != null ? fp.mediaCount : (stored != null ? stored.optInt("mediaCount", 0) : 0);
            long totalBytes = fp != null ? fp.totalBytes : (stored != null ? stored.optLong("totalBytes", 0L) : 0L);
            String rjId = normalizedStrictRj(old);
            if (rjId.isEmpty() && stored != null) rjId = stored.optString("rjId", "");
            disappeared.add(new RelocationCandidate(
                    oldId, rjId, contentSig, basenameSig, mediaCount, totalBytes, buildRelocationSnapshot(old)));
            disappearedIdSet.add(oldId);
        }

        List<RelocationCandidate> vanishedCandidates = new ArrayList<>();
        Iterator<String> vKeys = vanishedObj.keys();
        while (vKeys.hasNext()) {
            String vid = vKeys.next();
            if (scannedIds.contains(vid) || disappearedIdSet.contains(vid) || ignoredIds.contains(vid)) continue;
            JSONObject rec = vanishedObj.optJSONObject(vid);
            JSONObject snap = rec != null ? rec.optJSONObject("snapshot") : null;
            if (rec == null || snap == null) continue;
            String rj = rec.optString("rjId", "");
            if (rj.isEmpty()) rj = normalizedStrictRj(snap);
            vanishedCandidates.add(new RelocationCandidate(
                    vid,
                    rj,
                    rec.optString("contentSig", ""),
                    rec.optString("basenameSig", ""),
                    rec.optInt("mediaCount", 0),
                    rec.optLong("totalBytes", 0L),
                    snap));
        }

        Set<String> matchedCandidateIds = new HashSet<>();
        Set<String> matchedNewIds = new HashSet<>();
        List<Map.Entry<RelocationCandidate, Integer>> matches = new ArrayList<>();

        if (!unmatchedNewIndices.isEmpty() && (!disappeared.isEmpty() || !vanishedCandidates.isEmpty())) {
            NewWorkKeyFn contentKeyFn = w -> {
                WorkFingerprint fp = freshFingerprints.get(w.optString("id"));
                return fp != null ? fp.contentSig : "";
            };
            NewWorkKeyFn basenameKeyFn = w -> {
                WorkFingerprint fp = freshFingerprints.get(w.optString("id"));
                return fp != null ? fp.basenameSig : "";
            };
            NewWorkKeyFn rjKeyFn = LocalLibraryStore::normalizedStrictRj;

            matchRelocationsByKey(disappeared, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, null, c -> c.contentSig, contentKeyFn, matches);
            matchRelocationsByKey(vanishedCandidates, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, null, c -> c.contentSig, contentKeyFn, matches);
            matchRelocationsByKey(disappeared, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, null, c -> c.basenameSig, basenameKeyFn, matches);
            matchRelocationsByKey(vanishedCandidates, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, null, c -> c.basenameSig, basenameKeyFn, matches);

            Set<String> occupiedRjIds = new HashSet<>();
            for (JSONObject w : nextWorksList) {
                if (!existingById.containsKey(w.optString("id"))) continue;
                String rj = normalizedStrictRj(w);
                if (!rj.isEmpty()) occupiedRjIds.add(rj);
            }
            matchRelocationsByKey(disappeared, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, occupiedRjIds, c -> c.rjId, rjKeyFn, matches);
            matchRelocationsByKey(vanishedCandidates, unmatchedNewIndices, nextWorksList, matchedCandidateIds, matchedNewIds, occupiedRjIds, c -> c.rjId, rjKeyFn, matches);
        }

        for (Map.Entry<RelocationCandidate, Integer> match : matches) {
            RelocationCandidate cand = match.getKey();
            int idx = match.getValue();
            JSONObject target = nextWorksList.get(idx);
            JSONObject merged = mergeScannedWork(target, cand.snapshot);
            nextWorksList.set(idx, merged);
            rewritePlaylistWorkIdLocked(cand.id, merged.optString("id"));
            vanishedObj.remove(cand.id);
        }

        for (RelocationCandidate item : disappeared) {
            if (matchedCandidateIds.contains(item.id)) continue;
            if (item.contentSig.isEmpty() && item.basenameSig.isEmpty() && item.rjId.isEmpty()) continue;
            vanishedObj.put(item.id, new JSONObject()
                    .put("id", item.id)
                    .put("rjId", item.rjId)
                    .put("contentSig", item.contentSig)
                    .put("basenameSig", item.basenameSig)
                    .put("mediaCount", item.mediaCount)
                    .put("totalBytes", item.totalBytes)
                    .put("vanishedAt", nowIso)
                    .put("snapshot", item.snapshot));
        }

        JSONObject nextActive = new JSONObject();
        for (JSONObject w : nextWorksList) {
            String wid = w.optString("id");
            vanishedObj.remove(wid);
            WorkFingerprint fp = freshFingerprints.get(wid);
            String rj = normalizedStrictRj(w);
            if (fp != null) {
                nextActive.put(wid, new JSONObject()
                        .put("id", wid)
                        .put("rjId", rj)
                        .put("contentSig", fp.contentSig)
                        .put("basenameSig", fp.basenameSig)
                        .put("mediaCount", fp.mediaCount)
                        .put("totalBytes", fp.totalBytes)
                        .put("updatedAt", nowIso));
            } else if (activeObj.has(wid)) {
                JSONObject prev = activeObj.optJSONObject(wid);
                if (prev != null) {
                    prev.put("rjId", rj);
                    nextActive.put(wid, prev);
                }
            }
        }
        fpCache.put("active", nextActive);
        fpCache.put("vanished", vanishedObj);
        return true;
    }

    private static Set<String> collectVanishedCoverNamesLocked(JSONObject fpCache) {
        Set<String> names = new HashSet<>();
        JSONObject vanished = fpCache != null ? fpCache.optJSONObject("vanished") : null;
        if (vanished == null) return names;
        Iterator<String> it = vanished.keys();
        while (it.hasNext()) {
            JSONObject rec = vanished.optJSONObject(it.next());
            JSONObject snap = rec != null ? rec.optJSONObject("snapshot") : null;
            String name = DlsiteMetadataClient.optCleanString(snap, "coverCacheFile");
            if (!name.isEmpty()) names.add(new File(name).getName());
        }
        return names;
    }

    private void sweepUnreferencedCoversLocked(Set<String> explicitCandidateCovers) {
        if (coverDir == null || !coverDir.isDirectory()) return;
        Set<String> keep = collectRetainedCoverNamesLocked();
        if (inflightCoverWrites > 0) {
            if (explicitCandidateCovers != null) {
                for (String name : explicitCandidateCovers) {
                    if (name != null && !name.isEmpty() && !keep.contains(name)) {
                        deleteSafeCoverFile(name);
                    }
                }
            }
            return;
        }
        File[] files = coverDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f != null && f.isFile() && !f.getName().endsWith(".tmp") && !keep.contains(f.getName())) {
                deleteSafeCoverFile(f.getName());
            }
        }
    }

    private Set<String> collectRetainedCoverNamesLocked() {
        Set<String> retained = new HashSet<>();
        JSONArray works = state.optJSONArray("works");
        if (works != null) {
            for (int i = 0; i < works.length(); i++) {
                JSONObject w = works.optJSONObject(i);
                String name = DlsiteMetadataClient.optCleanString(w, "coverCacheFile");
                if (!name.isEmpty()) retained.add(new File(name).getName());
            }
        }
        JSONArray ignoredArr = state.optJSONArray("ignoredWorks");
        if (ignoredArr != null) {
            for (int i = 0; i < ignoredArr.length(); i++) {
                JSONObject item = ignoredArr.optJSONObject(i);
                String name = DlsiteMetadataClient.optCleanString(item, "coverCacheFile");
                if (!name.isEmpty()) retained.add(new File(name).getName());
            }
        }
        JSONObject fpCache = loadFingerprintCacheLocked();
        JSONObject vanished = fpCache.optJSONObject("vanished");
        if (vanished != null) {
            Iterator<String> it = vanished.keys();
            while (it.hasNext()) {
                JSONObject rec = vanished.optJSONObject(it.next());
                JSONObject snap = rec != null ? rec.optJSONObject("snapshot") : null;
                String name = DlsiteMetadataClient.optCleanString(snap, "coverCacheFile");
                if (!name.isEmpty()) retained.add(new File(name).getName());
            }
        }
        return retained;
    }

    private void pruneOrphanWorksAndCoversLocked(Set<String> validWorkIds, List<JSONObject> removedWorks, boolean prunePlaylists) {
        Set<String> retainedCovers = collectRetainedCoverNamesLocked();
        if (removedWorks != null) {
            for (JSONObject removed : removedWorks) {
                String coverFile = DlsiteMetadataClient.optCleanString(removed, "coverCacheFile");
                if (!coverFile.isEmpty() && !retainedCovers.contains(new File(coverFile).getName())) {
                    deleteSafeCoverFile(coverFile);
                }
            }
        }
        if (!prunePlaylists) return;
        JSONObject vanishedMap = loadFingerprintCacheLocked().optJSONObject("vanished");
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject p = playlists.optJSONObject(i);
            if (p == null) continue;
            JSONArray workIds = p.optJSONArray("workIds");
            if (workIds == null) continue;
            JSONArray kept = new JSONArray();
            for (int j = 0; j < workIds.length(); j++) {
                String wid = workIds.optString(j, "");
                if (!wid.isEmpty() && (validWorkIds.contains(wid) || (vanishedMap != null && vanishedMap.has(wid)))) {
                    kept.put(wid);
                }
            }
            if (kept.length() != workIds.length()) {
                try { p.put("workIds", kept); } catch (Exception ignored) {}
            }
        }
    }

    private void deleteSafeCoverFile(String fileName) {
        if (fileName == null || fileName.isEmpty() || coverDir == null) return;
        try {
            File target = new File(coverDir, new File(fileName).getName());
            String prefix = coverDir.getCanonicalPath() + File.separator;
            if (target.getCanonicalPath().startsWith(prefix)) target.delete();
        } catch (Exception ignored) {}
    }

    private static JSONArray cleanStringArray(JSONArray arr) {
        JSONArray out = new JSONArray();
        Set<String> seen = new LinkedHashSet<>();
        for (int i = 0; i < arr.length(); i++) {
            if (arr.isNull(i)) continue;
            String v = arr.optString(i, "").trim();
            if (!v.isEmpty() && seen.add(v)) out.put(v);
        }
        return out;
    }

    private String queryTreeName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
            try (Cursor c = context.getContentResolver().query(
                    docUri, new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) {
                    String n = c.getString(0);
                    if (n != null && !n.trim().isEmpty()) return n.trim();
                }
            }
        } catch (Exception ignored) {}
        String last = treeUri.getLastPathSegment();
        if (last != null) {
            int colon = last.lastIndexOf(':');
            if (colon >= 0 && colon + 1 < last.length()) return last.substring(colon + 1);
            return last;
        }
        return "本地文件夹";
    }

    private byte[] readUriBytes(Uri uri, long maxBytes) throws Exception {
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("无法打开所选文件");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[32 * 1024];
            long total = 0L;
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) throw new IOException("文件体积超出限制");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    private byte[] readFileBytes(File file, long maxBytes) throws Exception {
        if (file.length() > maxBytes) throw new IOException("文件体积超出限制");
        try (FileInputStream in = new FileInputStream(file); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private void writeThumbnailJpeg(byte[] raw, File dest) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(raw, 0, raw.length, bounds);
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        if (w <= 0 || h <= 0) {
            writeBytesAtomic(dest, raw);
            return;
        }
        int sample = 1;
        while ((w / sample) > THUMB_MAX_DIM * 2 || (h / sample) > THUMB_MAX_DIM * 2) {
            sample *= 2;
        }
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap decoded = BitmapFactory.decodeByteArray(raw, 0, raw.length, opts);
        if (decoded == null) {
            writeBytesAtomic(dest, raw);
            return;
        }
        Bitmap scaled = decoded;
        try {
            int maxDim = Math.max(decoded.getWidth(), decoded.getHeight());
            if (maxDim > THUMB_MAX_DIM) {
                float ratio = THUMB_MAX_DIM / (float) maxDim;
                int tw = Math.max(1, Math.round(decoded.getWidth() * ratio));
                int th = Math.max(1, Math.round(decoded.getHeight() * ratio));
                scaled = Bitmap.createScaledBitmap(decoded, tw, th, true);
            }
            File dir = dest.getParentFile();
            if (dir != null && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("无法创建缩略图目录");
            File tmp = File.createTempFile("thumb_", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                if (!scaled.compress(Bitmap.CompressFormat.JPEG, 86, out)) {
                    throw new IOException("无法编码缩略图");
                }
                out.getFD().sync();
            } catch (Exception err) {
                tmp.delete();
                throw err;
            }
            if (!tmp.renameTo(dest)) {
                if (!dest.exists() || !dest.delete() || !tmp.renameTo(dest)) {
                    tmp.delete();
                    throw new IOException("无法保存缩略图");
                }
            }
        } finally {
            if (scaled != decoded) scaled.recycle();
            decoded.recycle();
        }
    }

    private void writeBytesAtomic(File dest, byte[] bytes) throws IOException {
        File dir = dest.getParentFile();
        if (dir != null && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("无法创建目标目录");
        File tmp = File.createTempFile("onkyou_", ".tmp", dir);
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
            out.getFD().sync();
        } catch (Exception err) {
            tmp.delete();
            throw err;
        }
        if (!tmp.renameTo(dest)) {
            if (!dest.exists() || !dest.delete() || !tmp.renameTo(dest)) {
                tmp.delete();
                throw new IOException("无法写入目标文件");
            }
        }
    }

    private void trimThumbCacheLocked() {
        File[] files = thumbCacheDir.listFiles();
        if (files == null) return;
        long total = 0L;
        for (File f : files) total += f.length();
        if (total <= MAX_THUMB_CACHE_BYTES) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File f : files) {
            if (total <= MAX_THUMB_CACHE_BYTES) break;
            long len = f.length();
            if (f.delete()) total -= len;
        }
    }

    private void loadState() {
        synchronized (stateLock) {
            if (!stateFile.exists() || stateFile.length() == 0) {
                state = emptyState();
                return;
            }
            try {
                byte[] raw = readFileBytes(stateFile, 64 * 1024 * 1024L);
                state = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                if (!state.has("roots")) state.put("roots", new JSONArray());
                if (!state.has("works")) state.put("works", new JSONArray());
                if (!state.has("playlists")) state.put("playlists", new JSONArray());
                if (!state.has("ignoredWorks")) state.put("ignoredWorks", new JSONArray());
                if (!state.has("settings")) state.put("settings", defaultSettings());
                if (!state.has("revision")) state.put("revision", 1L);
            } catch (Exception ignored) {
                try {
                    File backup = new File(stateFile.getParentFile(), stateFile.getName() + ".corrupt-" + System.currentTimeMillis());
                    stateFile.renameTo(backup);
                } catch (Exception ignoredBackup) {}
                state = emptyState();
            }
        }
    }

    private void bumpRevisionLocked() throws Exception {
        state.put("revision", state.optLong("revision", 1L) + 1L);
    }

    private void saveStateLocked() throws Exception {
        byte[] bytes = state.toString().getBytes(StandardCharsets.UTF_8);
        writeBytesAtomic(stateFile, bytes);
    }

    private static JSONObject emptyState() {
        try {
            return new JSONObject()
                    .put("revision", 1L)
                    .put("roots", new JSONArray())
                    .put("works", new JSONArray())
                    .put("playlists", new JSONArray())
                    .put("ignoredWorks", new JSONArray())
                    .put("settings", defaultSettings());
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static JSONObject defaultSettings() {
        try {
            return new JSONObject()
                    .put("scraperLocale", "zh_cn")
                    .put("scraperSleepIntervalMs", 300);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static String classifyExtension(String ext, ContentResolver resolver, Uri uri) {
        if (AUDIO_EXTS.contains(ext)) return "audio";
        if (".ts".equals(ext) || ".mts".equals(ext)) {
            try (InputStream input = resolver.openInputStream(uri)) {
                return VideoFormats.isTransportStream(input) ? "video" : "file";
            } catch (IOException | SecurityException ignored) {
                return "file";
            }
        }
        if (VideoFormats.mimeType(ext) != null) return "video";
        if (IMAGE_EXTS.contains(ext)) return "image";
        if (TEXT_EXTS.contains(ext)) return "text";
        return "file";
    }

    private static String extensionOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot >= 0 ? name.substring(dot).toLowerCase(Locale.ROOT) : "";
    }

    private static String parentOfPath(String relPath) {
        if (relPath == null || relPath.isEmpty()) return "";
        int slash = relPath.lastIndexOf('/');
        return slash > 0 ? relPath.substring(0, slash) : "";
    }

    private static String baseNameOfPath(String relPath) {
        if (relPath == null || relPath.isEmpty()) return "";
        int slash = relPath.lastIndexOf('/');
        return slash >= 0 ? relPath.substring(slash + 1) : relPath;
    }

    private static int depthOf(String relPath) {
        if (relPath == null || relPath.isEmpty()) return 0;
        int d = 1;
        for (int i = 0; i < relPath.length(); i++) {
            if (relPath.charAt(i) == '/') d++;
        }
        return d;
    }

    static int naturalCompare(String a, String b) {
        if (a == null) return b == null ? 0 : -1;
        if (b == null) return 1;
        List<String> ta = splitNatural(a);
        List<String> tb = splitNatural(b);
        int len = Math.min(ta.size(), tb.size());
        for (int i = 0; i < len; i++) {
            String pa = ta.get(i);
            String pb = tb.get(i);
            boolean da = !pa.isEmpty() && pa.charAt(0) >= '0' && pa.charAt(0) <= '9';
            boolean db = !pb.isEmpty() && pb.charAt(0) >= '0' && pb.charAt(0) <= '9';
            if (da && db) {
                String za = pa.replaceFirst("^0+", "");
                String zb = pb.replaceFirst("^0+", "");
                if (za.length() != zb.length()) return Integer.compare(za.length(), zb.length());
                int cmp = za.compareTo(zb);
                if (cmp != 0) return cmp;
            }
            int cmp = pa.compareToIgnoreCase(pb);
            if (cmp != 0) return cmp;
        }
        return Integer.compare(ta.size(), tb.size());
    }

    private static List<String> splitNatural(String s) {
        List<String> parts = new ArrayList<>();
        Matcher m = NATURAL_TOKEN_RE.matcher(s);
        while (m.find()) parts.add(m.group(1));
        return parts;
    }

    private static String detectImageExtension(byte[] b) {
        if (b == null || b.length < 12) return null;
        if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) return "jpg";
        if ((b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "png";
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "webp";
        if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "gif";
        if (b[0] == 'B' && b[1] == 'M') return "bmp";
        if (b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p'
                && ((b[8] == 'a' && b[9] == 'v' && b[10] == 'i' && (b[11] == 'f' || b[11] == 's')))) return "avif";
        return null;
    }

    private static String sha256Hex(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return sb.toString();
    }

    private static String isoNow() {
        return isoFromMs(System.currentTimeMillis());
    }

    private static String isoFromMs(long ms) {
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
        return fmt.format(new Date(ms));
    }
}
