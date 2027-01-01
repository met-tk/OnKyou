package app.onkyou.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.annotation.OptIn;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.Response;

@CapacitorPlugin(name = "OnKyouMobile")
@OptIn(markerClass = UnstableApi.class)
public final class OnKyouMobilePlugin extends Plugin {
    private static final String CREATOR_URL = "https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0";
    private static final long MAX_IMAGE_BYTES = ImageTranscoder.MAX_INPUT_IMAGE_BYTES;
    private static final long MAX_IMAGE_CACHE_BYTES = ImageTranscoder.MAX_IMAGE_CACHE_BYTES;
    private static final long MAX_LIVE_SUBTITLE_JSON_BYTES = 4L * 1024L * 1024L;
    private static final long MAX_LIVE_SUBTITLE_SEQ = 999_999_999_999L;
    private static final java.util.regex.Pattern SAFE_ID_PATTERN = java.util.regex.Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final long REDISCOVER_COOLDOWN_MS = 5_000L;
    private static final int REQ_POST_NOTIFICATIONS = 4103;
    private final ExecutorService io = Executors.newFixedThreadPool(6);
    private final ExecutorService imageIo = Executors.newFixedThreadPool(4);
    private final ExecutorService syncIo = Executors.newSingleThreadExecutor();
    private final ExecutorService updateCheckIo = Executors.newSingleThreadExecutor();
    private final ExecutorService updateDownloadIo = Executors.newCachedThreadPool();
    private final Object coverCacheLock = new Object();
    private long lastCoverTrimMs = 0L;
    private int coversWrittenSinceTrim = 0;
    private final Object rediscoverLock = new Object();
    private final Object updateStateLock = new Object();
    private volatile AtomicBoolean activeUpdateCancelled = new AtomicBoolean(false);
    private final AtomicReference<Call> activeCheckCall = new AtomicReference<>();
    private volatile AtomicReference<Call> activeDownloadCall = new AtomicReference<>();
    private volatile AppUpdater.DownloadCancelGroup activeDownloadCancelGroup = null;
    private volatile long activeDownloadGen = 0L;
    private volatile AppUpdater.UpdateInfo activeUpdateInfo;
    private volatile File pendingInstallApk;
    private volatile boolean manualUpdateCheck;
    private volatile String updatePhase = "idle";
    private volatile long updateReceivedBytes = 0L;
    private volatile long updateTotalBytes = 0L;
    private volatile Integer updatePercent = null;
    private volatile String updateError = "";
    private long lastRediscoverAttemptMs = -REDISCOVER_COOLDOWN_MS;
    private long pairingEpoch = 0L;
    private final AtomicLong playEpoch = new AtomicLong(0L);
    private final AtomicLong updateGeneration = new AtomicLong(0L);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ListenableFuture<MediaController> controllerFuture;
    private MediaController controller;
    private LanClient activeClient;
    private String activeClientKey;
    private LocalLibraryStore localStore;
    private String lastEmittedPowerPhase = "idle";
    private final Player.Listener playerListener = new Player.Listener() {
        @Override public void onEvents(Player player, Player.Events events) {
            boolean queueChanged = events.containsAny(
                    Player.EVENT_TIMELINE_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                    Player.EVENT_MEDIA_METADATA_CHANGED
            );
            emitPlayback(false, queueChanged);
        }
    };
    private final Runnable playbackTick = new Runnable() {
        @Override public void run() {
            boolean active = controller != null && controller.isPlaying();
            PlaybackService service = PlaybackService.current();
            boolean videoForeground = service != null && service.isVideoSurfaceAttached();
            String powerPhase = PlaybackService.getRemoteShutdownPhase();
            boolean powerTransition = !powerPhase.equals(lastEmittedPowerPhase);
            boolean timerActive = !"off".equals(PlaybackService.getSleepMode())
                    || "sending".equals(powerPhase) || "scheduled".equals(powerPhase)
                    || powerTransition;
            if ((active && !videoForeground) || timerActive) {
                emitPlayback(powerTransition, false);
            }
            handler.postDelayed(this, (active && !videoForeground) ? 250 : 1000);
        }
    };

    @Override public void load() {
        localStore = LocalLibraryStore.getInstance(getContext());
        updateCheckIo.execute(() -> AppUpdater.cleanupStaleUpdates(getContext()));
        PlaybackService.setSleepListener(this::emitPlayback);
        FloatingLyricsService.setStateListener(this::emitFloatingLyrics);
        if (FloatingLyricsService.isEnabled(getContext())) {
            if (FloatingLyricsService.canDrawOverlays(getContext())) {
                FloatingLyricsService.start(getContext(), null);
            } else {
                FloatingLyricsService.stop(getContext());
            }
        }
        handler.postDelayed(playbackTick, 1000);
    }

    @Override protected void handleOnDestroy() {
        updateGeneration.incrementAndGet();
        AppUpdater.DownloadCancelGroup dlGroup = activeDownloadCancelGroup;
        if (dlGroup != null) dlGroup.cancelAll();
        AtomicBoolean prevCancelled = activeUpdateCancelled;
        if (prevCancelled != null) prevCancelled.set(true);
        Call checkCall = activeCheckCall.getAndSet(null);
        if (checkCall != null) checkCall.cancel();
        AtomicReference<Call> dlCallRef = activeDownloadCall;
        Call dlCall = dlCallRef != null ? dlCallRef.getAndSet(null) : null;
        if (dlCall != null) dlCall.cancel();
        pendingInstallApk = null;
        PlaybackService.setSleepListener(null);
        FloatingLyricsService.setStateListener(null);
        handler.removeCallbacks(playbackTick);
        releaseController();
        LanClient staleClient;
        synchronized (this) {
            staleClient = activeClient;
            activeClient = null;
            activeClientKey = null;
        }
        if (staleClient != null) staleClient.close();
        io.shutdown();
        imageIo.shutdown();
        syncIo.shutdown();
        updateCheckIo.shutdownNow();
        updateDownloadIo.shutdownNow();
        super.handleOnDestroy();
    }

    @PluginMethod public void setSystemBarBackground(PluginCall call) {
        String color = call.getString("color");
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) {
            call.reject("Invalid system bar color"); return;
        }
        handler.post(() -> {
            Activity activity = getActivity();
            if (!(activity instanceof MainActivity)) { call.reject("界面已关闭"); return; }
            ((MainActivity) activity).setSystemBarBackground(Color.parseColor(color));
            call.resolve();
        });
    }

    @PluginMethod public void scan(PluginCall call) {
        try {
            ScanOptions options = new ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("扫描电脑端的配对二维码")
                    .setBeepEnabled(false);
            startActivityForResult(call, options.createScanIntent(getActivity()), "onScanResult");
        } catch (Exception failure) {
            call.reject("无法启动扫码，请检查相机是否可用；也可以粘贴配对内容。", failure);
        }
    }

    @ActivityCallback private void onScanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ScanIntentResult scanned = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        if (scanned.getContents() != null) {
            call.resolve(new JSObject().put("value", scanned.getContents()));
        } else if (scanned.getOriginalIntent() != null &&
                scanned.getOriginalIntent().getBooleanExtra(Intents.Scan.MISSING_CAMERA_PERMISSION, false)) {
            call.reject("相机权限未开启。请在系统设置中允许音境使用相机，或粘贴配对内容。");
        } else {
            call.reject("cancelled");
        }
    }

    @PluginMethod public void pair(PluginCall call) {
        String qr = call.getString("qr");
        String suppliedName = call.getString("deviceName", "Android 音境");
        final String deviceName = suppliedName.length() > 64 ? suppliedName.substring(0, 64) : suppliedName;
        if (qr == null) { call.reject("请扫描电脑上的配对二维码"); return; }
        io.execute(() -> {
            try {
                JSONObject pairing = LanClient.parseQr(qr);
                LanClient pairClient = new LanClient(pairing);
                String response;
                try {
                    response = pairClient.pair(pairing.getString("code"), deviceName);
                } finally {
                    pairClient.close();
                }
                JSONObject result = new JSONObject(response);
                String token = result.getString("token");
                String deviceId = result.getString("deviceId");
                if (token.length() < 24 || deviceId.length() < 8) throw new IOException("电脑返回的授权内容无效");
                pairing.remove("code");
                pairing.put("token", token).put("deviceId", deviceId);
                LanClient stale;
                synchronized (this) {
                    pairingEpoch++;
                    stale = activeClient;
                    activeClient = null;
                    activeClientKey = null;
                    new PairingStore(getContext()).save(pairing);
                }
                if (stale != null) stale.close();
                handler.post(() -> {
                    dropLanPlayback();
                    PlaybackService.clearRemoteShutdownState();
                    emitPlayback(true);
                    call.resolve(publicPairing(pairing));
                });
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void getPairing(PluginCall call) {
        JSONObject pairing = new PairingStore(getContext()).load();
        call.resolve(new JSObject().put("pairing", pairing == null ? JSONObject.NULL : publicPairing(pairing)));
    }

    private void dropLanPlayback() {
        playEpoch.incrementAndGet();
        PlaybackService service = PlaybackService.current();
        if (service != null) service.disconnectLan();
    }

    @PluginMethod public void disconnect(PluginCall call) {
        handler.post(() -> {
            dropLanPlayback();
            FloatingLyricsService.clearLiveSubtitleOverride();
            PlaybackService.clearRemoteShutdownState();
            LanClient stale;
            synchronized (this) {
                pairingEpoch++;
                stale = activeClient;
                activeClient = null;
                activeClientKey = null;
                new PairingStore(getContext()).clear();
            }
            if (stale != null) {
                try { io.execute(stale::close); } catch (RuntimeException ignored) {}
            }
            emitPlayback(true);
            call.resolve();
        });
    }

    @PluginMethod public void minimize(PluginCall call) {
        handler.post(() -> {
            Activity activity = getActivity();
            if (activity != null) activity.moveTaskToBack(true);
            call.resolve();
        });
    }

    @PluginMethod public void openCreatorProfile(PluginCall call) {
        openWhitelistedExternal(call, CREATOR_URL);
    }

    @PluginMethod public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        openWhitelistedExternal(call, url);
    }

    private void openWhitelistedExternal(PluginCall call, String url) {
        HttpUrl parsed = url == null ? null : HttpUrl.parse(url);
        boolean allowed = false;
        if (parsed != null && "https".equalsIgnoreCase(parsed.scheme())
                && parsed.port() == 443
                && parsed.username().isEmpty() && parsed.password().isEmpty()) {
            String host = parsed.host().toLowerCase(java.util.Locale.ROOT);
            String path = parsed.encodedPath();
            if ("www.dlsite.com".equals(host) && path.startsWith("/")) {
                allowed = true;
            } else if ("space.bilibili.com".equals(host)
                    && ("/24340298".equals(path) || path.startsWith("/24340298/"))) {
                allowed = true;
            } else if ("github.com".equals(host)
                    && (AppUpdater.RELEASES_PAGE_PREFIX.equals(path)
                    || path.startsWith(AppUpdater.RELEASES_PAGE_PREFIX + "/"))) {
                allowed = true;
            }
        }
        if (!allowed) {
            call.reject("不允许打开非白名单外部链接");
            return;
        }
        handler.post(() -> {
            try {
                Activity activity = getActivity();
                if (activity == null) { call.reject("界面未就绪"); return; }
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(parsed.toString()));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                activity.startActivity(intent);
                call.resolve();
            } catch (Exception failure) {
                call.reject("无法打开外部浏览器：" + failure.getMessage());
            }
        });
    }

    @PluginMethod public void request(PluginCall call) {
        String path = call.getString("path");
        String ifNoneMatch = call.getString("ifNoneMatch");
        if (!LanClient.validPath(path)) { call.reject("无效的音声库地址"); return; }
        io.execute(() -> {
            try (Response response = executeGetWithReconnect(path, ifNoneMatch)) {
                if (response.code() == 304) {
                    call.resolve(new JSObject().put("notModified", true));
                    return;
                }
                if (response.body() == null) throw new IOException("电脑没有返回内容");
                call.resolve(new JSObject().put("data", new JSONObject(response.body().string())));
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void image(PluginCall call) {
        String path = call.getString("path");
        String revision = call.getString("revision", "0");
        if (path != null && path.startsWith("local://")) {
            localImage(call);
            return;
        }
        if (!LanClient.validPath(path) || !path.matches(".*/(?:cover|images/[A-Za-z0-9_-]+(?:/thumb)?)$")) { call.reject("无效的图片地址"); return; }
        if (revision.length() > 128) { call.reject("无效的音声库版本"); return; }
        imageIo.execute(() -> {
            try {
                call.resolve(new JSObject().put("fileUri", Uri.fromFile(cacheImage(path, revision)).toString()));
            } catch (Exception failure) {
                call.reject(failure.getMessage());
            } catch (OutOfMemoryError oom) {
                call.reject("图片解码内存不足");
            }
        });
    }

    @PluginMethod public void play(PluginCall call) {
        JSArray tracks = call.getArray("tracks");
        Integer selected = call.getInt("index");
        String callSource = call.getString("source", "");
        if (tracks == null || tracks.length() == 0 || tracks.length() > 1000 || selected == null || selected < 0 || selected >= tracks.length()) {
            call.reject("播放队列无效"); return;
        }
        final long requestPlayEpoch = playEpoch.incrementAndGet();
        io.execute(() -> {
            try {
                if (playEpoch.get() != requestPlayEpoch) { call.resolve(); return; }
                JSONObject first = tracks.getJSONObject(selected);
                String firstPath = first.optString("path", "");
                String source = !callSource.isEmpty() ? callSource : first.optString("source", "");
                if (source.isEmpty()) source = firstPath.startsWith("local://") ? "local" : "lan";
                boolean isLocal = "local".equals(source);

                LanClient client = isLocal ? null : pairedClient();
                String requestedCoverPath = first.optString("coverPath", "");
                String validCoverPath = "";
                Uri artwork = null;
                if (!requestedCoverPath.isEmpty()) {
                    try {
                        if (isLocal && requestedCoverPath.startsWith("local://cover/")) {
                            artwork = Uri.fromFile(localStore.getImageFile(requestedCoverPath, true));
                            validCoverPath = requestedCoverPath;
                        } else if (!isLocal && LanClient.validPath(requestedCoverPath) && requestedCoverPath.endsWith("/cover")) {
                            String rev = call.getString("revision", "0");
                            validCoverPath = requestedCoverPath;
                            File cachedCover = findCachedImage(requestedCoverPath, rev);
                            if (cachedCover != null) {
                                artwork = Uri.fromFile(cachedCover);
                            } else {
                                // 起播时不阻塞等待远程封面下载，后台预热缓存即可。
                                final String warmPath = requestedCoverPath;
                                final String warmRev = rev;
                                try {
                                    imageIo.execute(() -> {
                                        try { cacheImage(warmPath, warmRev); } catch (Exception ignored) { }
                                    });
                                } catch (RuntimeException ignored) { }
                            }
                        }
                    } catch (Exception ignored) { /* Playback must work without artwork. */ }
                }

                List<MediaItem> items = new ArrayList<>();
                for (int index = 0; index < tracks.length(); index++) {
                    JSONObject track = tracks.getJSONObject(index);
                    String workId = track.getString("workId");
                    String entryId = track.getString("entryId");
                    Uri mediaUri;
                    if (isLocal) {
                        LocalLibraryStore.MediaResolution res = localStore.resolveTrack(workId, entryId);
                        mediaUri = res.uri;
                        if (artwork == null && index == selected && res.coverToken != null) {
                            try {
                                artwork = Uri.fromFile(localStore.getImageFile(res.coverToken, true));
                                validCoverPath = res.coverToken;
                            } catch (Exception ignored) {}
                        }
                    } else {
                        String path = track.getString("path");
                        if (!path.equals("/v1/works/" + workId + "/tracks/" + entryId) || !LanClient.validPath(path)) {
                            throw new IllegalArgumentException("播放地址无效");
                        }
                        mediaUri = Uri.parse(client.url(path));
                    }

                    MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                            .setTitle(track.optString("title", "音轨"))
                            .setArtist(track.optString("artist", "音境"));
                    if (artwork != null) metadata.setArtworkUri(artwork);
                    items.add(new MediaItem.Builder()
                            .setMediaId(workId + ":" + entryId)
                            .setUri(mediaUri)
                            .setMediaMetadata(metadata.build())
                            .build());
                }

                if (playEpoch.get() != requestPlayEpoch) { call.resolve(); return; }
                if (isLocal) {
                    localStore.recordWorkPlayed(first.getString("workId"));
                }

                SharedPreferences prefs = getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE);
                long saved = prefs.getLong("position:" + items.get(selected).mediaId, 0);
                Long position = call.getLong("positionMs");
                long start = position == null ? saved : Math.max(0, position);
                final String finalCoverPath = validCoverPath;

                withController(call, media -> {
                    if (playEpoch.get() != requestPlayEpoch) { call.resolve(); return; }
                    PlaybackService service = PlaybackService.current();
                    if (service != null) service.closeVideo(service.videoId(), false);
                    prefs.edit()
                            .putString("coverPath", finalCoverPath)
                            .putString("playSource", isLocal ? "local" : "lan")
                            .apply();
                    media.setMediaItems(items, selected, start);
                    media.prepare();
                    media.play();
                    call.resolve();
                    emitPlayback(false, true);
                });
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void openVideo(PluginCall call) {
        String path = call.getString("path", "");
        String title = call.getString("title", "视频");
        String artist = call.getString("artist", "");
        String requestedCoverPath = call.getString("coverPath", "");
        String revision = call.getString("revision", "0");
        String extension = call.getString("extension", "");
        boolean listenOnly = Boolean.TRUE.equals(call.getBoolean("listenOnly", false));
        final VideoSource source;
        try {
            source = VideoSource.fromRequest(path, call.getString("source", ""),
                    call.getString("workId", ""), call.getString("entryId", ""));
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        long request = playEpoch.incrementAndGet();
        io.execute(() -> {
            try {
                boolean isLocal = "local".equals(source.source);
                String validCoverPath = "";
                Uri artwork = null;
                if (!requestedCoverPath.isEmpty()) {
                    try {
                        if (isLocal && requestedCoverPath.startsWith("local://cover/")) {
                            artwork = Uri.fromFile(localStore.getImageFile(requestedCoverPath, true));
                            validCoverPath = requestedCoverPath;
                        } else if (!isLocal && LanClient.validPath(requestedCoverPath) && requestedCoverPath.endsWith("/cover")) {
                            validCoverPath = requestedCoverPath;
                            File cachedCover = findCachedImage(requestedCoverPath, revision);
                            if (cachedCover != null) {
                                artwork = Uri.fromFile(cachedCover);
                            } else {
                                final String warmPath = requestedCoverPath;
                                final String warmRev = revision;
                                try {
                                    imageIo.execute(() -> {
                                        try { cacheImage(warmPath, warmRev); } catch (Exception ignored) { }
                                    });
                                } catch (RuntimeException ignored) { }
                            }
                        }
                    } catch (Exception ignored) { /* Video playback must work without artwork. */ }
                }

                MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                        .setTitle(title.substring(0, Math.min(title.length(), 200)))
                        .setMediaType(MediaMetadata.MEDIA_TYPE_VIDEO);
                if (artist != null && !artist.isEmpty()) {
                    metadata.setArtist(artist.substring(0, Math.min(artist.length(), 200)));
                }

                MediaItem.Builder item = new MediaItem.Builder().setMediaId(source.mediaId());
                if (isLocal) {
                    LocalLibraryStore.MediaResolution video = localStore.resolveVideo(source.workId, source.entryId);
                    Uri uri = video.uri;
                    if (!"content".equals(uri.getScheme()) && !"file".equals(uri.getScheme())) {
                        throw new IllegalArgumentException("本地视频地址无效");
                    }
                    if (artwork == null && video.coverToken != null) {
                        try {
                            artwork = Uri.fromFile(localStore.getImageFile(video.coverToken, true));
                            validCoverPath = video.coverToken;
                        } catch (Exception ignored) { }
                    }
                    item.setUri(uri);
                    if (video.mimeType != null) item.setMimeType(video.mimeType);
                    localStore.recordWorkPlayed(source.workId);
                } else {
                    item.setUri(pairedClient().url(path));
                    String mimeType = VideoCompatibility.mimeTypeFor(path, extension);
                    if (mimeType != null) {
                        item.setMimeType(mimeType);
                    }
                }
                if (artwork != null) metadata.setArtworkUri(artwork);
                item.setMediaMetadata(metadata.build());
                final String finalCoverPath = validCoverPath;
                SharedPreferences prefs = getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE);

                withController(call, media -> {
                    if (request != playEpoch.get()) { call.resolve(); return; }
                    PlaybackService service = PlaybackService.current();
                    if (service == null) { call.reject("播放器未连接"); return; }
                    prefs.edit().putString("videoCoverPath", finalCoverPath).apply();
                    service.openVideo(item.build(), listenOnly);
                    if (listenOnly) {
                        call.resolve();
                        emitPlayback(false, false);
                    } else {
                        showVideo(call, service);
                    }
                });
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    private void showVideo(PluginCall call, PlaybackService service) {
        if (service == null || service.videoId() == null) { call.reject("视频已关闭"); return; }
        try {
            getActivity().startActivity(new Intent(getActivity(), VideoActivity.class));
            call.resolve();
        } catch (Exception failure) {
            service.closeVideo(service.videoId(), true);
            call.reject("无法打开视频播放器");
        }
    }

    @PluginMethod public void control(PluginCall call) {
        String action = call.getString("action", "");
        Double value = call.getDouble("value");
        withController(call, media -> {
            switch (action) {
                case "showVideo":
                    showVideo(call, PlaybackService.current());
                    return;
                case "closeVideo":
                    PlaybackService service = PlaybackService.current();
                    MediaItem current = media.getCurrentMediaItem();
                    if (service != null && current != null) service.closeVideo(current.mediaId, true);
                    break;
                case "play":
                    if (media.getPlaybackState() == Player.STATE_ENDED) media.seekToDefaultPosition();
                    media.play();
                    break;
                case "pause": media.pause(); break;
                case "next": media.seekToNextMediaItem(); break;
                case "previous": media.seekToPreviousMediaItem(); break;
                case "seek": if (value != null && Double.isFinite(value)) media.seekTo(Math.max(0, value.longValue())); break;
                case "speed": if (value != null && value >= .5 && value <= 3) media.setPlaybackSpeed(value.floatValue()); break;
                case "repeat":
                    if (value == null || !Double.isFinite(value) || value < 0 || value > 2 || value % 1 != 0) {
                        call.reject("无效的播放模式"); return;
                    }
                    media.setRepeatMode(value.intValue());
                    PlaybackService repeatService = PlaybackService.current();
                    if (repeatService == null || repeatService.videoId() == null) {
                        getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE).edit()
                                .putInt("repeatMode", value.intValue()).apply();
                    }
                    break;
                case "shuffle":
                    if (value == null || !Double.isFinite(value)) {
                        call.reject("无效的随机播放参数"); return;
                    }
                    boolean enabled = value.intValue() != 0;
                    media.setShuffleModeEnabled(enabled);
                    PlaybackService shuffleService = PlaybackService.current();
                    if (shuffleService == null || shuffleService.videoId() == null) {
                        getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE).edit()
                                .putBoolean("shuffleMode", enabled).apply();
                    }
                    break;
                case "jump":
                    if (value == null || !Double.isFinite(value) || value < 0 || value >= media.getMediaItemCount() || value % 1 != 0) {
                        call.reject("无效的队列序号"); return;
                    }
                    media.seekToDefaultPosition(value.intValue());
                    media.play();
                    break;
                case "retry": {
                    PlaybackService retryService = PlaybackService.current();
                    String activeVideoId = retryService == null ? null : retryService.videoId();
                    if (retryService != null && activeVideoId != null) {
                        retryService.retryVideo(activeVideoId);
                    } else {
                        media.prepare();
                        media.play();
                    }
                    break;
                }
                default: call.reject("未知的播放操作"); return;
            }
            call.resolve(); emitPlayback(false, "closeVideo".equals(action));
        });
    }

    @PluginMethod public void getPlayback(PluginCall call) {
        withController(call, media -> call.resolve(playbackState(media, true)));
    }

    @PluginMethod public void setSleep(PluginCall call) {
        String mode = call.getString("mode", "off");
        Integer minutes = call.getInt("minutes", 0);
        boolean shutdownPc = Boolean.TRUE.equals(call.getBoolean("shutdownPc", false));
        if (!"off".equals(mode) && !"timer".equals(mode) && !"track".equals(mode)) {
            call.reject("未知的睡眠定时模式"); return;
        }
        int safeMinutes = minutes == null ? 0 : minutes;
        if ("timer".equals(mode) && (safeMinutes < 1 || safeMinutes > 240)) {
            call.reject("定时时长需在 1 到 240 分钟之间"); return;
        }
        if (!"off".equals(mode) && shutdownPc && new PairingStore(getContext()).load() == null) {
            call.reject("请先配对电脑后再开启定时关机"); return;
        }
        handler.post(() -> {
            PlaybackService.setSleep(getContext(), mode, safeMinutes, !"off".equals(mode) && shutdownPc);
            notifyListeners("playback", controller != null ? playbackState(controller) : emptyPlayback());
            call.resolve();
        });
    }

    @PluginMethod public void setSleepShutdown(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        if (enabled && new PairingStore(getContext()).load() == null) {
            call.reject("请先配对电脑后再开启定时关机"); return;
        }
        handler.post(() -> {
            PlaybackService.setSleepShutdown(getContext(), enabled);
            notifyListeners("playback", controller != null ? playbackState(controller) : emptyPlayback());
            call.resolve();
        });
    }

    @PluginMethod public void getRemotePowerStatus(PluginCall call) {
        io.execute(() -> {
            final long requestEpoch;
            synchronized (this) {
                requestEpoch = pairingEpoch;
            }
            JSONObject pairing = new PairingStore(getContext()).load();
            if (pairing == null) {
                call.resolve(new JSObject()
                        .put("paired", false)
                        .put("reachable", false)
                        .put("supported", false)
                        .put("enabled", false)
                        .put("delaySec", 60)
                        .put("pending", false)
                        .put("remainingSec", 0)
                        .put("scheduledAt", JSONObject.NULL)
                        .put("requestedBy", JSONObject.NULL)
                        .put("error", ""));
                return;
            }
            try (Response response = executeGetWithReconnect("/v1/power/status")) {
                String raw = response.body() == null ? "{}" : response.body().string();
                JSONObject data = new JSONObject(raw);
                boolean epochMatched;
                synchronized (this) {
                    epochMatched = pairingEpoch == requestEpoch;
                }
                if (!epochMatched) {
                    call.resolve(new JSObject()
                            .put("paired", false)
                            .put("reachable", false)
                            .put("supported", false)
                            .put("enabled", false)
                            .put("delaySec", 60)
                            .put("pending", false)
                            .put("remainingSec", 0)
                            .put("scheduledAt", JSONObject.NULL)
                            .put("requestedBy", JSONObject.NULL)
                            .put("error", ""));
                    return;
                }
                boolean pending = data.optBoolean("pending", false);
                int delaySec = Math.max(0, data.optInt("delaySec", 60));
                int remainingSec = Math.max(0, data.optInt("remainingSec", 0));
                if (pending && remainingSec > 0) {
                    PlaybackService.syncRemoteShutdownState(
                            "scheduled",
                            remainingSec,
                            delaySec,
                            "电脑已计划关机，约 " + remainingSec + " 秒后关机。"
                    );
                } else if ("scheduled".equals(PlaybackService.getRemoteShutdownPhase())) {
                    PlaybackService.syncRemoteShutdownState("idle", 0, delaySec, "");
                }
                JSObject result = new JSObject()
                        .put("paired", true)
                        .put("reachable", true)
                        .put("supported", data.optBoolean("supported", true))
                        .put("enabled", data.optBoolean("enabled", false))
                        .put("delaySec", delaySec)
                        .put("pending", pending)
                        .put("remainingSec", remainingSec)
                        .put("scheduledAt", data.isNull("scheduledAt") ? JSONObject.NULL : data.optString("scheduledAt", null))
                        .put("requestedBy", data.isNull("requestedBy") ? JSONObject.NULL : data.optString("requestedBy", null))
                        .put("error", "");
                call.resolve(result);
            } catch (LanClient.HttpStatusException statusFailure) {
                String msg = statusFailure.status == 404
                        ? "电脑端版本过旧，请先将电脑端音境更新至最新版本。"
                        : statusFailure.status == 401
                                ? "电脑已撤销此设备授权，请重新扫码配对。"
                                : (statusFailure.getMessage() == null ? "无法查询电脑电源状态。" : statusFailure.getMessage());
                call.resolve(new JSObject()
                        .put("paired", true)
                        .put("reachable", statusFailure.status != 401)
                        .put("supported", false)
                        .put("enabled", false)
                        .put("delaySec", 60)
                        .put("pending", false)
                        .put("remainingSec", 0)
                        .put("scheduledAt", JSONObject.NULL)
                        .put("requestedBy", JSONObject.NULL)
                        .put("error", msg));
            } catch (Exception failure) {
                call.resolve(new JSObject()
                        .put("paired", true)
                        .put("reachable", false)
                        .put("supported", false)
                        .put("enabled", false)
                        .put("delaySec", 60)
                        .put("pending", false)
                        .put("remainingSec", 0)
                        .put("scheduledAt", JSONObject.NULL)
                        .put("requestedBy", JSONObject.NULL)
                        .put("error", "当前无法连接电脑，请确认处于同一局域网并开启电脑同步服务。"));
            }
        });
    }

    @PluginMethod public void cancelRemoteShutdown(PluginCall call) {
        io.execute(() -> {
            final long requestEpoch;
            synchronized (this) {
                requestEpoch = pairingEpoch;
            }
            try (Response response = executeJsonWithReconnect("POST", "/v1/power/cancel", new JSONObject())) {
                String raw = response.body() == null ? "{}" : response.body().string();
                JSONObject data = new JSONObject(raw);
                boolean epochMatched;
                synchronized (this) {
                    epochMatched = pairingEpoch == requestEpoch;
                }
                if (!epochMatched) {
                    call.reject("配对状态已变更，请重试");
                    return;
                }
                int delaySec = Math.max(0, data.optInt("delaySec", 60));
                boolean cancelled = data.optBoolean("cancelled", false);
                PlaybackService.syncRemoteShutdownState(
                        "cancelled",
                        0,
                        delaySec,
                        cancelled ? "已取消电脑关机计划。" : "电脑当前没有待执行的关机计划。"
                );
                JSObject result = new JSObject()
                        .put("paired", true)
                        .put("reachable", true)
                        .put("supported", data.optBoolean("supported", true))
                        .put("enabled", data.optBoolean("enabled", false))
                        .put("delaySec", delaySec)
                        .put("pending", false)
                        .put("remainingSec", 0)
                        .put("cancelled", cancelled)
                        .put("scheduledAt", JSONObject.NULL)
                        .put("requestedBy", JSONObject.NULL)
                        .put("error", "");
                call.resolve(result);
            } catch (Exception failure) {
                call.reject(failure.getMessage() == null ? "无法取消电脑关机计划" : failure.getMessage());
            }
        });
    }

    // ---- Floating Lyrics & Keep-Alive Methods ----

    @PluginMethod public void getFloatingLyricsState(PluginCall call) {
        call.resolve(floatingLyricsStateJson());
    }

    @PluginMethod public void setFloatingLyrics(PluginCall call) {
        boolean hasEnabled = call.getData().has("enabled");
        Boolean enabledObj = hasEnabled ? call.getBoolean("enabled") : null;
        boolean hasLocked = call.getData().has("locked");
        Boolean lockedObj = hasLocked ? call.getBoolean("locked") : null;
        boolean hasCompactContext = call.getData().has("compactContext");
        String compactContext = hasCompactContext ? call.getString("compactContext", "next") : null;
        boolean hasTheme = call.getData().has("theme");
        String theme = hasTheme ? call.getString("theme", null) : null;
        Context ctx = getContext();

        if (compactContext != null) {
            FloatingLyricsService.setCompactContext(ctx, compactContext);
        }
        if (theme != null) {
            FloatingLyricsService.setTheme(ctx, theme);
        }

        if (enabledObj == null) {
            if (lockedObj != null && FloatingLyricsService.isEnabled(ctx) && FloatingLyricsService.canDrawOverlays(ctx)) {
                FloatingLyricsService.setLocked(ctx, lockedObj);
            }
            call.resolve(floatingLyricsStateJson());
            return;
        }

        if (!enabledObj) {
            FloatingLyricsService.stop(ctx);
            call.resolve(floatingLyricsStateJson());
            return;
        }

        if (!FloatingLyricsService.canDrawOverlays(ctx)) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + ctx.getPackageName())
                );
                startActivityForResult(call, intent, "onOverlayPermissionResult");
            } catch (Exception err) {
                call.reject("请在系统设置中授予显示在其他应用上层权限：" + err.getMessage());
            }
            return;
        }

        Boolean targetLocked = lockedObj != null ? lockedObj : Boolean.FALSE;
        FloatingLyricsService.start(ctx, targetLocked);
        ensureNotificationPermissionIfNeeded();
        call.resolve(floatingLyricsStateJson());
    }

    @ActivityCallback private void onOverlayPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Context ctx = getContext();
        if (FloatingLyricsService.canDrawOverlays(ctx)) {
            Boolean lockedObj = call.getData().has("locked") ? call.getBoolean("locked") : Boolean.FALSE;
            FloatingLyricsService.start(ctx, lockedObj);
            ensureNotificationPermissionIfNeeded();
        } else {
            FloatingLyricsService.stop(ctx);
        }
        call.resolve(floatingLyricsStateJson());
    }

    @PluginMethod public void setFloatingLyricsSubtitle(PluginCall call) {
        String workId = call.getString("workId", "");
        String trackId = call.getString("trackId", "");
        String subtitleId = call.getString("subtitleId", null);
        JSArray cues = call.getArray("cues");
        FloatingLyricsService.setSubtitleOverride(getContext(), workId, trackId, subtitleId, cues);
        call.resolve();
    }

    // ---- LAN Live Subtitles Methods ----

    private static boolean isValidResourceId(String value) {
        return value != null && SAFE_ID_PATTERN.matcher(value).matches();
    }

    private static String readBoundedJsonBody(Response response, long maxBytes) throws IOException {
        if (response.body() == null) return "{}";
        long contentLength = response.body().contentLength();
        if (contentLength > maxBytes) {
            throw new IOException("实时字幕响应体积超出限制");
        }
        try (InputStream in = response.body().byteStream()) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream(
                    contentLength > 0 && contentLength <= 65536 ? (int) contentLength : 4096
            );
            byte[] buf = new byte[8192];
            long total = 0L;
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    throw new IOException("实时字幕响应体积超出限制");
                }
                out.write(buf, 0, n);
            }
            return total == 0L ? "{}" : out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static JSObject unavailableLiveStatus(String sidecarState, String reason, String error) {
        return new JSObject()
                .put("available", false)
                .put("enabled", false)
                .put("allowLanClients", false)
                .put("runtimeReady", false)
                .put("modelReady", false)
                .put("modelId", "")
                .put("sidecarState", sidecarState)
                .put("hardwareSummary", "")
                .put("reason", reason)
                .put("error", error == null ? "" : error);
    }

    private static JSObject inactiveLiveFocus(String status, String error) {
        return new JSObject()
                .put("sessionActive", false)
                .put("status", status)
                .put("seq", 0)
                .put("durationMs", 0)
                .put("bufferedUntilMs", 0)
                .put("progressPct", 0)
                .put("coveredRanges", new JSArray())
                .put("error", error == null ? "" : error);
    }

    private static JSObject emptyLiveFetch(String status, long seq, String error) {
        return new JSObject()
                .put("status", status)
                .put("seq", Math.max(0L, seq))
                .put("reset", false)
                .put("cues", new JSArray())
                .put("coveredRanges", new JSArray())
                .put("durationMs", 0)
                .put("bufferedUntilMs", 0)
                .put("progressPct", 0)
                .put("error", error == null ? "" : error);
    }

    @PluginMethod public void lanLiveSubtitleStatus(PluginCall call) {
        io.execute(() -> {
            final long requestEpoch;
            synchronized (this) {
                requestEpoch = pairingEpoch;
            }
            JSONObject pairing = new PairingStore(getContext()).load();
            if (pairing == null) {
                call.resolve(unavailableLiveStatus("offline", "unpaired", ""));
                return;
            }
            try (Response response = executeGetWithReconnect("/v1/live-subtitles/status")) {
                String raw = readBoundedJsonBody(response, 512L * 1024L);
                JSONObject data = new JSONObject(raw);
                boolean epochMatched;
                synchronized (this) {
                    epochMatched = pairingEpoch == requestEpoch;
                }
                if (!epochMatched) {
                    call.resolve(unavailableLiveStatus("offline", "stale", ""));
                    return;
                }
                call.resolve(toJsObject(data));
            } catch (LanClient.HttpStatusException statusFailure) {
                if (statusFailure.status == 404) {
                    call.resolve(unavailableLiveStatus("unsupported", "unsupported", ""));
                } else if (statusFailure.status == 403) {
                    call.resolve(unavailableLiveStatus("disabled", "disabled-by-host", "电脑端未开启局域网实时字幕"));
                } else if (statusFailure.status == 401) {
                    call.resolve(unavailableLiveStatus("unauthorized", "unauthorized", "设备授权已失效"));
                } else {
                    String msg = statusFailure.getMessage() == null ? "" : statusFailure.getMessage();
                    call.resolve(unavailableLiveStatus("error", "http-error", msg));
                }
            } catch (Exception failure) {
                call.resolve(unavailableLiveStatus("offline", "offline", ""));
            }
        });
    }

    @PluginMethod public void lanLiveSubtitleFocus(PluginCall call) {
        String workId = call.getString("workId", "");
        String trackId = call.getString("trackId", "");
        if (!isValidResourceId(workId) || !isValidResourceId(trackId)) {
            call.resolve(inactiveLiveFocus("error", "无效的音轨标识"));
            return;
        }
        String path = "/v1/works/" + workId + "/tracks/" + trackId + "/live-subtitles/focus";
        if (!LanClient.validPath(path)) {
            call.resolve(inactiveLiveFocus("error", "无效的实时字幕地址"));
            return;
        }
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        Double rawPos = call.getDouble("positionMs", 0.0);
        long positionMs = (rawPos != null && Double.isFinite(rawPos)) ? Math.max(0L, Math.round(rawPos)) : 0L;
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        boolean seek = Boolean.TRUE.equals(call.getBoolean("seek", false));
        boolean unload = Boolean.TRUE.equals(call.getBoolean("unload", false));
        String channelMode = call.getString("channelMode", null);
        JSONObject payload;
        try {
            payload = new JSONObject()
                    .put("enabled", enabled)
                    .put("positionMs", positionMs)
                    .put("playing", playing)
                    .put("seek", seek);
            if (!enabled && unload) {
                payload.put("unload", true);
            }
            if ("dual-merge".equals(channelMode) || "mono".equals(channelMode)
                    || "left".equals(channelMode) || "right".equals(channelMode)) {
                payload.put("channelMode", channelMode);
            }
        } catch (Exception err) {
            call.resolve(inactiveLiveFocus("error", "请求参数无效"));
            return;
        }
        io.execute(() -> {
            final long requestEpoch;
            synchronized (this) {
                requestEpoch = pairingEpoch;
            }
            JSONObject pairing = new PairingStore(getContext()).load();
            if (pairing == null) {
                call.resolve(inactiveLiveFocus("offline", ""));
                return;
            }
            try (Response response = executeJsonWithReconnect("POST", path, payload)) {
                String raw = readBoundedJsonBody(response, 1024L * 1024L);
                JSONObject data = new JSONObject(raw);
                boolean epochMatched;
                synchronized (this) {
                    epochMatched = pairingEpoch == requestEpoch;
                }
                if (!epochMatched) {
                    call.resolve(inactiveLiveFocus("offline", ""));
                    return;
                }
                call.resolve(toJsObject(data));
            } catch (LanClient.HttpStatusException statusFailure) {
                if (statusFailure.status == 404) {
                    call.resolve(inactiveLiveFocus("unsupported", ""));
                } else if (statusFailure.status == 403) {
                    String msg = statusFailure.getMessage() != null && !statusFailure.getMessage().isEmpty()
                            ? statusFailure.getMessage()
                            : "电脑端未开启局域网实时字幕";
                    call.resolve(inactiveLiveFocus("disabled", msg));
                } else {
                    String msg = statusFailure.getMessage() == null ? "实时字幕请求失败" : statusFailure.getMessage();
                    call.resolve(inactiveLiveFocus("error", msg));
                }
            } catch (Exception failure) {
                call.resolve(inactiveLiveFocus("offline", ""));
            }
        });
    }

    @PluginMethod public void lanLiveSubtitleFetch(PluginCall call) {
        String workId = call.getString("workId", "");
        String trackId = call.getString("trackId", "");
        Double rawSeq = call.getDouble("afterSeq", 0.0);
        long safeSeq = (rawSeq != null && Double.isFinite(rawSeq))
                ? Math.max(0L, Math.min(MAX_LIVE_SUBTITLE_SEQ, (long) Math.floor(rawSeq)))
                : 0L;
        if (!isValidResourceId(workId) || !isValidResourceId(trackId)) {
            call.resolve(emptyLiveFetch("error", safeSeq, "无效的音轨标识"));
            return;
        }
        String path = "/v1/works/" + workId + "/tracks/" + trackId + "/live-subtitles?afterSeq=" + safeSeq;
        if (!LanClient.validPath(path)) {
            call.resolve(emptyLiveFetch("error", safeSeq, "无效的实时字幕地址"));
            return;
        }
        io.execute(() -> {
            final long requestEpoch;
            synchronized (this) {
                requestEpoch = pairingEpoch;
            }
            JSONObject pairing = new PairingStore(getContext()).load();
            if (pairing == null) {
                call.resolve(emptyLiveFetch("offline", safeSeq, ""));
                return;
            }
            try (Response response = executeGetWithReconnect(path)) {
                String raw = readBoundedJsonBody(response, MAX_LIVE_SUBTITLE_JSON_BYTES);
                JSONObject data = new JSONObject(raw);
                boolean epochMatched;
                synchronized (this) {
                    epochMatched = pairingEpoch == requestEpoch;
                }
                if (!epochMatched) {
                    call.resolve(emptyLiveFetch("offline", safeSeq, ""));
                    return;
                }
                call.resolve(toJsObject(data));
            } catch (LanClient.HttpStatusException statusFailure) {
                if (statusFailure.status == 404) {
                    call.resolve(emptyLiveFetch("unsupported", safeSeq, ""));
                } else if (statusFailure.status == 403) {
                    call.resolve(emptyLiveFetch("disabled", safeSeq, "电脑端未开启局域网实时字幕"));
                } else {
                    String msg = statusFailure.getMessage() == null ? "实时字幕拉取失败" : statusFailure.getMessage();
                    call.resolve(emptyLiveFetch("error", safeSeq, msg));
                }
            } catch (Exception failure) {
                call.resolve(emptyLiveFetch("offline", safeSeq, ""));
            }
        });
    }

    @PluginMethod public void requestBatteryOptimizationExemption(PluginCall call) {
        Context ctx = getContext();
        if (FloatingLyricsService.isIgnoringBatteryOptimizations(ctx) || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            call.resolve(floatingLyricsStateJson());
            return;
        }
        try {
            Intent intent = new Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + ctx.getPackageName())
            );
            startActivityForResult(call, intent, "onBatteryOptimizationResult");
        } catch (ActivityNotFoundException unused) {
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                startActivityForResult(call, fallback, "onBatteryOptimizationResult");
            } catch (Exception err) {
                call.reject("无法打开电池优化设置：" + err.getMessage());
            }
        } catch (Exception err) {
            call.reject("无法请求后台保活权限：" + err.getMessage());
        }
    }

    @ActivityCallback private void onBatteryOptimizationResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        call.resolve(floatingLyricsStateJson());
    }

    @PluginMethod public void getUpdateState(PluginCall call) {
        call.resolve(buildUpdateStateJson());
    }

    @PluginMethod public void checkForUpdates(PluginCall call) {
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));
        synchronized (updateStateLock) {
            if ("checking".equals(updatePhase)) {
                // A manual request during the startup check should get its final result, including errors.
                if (!silent) manualUpdateCheck = true;
                try {
                    updateCheckIo.execute(() -> call.resolve(buildUpdateStateJson()));
                } catch (RuntimeException ignored) {
                    call.resolve(buildUpdateStateJson());
                }
                return;
            }
            if ("downloading".equals(updatePhase)
                    || "verifying".equals(updatePhase) || "installing".equals(updatePhase)) {
                call.resolve(buildUpdateStateJson());
                return;
            }
            manualUpdateCheck = !silent;
            emitUpdateState("checking", 0L, 0L, null, "");
        }
        updateCheckIo.execute(() -> {
            try {
                AppUpdater.UpdateInfo found = AppUpdater.checkForUpdates(BuildConfig.VERSION_NAME, activeCheckCall);
                synchronized (updateStateLock) {
                    if (!"checking".equals(updatePhase)) {
                        handler.post(() -> call.resolve(buildUpdateStateJson()));
                        return;
                    }
                    AppUpdater.UpdateInfo previous = activeUpdateInfo;
                    if (found == null || previous == null || !found.assetUrl.equals(previous.assetUrl)
                            || found.assetSha256 == null || !found.assetSha256.equals(previous.assetSha256)) {
                        pendingInstallApk = null;
                    }
                    activeUpdateInfo = found;
                    emitUpdateState(found == null ? "up-to-date" : "available", 0L, 0L, null, "");
                }
                handler.post(() -> call.resolve(buildUpdateStateJson()));
            } catch (Exception err) {
                synchronized (updateStateLock) {
                    if (!"checking".equals(updatePhase)) {
                        handler.post(() -> call.resolve(buildUpdateStateJson()));
                        return;
                    }
                    if (!manualUpdateCheck) {
                        emitUpdateState(activeUpdateInfo != null ? "available" : "idle", 0L, 0L, null, "");
                    } else {
                        String msg = err.getMessage() != null && !err.getMessage().isEmpty()
                                ? err.getMessage()
                                : "检查更新失败";
                        emitUpdateState("error", 0L, 0L, null, msg);
                    }
                }
                handler.post(() -> call.resolve(buildUpdateStateJson()));
            }
        });
    }

    @PluginMethod public void startUpdate(PluginCall call) {
        if ("checking".equals(updatePhase) || "downloading".equals(updatePhase)
                || "verifying".equals(updatePhase) || "installing".equals(updatePhase)) {
            call.resolve(buildUpdateStateJson());
            return;
        }
        AppUpdater.UpdateInfo target = activeUpdateInfo;
        if (target == null) {
            emitUpdateState("error", 0L, 0L, null, "暂无可下载的更新");
            call.resolve(buildUpdateStateJson());
            return;
        }
        final long gen;
        final AtomicBoolean taskCancelled = new AtomicBoolean(false);
        final AtomicReference<Call> taskCall = new AtomicReference<>();
        final AppUpdater.DownloadCancelGroup taskCancelGroup = new AppUpdater.DownloadCancelGroup(taskCancelled);
        final File verified;
        synchronized (updateStateLock) {
            if ("checking".equals(updatePhase) || "downloading".equals(updatePhase)
                    || "verifying".equals(updatePhase) || "installing".equals(updatePhase)) {
                call.resolve(buildUpdateStateJson());
                return;
            }
            if (activeUpdateInfo == null) {
                emitUpdateState("error", 0L, 0L, null, "暂无可下载的更新");
                call.resolve(buildUpdateStateJson());
                return;
            }
            gen = updateGeneration.incrementAndGet();
            activeUpdateCancelled = taskCancelled;
            activeDownloadCall = taskCall;
            activeDownloadCancelGroup = taskCancelGroup;
            activeDownloadGen = gen;
            verified = pendingInstallApk;
            if (verified != null && verified.isFile()) {
                emitUpdateState("installing", 0L, 0L, 100, "");
            } else {
                pendingInstallApk = null;
                emitUpdateState("downloading", 0L, activeUpdateInfo.assetSize, null, "");
            }
        }
        final String subdir = "gen-" + gen;
        if (verified != null && verified.isFile()) {
            handler.post(() -> launchApkInstallerOrRequestPerm(call, verified, gen, taskCancelled));
            return;
        }
        updateDownloadIo.execute(() -> {
            synchronized (updateStateLock) {
                if (gen != updateGeneration.get() || taskCancelled.get()) {
                    handler.post(() -> call.resolve(buildUpdateStateJson()));
                    return;
                }
            }
            try {
                File apk = AppUpdater.downloadAndVerifyApk(
                        getContext(),
                        target,
                        (received, total, percent) -> {
                            synchronized (updateStateLock) {
                                if (gen == updateGeneration.get() && !taskCancelled.get()) {
                                    emitUpdateState(Integer.valueOf(100).equals(percent) ? "verifying" : "downloading",
                                            received, total, percent, "");
                                }
                            }
                        },
                        taskCancelGroup,
                        taskCancelled,
                        taskCall,
                        null,
                        AppUpdater.BUILT_IN_MIRRORS,
                        AppUpdater.MIRRORHUB_LIST_URLS,
                        AppUpdater.DEFAULT_DOWNLOAD_POLICY,
                        subdir
                );
                synchronized (updateStateLock) {
                    if (gen != updateGeneration.get() || taskCancelled.get()) {
                        AppUpdater.cleanupUpdateSubdir(getContext(), subdir);
                        handler.post(() -> call.resolve(buildUpdateStateJson()));
                        return;
                    }
                    pendingInstallApk = apk;
                }
                handler.post(() -> launchApkInstallerOrRequestPerm(call, apk, gen, taskCancelled));
            } catch (Exception err) {
                synchronized (updateStateLock) {
                    if (gen != updateGeneration.get()) {
                        AppUpdater.cleanupUpdateSubdir(getContext(), subdir);
                        handler.post(() -> call.resolve(buildUpdateStateJson()));
                        return;
                    }
                    if (taskCancelled.get()) {
                        emitUpdateState(activeUpdateInfo != null ? "available" : "idle", 0L, 0L, null, "");
                    } else {
                        String msg = err.getMessage() != null && !err.getMessage().isEmpty()
                                ? err.getMessage()
                                : "更新下载失败";
                        emitUpdateState("error", 0L, 0L, null, msg);
                    }
                }
                handler.post(() -> call.resolve(buildUpdateStateJson()));
            }
        });
    }

    @PluginMethod public void cancelUpdate(PluginCall call) {
        final long prevGen;
        final AppUpdater.DownloadCancelGroup prevGroup;
        final AtomicBoolean prevCancelled;
        final AtomicReference<Call> prevCallRef;
        synchronized (updateStateLock) {
            if (!"downloading".equals(updatePhase) && !"verifying".equals(updatePhase)) {
                call.resolve(buildUpdateStateJson());
                return;
            }
            prevGen = activeDownloadGen;
            updateGeneration.incrementAndGet();
            prevGroup = activeDownloadCancelGroup;
            prevCancelled = activeUpdateCancelled;
            prevCallRef = activeDownloadCall;
            pendingInstallApk = null;
            emitUpdateState(activeUpdateInfo != null ? "available" : "idle", 0L, 0L, null, "");
        }
        if (prevGroup != null) prevGroup.cancelAll();
        if (prevCancelled != null) prevCancelled.set(true);
        Call activeCall = prevCallRef != null ? prevCallRef.getAndSet(null) : null;
        if (activeCall != null) activeCall.cancel();
        if (prevGen > 0L) {
            final String staleSubdir = "gen-" + prevGen;
            try {
                updateCheckIo.execute(() -> AppUpdater.cleanupUpdateSubdir(getContext(), staleSubdir));
            } catch (RuntimeException ignored) {}
        }
        call.resolve(buildUpdateStateJson());
    }

    private void launchApkInstallerOrRequestPerm(PluginCall call, File apk, long gen, AtomicBoolean taskCancelled) {
        if (gen != updateGeneration.get() || taskCancelled.get()) {
            call.resolve(buildUpdateStateJson());
            return;
        }
        if (apk == null || !apk.isFile()) {
            pendingInstallApk = null;
            emitUpdateState("error", 0L, 0L, null, "安装包已被清理，请重新下载");
            call.resolve(buildUpdateStateJson());
            return;
        }
        Context ctx = getContext();
        emitUpdateState("installing", 0L, 0L, 100, "");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                );
                startActivityForResult(call, permIntent, "onInstallPermissionResult");
            } catch (Exception err) {
                emitUpdateState("error", 0L, 0L, null, "无法打开安装权限设置：" + err.getMessage());
                call.resolve(buildUpdateStateJson());
            }
            return;
        }
        try {
            Intent installIntent = AppUpdater.buildInstallIntent(ctx, apk);
            Activity activity = getActivity();
            if (activity != null) activity.startActivity(installIntent);
            else ctx.startActivity(installIntent);
            emitUpdateState(activeUpdateInfo != null ? "available" : "idle", 0L, 0L, null, "");
            call.resolve(buildUpdateStateJson());
        } catch (Exception err) {
            emitUpdateState("error", 0L, 0L, null, "无法启动系统安装程序：" + err.getMessage());
            call.resolve(buildUpdateStateJson());
        }
    }

    @ActivityCallback private void onInstallPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Context ctx = getContext();
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ctx.getPackageManager().canRequestPackageInstalls();
        if (granted) {
            final File verified;
            final long gen;
            final AtomicBoolean cancelled;
            synchronized (updateStateLock) {
                verified = pendingInstallApk;
                gen = updateGeneration.get();
                cancelled = activeUpdateCancelled;
            }
            launchApkInstallerOrRequestPerm(call, verified, gen, cancelled);
            return;
        }
        emitUpdateState("error", 0L, 0L, null, "请允许音境安装应用，返回后继续安装");
        call.resolve(buildUpdateStateJson());
    }

    private JSObject buildUpdateStateJson() {
        synchronized (updateStateLock) {
            JSObject obj = new JSObject();
            obj.put("phase", updatePhase);
            obj.put("currentVersion", BuildConfig.VERSION_NAME);
            File verified = pendingInstallApk;
            obj.put("readyToInstall", verified != null && verified.isFile());
            obj.put("receivedBytes", updateReceivedBytes);
            obj.put("totalBytes", updateTotalBytes);
            obj.put("percent", updatePercent == null ? JSONObject.NULL : updatePercent);
            obj.put("error", updateError == null ? "" : updateError);
            AppUpdater.UpdateInfo info = activeUpdateInfo;
            if (info == null) {
                obj.put("update", JSONObject.NULL);
            } else {
                JSObject u = new JSObject();
                u.put("currentVersion", info.currentVersion);
                u.put("latestVersion", info.latestVersion);
                u.put("tagName", info.tagName);
                u.put("releaseUrl", info.releaseUrl);
                u.put("notes", info.notes);
                u.put("publishedAt", info.publishedAt);
                u.put("assetName", info.assetName);
                u.put("assetSize", info.assetSize);
                obj.put("update", u);
            }
            return obj;
        }
    }

    private void emitUpdateState(String phase, long receivedBytes, long totalBytes, Integer percent, String error) {
        final JSObject snapshot;
        synchronized (updateStateLock) {
            updatePhase = phase;
            updateReceivedBytes = receivedBytes;
            updateTotalBytes = totalBytes;
            updatePercent = percent;
            updateError = error == null ? "" : error;
            snapshot = buildUpdateStateJson();
        }
        handler.post(() -> notifyListeners("updateState", snapshot));
    }

    private void ensureNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        Context ctx = getContext();
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        Activity activity = getActivity();
        if (activity != null) {
            ActivityCompat.requestPermissions(activity, new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIFICATIONS);
        }
    }

    private void emitFloatingLyrics() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post(this::emitFloatingLyrics);
            return;
        }
        notifyListeners("floatingLyrics", floatingLyricsStateJson());
    }

    private JSObject floatingLyricsStateJson() {
        Context ctx = getContext();
        return new JSObject()
                .put("enabled", FloatingLyricsService.isEnabled(ctx))
                .put("locked", FloatingLyricsService.isLocked(ctx))
                .put("overlayGranted", FloatingLyricsService.canDrawOverlays(ctx))
                .put("ignoringBatteryOptimizations", FloatingLyricsService.isIgnoringBatteryOptimizations(ctx))
                .put("compactContext", FloatingLyricsService.getCompactContext(ctx))
                .put("theme", FloatingLyricsService.getTheme(ctx));
    }

    // ---- Local Library Plugin Methods ----

    @PluginMethod public void localGetLibrary(PluginCall call) {
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.getLibrary()));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localPickRoot(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "onPickRootResult");
        } catch (Exception err) {
            call.reject("无法打开文件夹选择器：" + err.getMessage());
        }
    }

    @ActivityCallback private void onPickRootResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("cancelled");
            return;
        }
        Uri treeUri = result.getData().getData();
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.addRootUri(treeUri)));
            } catch (Exception err) {
                call.reject(err.getMessage());
            }
        });
    }

    @PluginMethod public void localRemoveRoot(PluginCall call) {
        String rootId = call.getString("rootId", "");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.removeRoot(rootId)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localRemoveWorks(PluginCall call) {
        List<String> workIds = stringListArg(call, "workIds");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.removeWorks(workIds)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localRestoreIgnoredWorks(PluginCall call) {
        List<String> workIds = stringListArg(call, "workIds");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.restoreIgnoredWorks(workIds)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localDeleteWorks(PluginCall call) {
        List<String> workIds = stringListArg(call, "workIds");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.deleteWorks(workIds)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    private static List<String> stringListArg(PluginCall call, String key) {
        JSArray arr = call.getArray(key);
        List<String> out = new ArrayList<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String value = arr.optString(i, "");
                if (!value.trim().isEmpty()) out.add(value.trim());
            }
        }
        return out;
    }

    @PluginMethod public void localRescan(PluginCall call) {
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.rescanAll()));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localGetEntries(PluginCall call) {
        String workId = call.getString("workId", "");
        io.execute(() -> {
            try {
                JSONObject out = new JSONObject().put("entries", localStore.getEntries(workId));
                call.resolve(toJsObject(out));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localGetText(PluginCall call) {
        String workId = call.getString("workId", "");
        String entryId = call.getString("entryId", "");
        io.execute(() -> {
            try {
                String text = localStore.getText(workId, entryId);
                call.resolve(new JSObject().put("text", text));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localGetTrackSubtitles(PluginCall call) {
        String workId = call.getString("workId", "");
        String trackId = call.getString("trackId", "");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.getTrackSubtitles(workId, trackId)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localGetSubtitle(PluginCall call) {
        String workId = call.getString("workId", "");
        String subtitleId = call.getString("subtitleId", "");
        io.execute(() -> {
            try {
                call.resolve(toJsObject(localStore.getSubtitle(workId, subtitleId)));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localUpdateWork(PluginCall call) {
        String workId = call.getString("workId", "");
        JSObject patch = call.getObject("patch");
        if (patch == null) { call.reject("缺少更新内容"); return; }
        io.execute(() -> {
            try {
                JSONObject work = localStore.updateWork(workId, patch);
                call.resolve(new JSObject().put("work", toJsObject(work)).put("library", toJsObject(localStore.getLibrary())));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localPickCover(PluginCall call) {
        String workId = call.getString("workId", "");
        if (workId.isEmpty()) { call.reject("缺少作品标识"); return; }
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            startActivityForResult(call, intent, "onPickCoverResult");
        } catch (Exception err) {
            call.reject("无法打开图片选择器：" + err.getMessage());
        }
    }

    @ActivityCallback private void onPickCoverResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("cancelled");
            return;
        }
        String workId = call.getString("workId", "");
        Uri imageUri = result.getData().getData();
        io.execute(() -> {
            try {
                JSONObject work = localStore.setCoverFromUri(workId, imageUri);
                call.resolve(new JSObject().put("work", toJsObject(work)).put("library", toJsObject(localStore.getLibrary())));
            } catch (Exception err) {
                call.reject(err.getMessage());
            } catch (OutOfMemoryError oom) {
                call.reject("封面图片解码内存不足");
            }
        });
    }

    @PluginMethod public void localCreatePlaylist(PluginCall call) {
        String name = call.getString("name", "");
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.createPlaylist(name))); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localRenamePlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String name = call.getString("name", "");
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.renamePlaylist(playlistId, name))); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localDeletePlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.deletePlaylist(playlistId))); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localAddWorkToPlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String workId = call.getString("workId", "");
        JSArray workIds = call.getArray("workIds");
        io.execute(() -> {
            try {
                List<String> cleanIds = new ArrayList<>();
                if (workIds != null && workIds.length() > 0) {
                    for (int i = 0; i < workIds.length(); i++) {
                        String wid = workIds.optString(i, "");
                        if (!wid.isEmpty()) cleanIds.add(wid);
                    }
                } else if (!workId.isEmpty()) {
                    cleanIds.add(workId);
                }
                JSONObject lib = localStore.addWorksToPlaylist(playlistId, cleanIds);
                call.resolve(toJsObject(lib));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localRemoveWorkFromPlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String workId = call.getString("workId", "");
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.removeWorkFromPlaylist(playlistId, workId))); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    private void executeLanPlaylistMutation(PluginCall call, String method, String path, JSONObject body) {
        if (!LanClient.validPath(path)) { call.reject("无效的播放列表地址"); return; }
        io.execute(() -> {
            try (Response response = executeJsonWithReconnect(method, path, body)) {
                if (response.body() == null) throw new IOException("电脑没有返回内容");
                call.resolve(toJsObject(new JSONObject(response.body().string())));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void lanCreatePlaylist(PluginCall call) {
        String name = call.getString("name", "");
        try {
            executeLanPlaylistMutation(call, "POST", "/v1/playlists", new JSONObject().put("name", name));
        } catch (Exception err) { call.reject(err.getMessage()); }
    }

    @PluginMethod public void lanRenamePlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String name = call.getString("name", "");
        try {
            executeLanPlaylistMutation(call, "PATCH", "/v1/playlists/" + playlistId, new JSONObject().put("name", name));
        } catch (Exception err) { call.reject(err.getMessage()); }
    }

    @PluginMethod public void lanDeletePlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        executeLanPlaylistMutation(call, "DELETE", "/v1/playlists/" + playlistId, null);
    }

    @PluginMethod public void lanAddWorkToPlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String workId = call.getString("workId", "");
        JSArray workIds = call.getArray("workIds");
        try {
            JSONArray ids = new JSONArray();
            if (workIds != null && workIds.length() > 0) {
                for (int i = 0; i < workIds.length(); i++) {
                    String wid = workIds.optString(i, "");
                    if (!wid.isEmpty()) ids.put(wid);
                }
            } else if (!workId.isEmpty()) {
                ids.put(workId);
            }
            executeLanPlaylistMutation(call, "POST", "/v1/playlists/" + playlistId + "/works", new JSONObject().put("workIds", ids));
        } catch (Exception err) { call.reject(err.getMessage()); }
    }

    @PluginMethod public void lanRemoveWorkFromPlaylist(PluginCall call) {
        String playlistId = call.getString("playlistId", "");
        String workId = call.getString("workId", "");
        executeLanPlaylistMutation(call, "DELETE", "/v1/playlists/" + playlistId + "/works/" + workId, null);
    }

    @PluginMethod public void localSyncMetadata(PluginCall call) {
        String workId = call.getString("workId", "");
        boolean force = Boolean.TRUE.equals(call.getBoolean("force", true));
        syncIo.execute(() -> {
            try {
                JSONObject work = localStore.syncWorkMetadata(workId, force);
                call.resolve(new JSObject().put("work", toJsObject(work)).put("library", toJsObject(localStore.getLibrary())));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localBatchSyncMetadata(PluginCall call) {
        JSArray arr = call.getArray("workIds");
        boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        List<String> ids = new ArrayList<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "");
                if (!id.isEmpty()) ids.add(id);
            }
        }
        syncIo.execute(() -> {
            try {
                JSONObject res = localStore.batchSyncMetadata(ids, force, (completed, total, wid, title, status) -> {
                    JSObject evt = new JSObject()
                            .put("completed", completed)
                            .put("total", total)
                            .put("workId", wid)
                            .put("title", title)
                            .put("status", status);
                    handler.post(() -> notifyListeners("batchSyncProgress", evt));
                });
                call.resolve(toJsObject(res));
            } catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localClearMetadataCache(PluginCall call) {
        io.execute(() -> {
            localStore.clearMetadataCache();
            call.resolve();
        });
    }

    @PluginMethod public void localClearFingerprintCache(PluginCall call) {
        io.execute(() -> {
            try {
                localStore.clearFingerprintCache();
                call.resolve();
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "清理指纹缓存失败");
            }
        });
    }

    @PluginMethod public void localGetSettings(PluginCall call) {
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.getSettings())); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localSaveSettings(PluginCall call) {
        JSObject patch = call.getData();
        io.execute(() -> {
            try { call.resolve(toJsObject(localStore.saveSettings(patch))); }
            catch (Exception err) { call.reject(err.getMessage()); }
        });
    }

    @PluginMethod public void localImage(PluginCall call) {
        String path = call.getString("path", "");
        boolean defaultThumb = path.startsWith("local://cover/") || path.endsWith("/thumb");
        boolean thumb = call.getData().has("thumb")
                ? Boolean.TRUE.equals(call.getBoolean("thumb", defaultThumb))
                : defaultThumb;
        imageIo.execute(() -> {
            try {
                File f = localStore.getImageFile(path, thumb);
                call.resolve(new JSObject().put("fileUri", Uri.fromFile(f).toString()));
            } catch (Exception err) {
                call.reject(err.getMessage());
            } catch (OutOfMemoryError oom) {
                call.reject("图片解码内存不足");
            }
        });
    }

    // ---- Internal LAN & MediaController helpers ----

    private static JSObject toJsObject(JSONObject json) throws Exception {
        return JSObject.fromJSONObject(json);
    }

    private synchronized LanClient pairedClient() throws Exception {
        JSONObject pairing = new PairingStore(getContext()).load();
        if (pairing == null) throw new IllegalStateException("请先与电脑配对");
        String key = pairing.getString("host") + ":" + pairing.getInt("port") + ":" + pairing.getString("fingerprint") + ":" + pairing.getString("token");
        if (activeClient == null || !key.equals(activeClientKey)) {
            LanClient prev = activeClient;
            activeClient = new LanClient(pairing);
            activeClientKey = key;
            if (prev != null) prev.close();
        }
        return activeClient;
    }

    private Response executeGetWithReconnect(String path) throws Exception {
        return executeGetWithReconnect(path, null);
    }

    private Response executeGetWithReconnect(String path, String ifNoneMatch) throws Exception {
        final LanClient client;
        final long requestEpoch;
        synchronized (this) {
            client = pairedClient();
            requestEpoch = pairingEpoch;
        }
        try {
            return client.get(path, ifNoneMatch);
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException networkFailure) {
            if (tryRediscoverComputer(client, requestEpoch)) {
                final LanClient retryClient;
                synchronized (this) {
                    if (pairingEpoch != requestEpoch) throw networkFailure;
                    retryClient = pairedClient();
                }
                return retryClient.get(path, ifNoneMatch);
            }
            throw networkFailure;
        }
    }

    private Response executeJsonWithReconnect(String method, String path, JSONObject body) throws Exception {
        final LanClient client;
        final long requestEpoch;
        synchronized (this) {
            client = pairedClient();
            requestEpoch = pairingEpoch;
        }
        try {
            return client.requestJson(method, path, body);
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException networkFailure) {
            boolean isNonIdempotentCreate = "POST".equals(method) && "/v1/playlists".equals(path);
            if (!isNonIdempotentCreate && tryRediscoverComputer(client, requestEpoch)) {
                final LanClient retryClient;
                synchronized (this) {
                    if (pairingEpoch != requestEpoch) throw networkFailure;
                    retryClient = pairedClient();
                }
                return retryClient.requestJson(method, path, body);
            }
            throw networkFailure;
        }
    }

    private boolean tryRediscoverComputer(LanClient failedClient, long requestEpoch) {
        synchronized (rediscoverLock) {
            final LanClient current;
            final boolean epochChanged;
            synchronized (this) {
                current = activeClient;
                epochChanged = pairingEpoch != requestEpoch;
            }
            if (epochChanged) return false;
            if (current != null && current != failedClient) return true;
            long now = SystemClock.elapsedRealtime();
            if (now - lastRediscoverAttemptMs < REDISCOVER_COOLDOWN_MS) return false;
            lastRediscoverAttemptMs = now;
            try {
                PairingStore store = new PairingStore(getContext());
                JSONObject pairing = store.load();
                if (pairing == null) return false;
                String fingerprint = pairing.optString("fingerprint", "");
                LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
                if (found == null) return false;
                JSONObject candidatePairing = new JSONObject(pairing.toString());
                candidatePairing.put("host", found.host);
                candidatePairing.put("port", found.port);
                LanClient probe = new LanClient(candidatePairing);
                boolean adopted = false;
                try {
                    try (Response verification = probe.get("/v1/library")) {
                        if (!verification.isSuccessful()) return false;
                    }
                    synchronized (this) {
                        if (pairingEpoch != requestEpoch || activeClient != failedClient) {
                            return false;
                        }
                        if (!store.updateHostPortIfMatches(
                                fingerprint,
                                pairing.optString("deviceId", ""),
                                pairing.optString("token", ""),
                                found.host,
                                found.port)) {
                            return false;
                        }
                        activeClient = probe;
                        activeClientKey = candidatePairing.getString("host") + ":" + candidatePairing.getInt("port") + ":" + fingerprint + ":" + candidatePairing.getString("token");
                        adopted = true;
                    }
                    if (failedClient != null) failedClient.close();
                    return true;
                } finally {
                    if (!adopted) probe.close();
                }
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    private void withController(PluginCall call, ControllerAction action) {
        handler.post(() -> {
            if (controller != null) { action.accept(controller); return; }
            if (controllerFuture == null) {
                SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
                controllerFuture = new MediaController.Builder(getContext(), token).buildAsync();
            }
            ListenableFuture<MediaController> future = controllerFuture;
            future.addListener(() -> {
                if (controllerFuture != future) return;
                try {
                    controller = future.get();
                    controller.removeListener(playerListener);
                    controller.addListener(playerListener);
                    action.accept(controller);
                } catch (Exception failure) {
                    if (controllerFuture == future) controllerFuture = null;
                    controller = null;
                    call.reject("播放器无法启动：" + failure.getMessage());
                }
            }, ContextCompat.getMainExecutor(getContext()));
        });
    }

    private void releaseController() {
        if (Looper.myLooper() != Looper.getMainLooper()) { handler.post(this::releaseController); return; }
        if (controller != null) { controller.removeListener(playerListener); controller = null; }
        if (controllerFuture != null) { MediaController.releaseFuture(controllerFuture); controllerFuture = null; }
    }

    private void emitPlayback() {
        emitPlayback(false, false);
    }

    private void emitPlayback(boolean force) {
        emitPlayback(force, force);
    }

    private void emitPlayback(boolean force, boolean includeQueue) {
        if (Looper.myLooper() != Looper.getMainLooper()) { handler.post(() -> emitPlayback(force, includeQueue)); return; }
        String powerPhase = PlaybackService.getRemoteShutdownPhase();
        boolean emitted = false;
        if (controller != null) {
            notifyListeners("playback", playbackState(controller, includeQueue));
            emitted = true;
        } else if (force || !"off".equals(PlaybackService.getSleepMode()) || !"idle".equals(powerPhase)) {
            notifyListeners("playback", emptyPlayback());
            emitted = true;
        }
        if (emitted) lastEmittedPowerPhase = powerPhase;
    }

    private JSObject playbackState(MediaController media) {
        return playbackState(media, false);
    }

    private JSObject playbackState(MediaController media, boolean includeQueue) {
        SharedPreferences prefs = getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE);
        String source = prefs.getString("playSource", "local");
        MediaItem item = media.getCurrentMediaItem();
        VideoSource video = item == null ? null : VideoSource.fromMediaId(item.mediaId);
        if (video != null) source = video.source;
        String[] ids = video != null ? new String[]{video.workId, video.entryId}
                : item == null ? new String[0] : item.mediaId.split(":", 2);

        String errorMsg = null;
        if (media.getPlayerError() != null) {
            errorMsg = video != null ? "视频播放中断，请打开画面重试。" : "local".equals(source)
                    ? "本地音频读取失败，请检查文件权限后重试。"
                    : "播放中断。请确认电脑仍在运行、手机连接同一 Wi-Fi，然后重试。";
        }

        PlaybackService service = PlaybackService.current();
        String videoCoverPath = prefs.getString("videoCoverPath", "");
        String resolvedCoverPath = video == null
                ? prefs.getString("coverPath", null)
                : (videoCoverPath != null && !videoCoverPath.isEmpty() ? videoCoverPath : null);
        JSObject out = new JSObject()
                .put("workId", ids.length == 2 ? ids[0] : JSONObject.NULL)
                .put("entryId", ids.length == 2 ? ids[1] : JSONObject.NULL)
                .put("source", source)
                .put("title", item == null || item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString())
                .put("artist", item == null || item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString())
                .put("video", video != null)
                .put("videoListening", video != null && service != null && service.isVideoListening())
                .put("coverPath", resolvedCoverPath == null ? JSONObject.NULL : resolvedCoverPath)
                .put("playing", video == null ? media.isPlaying() : media.getPlayWhenReady()
                        && media.getPlaybackState() != Player.STATE_ENDED && media.getPlayerError() == null)
                .put("error", errorMsg == null ? JSONObject.NULL : errorMsg)
                .put("positionMs", Math.max(0, media.getCurrentPosition()))
                .put("durationMs", Math.max(0, media.getDuration()))
                .put("index", Math.max(0, media.getCurrentMediaItemIndex()))
                .put("repeatMode", media.getRepeatMode())
                .put("shuffle", media.getShuffleModeEnabled())
                .put("speed", media.getPlaybackParameters().speed)
                .put("count", media.getMediaItemCount())
                .put("sleepMode", PlaybackService.getSleepMode())
                .put("sleepRemainingMs", PlaybackService.getSleepRemainingMs())
                .put("sleepShutdownPc", PlaybackService.isSleepShutdownPc())
                .put("remoteShutdownPhase", PlaybackService.getRemoteShutdownPhase())
                .put("remoteShutdownRemainingSec", PlaybackService.getRemoteShutdownRemainingSec())
                .put("remoteShutdownMessage", PlaybackService.getRemoteShutdownMessage());

        if (includeQueue) {
            JSArray queue = new JSArray();
            int count = video == null ? Math.min(media.getMediaItemCount(), 1000) : 0;
            for (int i = 0; i < count; i++) {
                MediaItem mi = media.getMediaItemAt(i);
                String[] qIds = mi.mediaId.split(":", 2);
                queue.put(new JSObject()
                        .put("workId", qIds.length == 2 ? qIds[0] : "")
                        .put("entryId", qIds.length == 2 ? qIds[1] : "")
                        .put("title", mi.mediaMetadata.title == null ? "" : mi.mediaMetadata.title.toString())
                        .put("artist", mi.mediaMetadata.artist == null ? "" : mi.mediaMetadata.artist.toString()));
            }
            out.put("queue", queue);
        }
        return out;
    }

    private JSObject emptyPlayback() {
        SharedPreferences prefs = getContext().getSharedPreferences(PlaybackService.PREFS_NAME, Context.MODE_PRIVATE);
        return new JSObject().put("workId", JSONObject.NULL).put("entryId", JSONObject.NULL)
                .put("source", prefs.getString("playSource", "local"))
                .put("title", "")
                .put("artist", "").put("coverPath", JSONObject.NULL).put("playing", false)
                .put("error", JSONObject.NULL)
                .put("positionMs", 0).put("durationMs", 0).put("index", 0).put("count", 0)
                .put("queue", new JSArray())
                .put("speed", 1f)
                .put("sleepMode", PlaybackService.getSleepMode())
                .put("sleepRemainingMs", PlaybackService.getSleepRemainingMs())
                .put("sleepShutdownPc", PlaybackService.isSleepShutdownPc())
                .put("remoteShutdownPhase", PlaybackService.getRemoteShutdownPhase())
                .put("remoteShutdownRemainingSec", PlaybackService.getRemoteShutdownRemainingSec())
                .put("remoteShutdownMessage", PlaybackService.getRemoteShutdownMessage())
                .put("shuffle", prefs.getBoolean("shuffleMode", false))
                .put("repeatMode", prefs.getInt("repeatMode", Player.REPEAT_MODE_OFF));
    }

    private JSObject publicPairing(JSONObject pairing) {
        return new JSObject().put("host", pairing.optString("host"))
                .put("port", pairing.optInt("port"))
                .put("deviceId", pairing.optString("deviceId"));
    }

    private interface ControllerAction { void accept(MediaController controller); }

    private File findCachedImage(String path, String revision) throws Exception {
        JSONObject pairing = new PairingStore(getContext()).load();
        if (pairing == null) return null;
        if (revision.length() > 128 || !LanClient.validPath(path) || !path.matches(".*/(?:cover|images/[A-Za-z0-9_-]+(?:/thumb)?)$")) return null;
        String name = coverCacheHash(pairing.getString("fingerprint"), revision, path);
        File directory = new File(getContext().getCacheDir(), "onkyou-covers");
        if (!directory.isDirectory()) return null;
        synchronized (coverCacheLock) {
            File[] cached = directory.listFiles((dir, fileName) -> fileName.startsWith(name + ".") && fileName.matches("[0-9a-f]{64}\\.(?:jpg|png|webp|gif|bmp|avif)"));
            File image = cached != null && cached.length > 0 && cached[0].length() > 0 ? cached[0] : null;
            if (image != null) image.setLastModified(System.currentTimeMillis());
            return image;
        }
    }

    private static String coverCacheHash(String fingerprint, String revision, String path) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(("v2:" + fingerprint + ":" + revision + ":" + path).getBytes(StandardCharsets.UTF_8));
        StringBuilder name = new StringBuilder();
        for (byte value : digest) name.append(String.format("%02x", value & 0xff));
        return name.toString();
    }

    private File cacheImage(String path, String revision) throws Exception {
        JSONObject pairing = new PairingStore(getContext()).load();
        if (pairing == null) throw new IllegalStateException("请先与电脑配对");
        if (revision.length() > 128 || !LanClient.validPath(path) || !path.matches(".*/(?:cover|images/[A-Za-z0-9_-]+(?:/thumb)?)$")) throw new IllegalArgumentException("无效的图片地址");
        String name = coverCacheHash(pairing.getString("fingerprint"), revision, path);
        File directory = new File(getContext().getCacheDir(), "onkyou-covers");
        if (!directory.exists() && !directory.mkdirs() && !directory.isDirectory()) throw new IOException("无法缓存封面");
        File image;
        synchronized (coverCacheLock) {
            File[] cached = directory.listFiles((dir, fileName) -> fileName.startsWith(name + ".") && fileName.matches("[0-9a-f]{64}\\.(?:jpg|png|webp|gif|bmp|avif)"));
            image = cached != null && cached.length > 0 && cached[0].length() > 0 ? cached[0] : null;
            if (image != null) {
                image.setLastModified(System.currentTimeMillis());
                return image;
            }
        }
        try (Response response = executeGetWithReconnect(path)) {
            if (response.body() == null) throw new IOException("图片内容为空");
            long size = response.body().contentLength();
            if (size > MAX_IMAGE_BYTES) throw new IOException("图片过大（最大 128 MB）");
            String type = response.header("Content-Type", "").split(";")[0].trim().toLowerCase(java.util.Locale.ROOT);
            if (!type.matches("image/(?:jpeg|png|webp|gif|bmp|avif)")) throw new IOException("不支持的图片类型");
            String extension = type.equals("image/jpeg") ? "jpg" : type.substring("image/".length());
            File temporary = File.createTempFile(name, ".tmp", directory);
            try (InputStream input = response.body().byteStream()) {
                ImageTranscoder.copyBoundedToFile(input, temporary, MAX_IMAGE_BYTES, "图片过大（最大 128 MB）");
                boolean isCoverOrThumb = path.endsWith("/cover") || path.endsWith("/thumb");
                image = ImageTranscoder.materializeForDisplay(
                        temporary,
                        directory,
                        name,
                        extension,
                        isCoverOrThumb ? ImageTranscoder.LAN_COVER_MAX_DIM : ImageTranscoder.VIEW_MAX_DIM,
                        isCoverOrThumb ? 86 : 92,
                        false,
                        isCoverOrThumb
                );
            } finally {
                if (temporary.exists()) temporary.delete();
            }
        }
        synchronized (coverCacheLock) {
            image.setLastModified(System.currentTimeMillis());
            coversWrittenSinceTrim += 1;
            long now = SystemClock.elapsedRealtime();
            if (coversWrittenSinceTrim >= 8 || now - lastCoverTrimMs >= 30_000L) {
                coversWrittenSinceTrim = 0;
                lastCoverTrimMs = now;
                trimCovers(directory);
            }
        }
        return image;
    }

    private void trimCovers(File directory) {
        File[] files = directory.listFiles((dir, name) -> name.matches("[0-9a-f]{64}\\.(?:jpg|png|webp|gif|bmp|avif)"));
        if (files == null) return;
        long total = 0;
        for (File file : files) total += file.length();
        long[][] order = new long[files.length][2];
        for (int i = 0; i < files.length; i++) {
            order[i][0] = i;
            order[i][1] = files[i].lastModified();
        }
        Arrays.sort(order, Comparator.comparingLong(item -> item[1]));
        for (long[] entry : order) {
            if (total <= MAX_IMAGE_CACHE_BYTES) break;
            File file = files[(int) entry[0]];
            long size = file.length();
            if (file.delete()) total -= size;
        }
    }
}
