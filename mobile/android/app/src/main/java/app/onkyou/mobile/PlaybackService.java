package app.onkyou.mobile;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.widget.Toast;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.TransferListener;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.LoadControl;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.trackselection.ExoTrackSelection;
import androidx.media3.exoplayer.upstream.DefaultAllocator;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.exoplayer.video.VideoRendererEventListener;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.mp4.Mp4Extractor;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import com.google.common.util.concurrent.ListenableFuture;

import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.DecoderManager;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.DecoderMode;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.FfmpegLibrary;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.FfmpegMediaSourceFactory;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.FfmpegVideoRenderer;
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.NextRenderersFactory;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

import okhttp3.Response;

@OptIn(markerClass = UnstableApi.class)
public final class PlaybackService extends MediaSessionService {
    interface SleepListener { void onSleepChanged(); }

    static final String PREFS_NAME = "onkyou_mobile_progress";
    private static final Handler SLEEP_HANDLER = new Handler(Looper.getMainLooper());
    private static final ExecutorService POWER_IO = Executors.newSingleThreadExecutor();
    private static final AtomicLong REMOTE_SHUTDOWN_SEQ = new AtomicLong(0L);
    private static volatile Context appContext;
    private static PlaybackService activeInstance;
    private static SleepListener sleepListener;
    private static volatile String sleepMode = "off";
    private static volatile long sleepEndElapsedMs = 0L;
    private static volatile boolean sleepShutdownPc = false;
    private static volatile String remoteShutdownPhase = "idle";
    private static volatile boolean keepForegroundForShutdown = false;
    private static volatile Future<?> activeRemoteShutdownTask;
    private static volatile Runnable activeRemoteShutdownLockCleanup;
    private static volatile long remoteShutdownAtEpochMs = 0L;
    private static volatile int remoteShutdownDelaySec = 0;
    private static volatile String remoteShutdownMessage = "";
    private static final Runnable SLEEP_TICK = new Runnable() {
        @Override public void run() {
            if (!"timer".equals(sleepMode)) return;
            long remaining = sleepEndElapsedMs - SystemClock.elapsedRealtime();
            if (remaining <= 0L) {
                completeSleep();
                return;
            }
            long delay = Math.min(1000L, Math.max(150L, remaining));
            SLEEP_HANDLER.postDelayed(this, delay);
            notifySleepChanged();
        }
    };

    static void setSleepListener(SleepListener listener) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> setSleepListener(listener));
            return;
        }
        sleepListener = listener;
    }

    static void setSleep(String mode, int minutes) {
        setSleep(null, mode, minutes, false);
    }

    static void setSleep(@Nullable Context context, String mode, int minutes, boolean shutdownPc) {
        Context app = context != null ? context.getApplicationContext() : null;
        if (app != null) appContext = app;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> setSleep(app, mode, minutes, shutdownPc));
            return;
        }
        SLEEP_HANDLER.removeCallbacks(SLEEP_TICK);
        if ("timer".equals(mode) && minutes >= 1 && minutes <= 240) {
            sleepMode = "timer";
            sleepEndElapsedMs = SystemClock.elapsedRealtime() + minutes * 60_000L;
            sleepShutdownPc = shutdownPc;
            if ("error".equals(remoteShutdownPhase) || "cancelled".equals(remoteShutdownPhase)) {
                remoteShutdownPhase = "idle";
                remoteShutdownMessage = "";
            }
            SLEEP_HANDLER.postDelayed(SLEEP_TICK, Math.min(1000L, Math.max(150L, minutes * 60_000L)));
        } else if ("track".equals(mode)) {
            sleepMode = "track";
            sleepEndElapsedMs = 0L;
            sleepShutdownPc = shutdownPc;
            if ("error".equals(remoteShutdownPhase) || "cancelled".equals(remoteShutdownPhase)) {
                remoteShutdownPhase = "idle";
                remoteShutdownMessage = "";
            }
        } else {
            sleepMode = "off";
            sleepEndElapsedMs = 0L;
            sleepShutdownPc = false;
            if ("error".equals(remoteShutdownPhase) || "cancelled".equals(remoteShutdownPhase)) {
                remoteShutdownPhase = "idle";
                remoteShutdownMessage = "";
            }
        }
        notifySleepChanged();
    }

    static void setSleepShutdown(@Nullable Context context, boolean shutdownPc) {
        Context app = context != null ? context.getApplicationContext() : null;
        if (app != null) appContext = app;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> setSleepShutdown(app, shutdownPc));
            return;
        }
        if ("off".equals(sleepMode)) {
            sleepShutdownPc = false;
        } else {
            sleepShutdownPc = shutdownPc;
        }
        notifySleepChanged();
    }

    static void clearSleep() {
        setSleep(null, "off", 0, false);
    }

    static void clearRemoteShutdownState() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(PlaybackService::clearRemoteShutdownState);
            return;
        }
        boolean wasSending = "sending".equals(remoteShutdownPhase) || keepForegroundForShutdown;
        REMOTE_SHUTDOWN_SEQ.incrementAndGet();
        cancelActiveRemoteShutdownTask();
        sleepShutdownPc = false;
        keepForegroundForShutdown = false;
        remoteShutdownPhase = "idle";
        remoteShutdownAtEpochMs = 0L;
        remoteShutdownDelaySec = 0;
        remoteShutdownMessage = "";
        if (wasSending) refreshServiceNotification();
        notifySleepChanged();
    }

    static void syncRemoteShutdownState(String phase, int remainingSec, int delaySec, String message) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> syncRemoteShutdownState(phase, remainingSec, delaySec, message));
            return;
        }
        boolean wasSending = "sending".equals(remoteShutdownPhase) || keepForegroundForShutdown;
        REMOTE_SHUTDOWN_SEQ.incrementAndGet();
        cancelActiveRemoteShutdownTask();
        remoteShutdownPhase = phase == null ? "idle" : phase;
        if (!"sending".equals(remoteShutdownPhase)) keepForegroundForShutdown = false;
        remoteShutdownDelaySec = Math.max(0, delaySec);
        remoteShutdownAtEpochMs = "scheduled".equals(remoteShutdownPhase) && remainingSec > 0
                ? System.currentTimeMillis() + remainingSec * 1000L
                : 0L;
        remoteShutdownMessage = message == null ? "" : message;
        if (wasSending && !"sending".equals(remoteShutdownPhase)) refreshServiceNotification();
        notifySleepChanged();
    }

    private static void cancelActiveRemoteShutdownTask() {
        Future<?> task = activeRemoteShutdownTask;
        Runnable cleanup = activeRemoteShutdownLockCleanup;
        activeRemoteShutdownTask = null;
        activeRemoteShutdownLockCleanup = null;
        if (task != null) task.cancel(true);
        if (cleanup != null) cleanup.run();
    }

    private static void refreshServiceNotification() {
        PlaybackService service = activeInstance;
        if (service != null) {
            try { service.triggerNotificationUpdate(); } catch (RuntimeException ignored) { }
        }
    }

    static String getSleepMode() {
        return sleepMode;
    }

    static long getSleepRemainingMs() {
        if (!"timer".equals(sleepMode)) return 0L;
        return Math.max(0L, sleepEndElapsedMs - SystemClock.elapsedRealtime());
    }

    static boolean isSleepShutdownPc() {
        return !"off".equals(sleepMode) && sleepShutdownPc;
    }

    static String getRemoteShutdownPhase() {
        if ("scheduled".equals(remoteShutdownPhase) && remoteShutdownAtEpochMs > 0L
                && System.currentTimeMillis() >= remoteShutdownAtEpochMs + 5000L) {
            return "idle";
        }
        return remoteShutdownPhase;
    }

    static int getRemoteShutdownRemainingSec() {
        if (!"scheduled".equals(getRemoteShutdownPhase()) || remoteShutdownAtEpochMs <= 0L) return 0;
        long remainingMs = Math.max(0L, remoteShutdownAtEpochMs - System.currentTimeMillis());
        return (int) Math.ceil(remainingMs / 1000.0);
    }

    static String getRemoteShutdownMessage() {
        return "idle".equals(getRemoteShutdownPhase()) ? "" : remoteShutdownMessage;
    }

    private static void completeSleep() {
        SLEEP_HANDLER.removeCallbacks(SLEEP_TICK);
        boolean shouldShutdown = sleepShutdownPc;
        sleepMode = "off";
        sleepEndElapsedMs = 0L;
        sleepShutdownPc = false;
        PlaybackService service = activeInstance;
        Context context = service != null ? service.getApplicationContext() : appContext;
        PowerManager.WakeLock wakeLock = null;
        WifiManager.WifiLock wifiLock = null;
        long shutdownSeq = 0L;
        boolean locksTransferred = false;
        try {
            if (shouldShutdown) {
                shutdownSeq = REMOTE_SHUTDOWN_SEQ.incrementAndGet();
                cancelActiveRemoteShutdownTask();
                if (context != null) {
                    // 仅在播放器处于真正活跃的前台播放态（READY/BUFFERING 且无错误）时维持前台服务，
                    // 排除已自然播完（STATE_ENDED）或空闲/报错态，杜绝 Android 12+ 后台拉前台异常。
                    boolean inActiveForeground = service != null && service.player != null
                            && service.player.getPlayWhenReady()
                            && service.player.getMediaItemCount() > 0
                            && service.player.getPlayerError() == null
                            && (service.player.getPlaybackState() == Player.STATE_READY
                                || service.player.getPlaybackState() == Player.STATE_BUFFERING);
                    keepForegroundForShutdown = inActiveForeground;
                    remoteShutdownPhase = "sending";
                    remoteShutdownAtEpochMs = 0L;
                    remoteShutdownDelaySec = 0;
                    remoteShutdownMessage = "正在发送电脑关机指令…";
                    wakeLock = acquireRemoteShutdownWakeLock(context);
                    wifiLock = acquireRemoteShutdownWifiLock(context);
                }
            }
            if (service != null && service.player != null) {
                service.player.pause();
                service.persistPosition();
            }
            if (shouldShutdown) {
                locksTransferred = true;
                triggerRemoteShutdownLocked(context, shutdownSeq, wakeLock, wifiLock);
            }
        } finally {
            if (!locksTransferred) {
                releaseWifiLockQuietly(wifiLock);
                releaseWakeLockQuietly(wakeLock);
                if (shouldShutdown) {
                    keepForegroundForShutdown = false;
                    if ("sending".equals(remoteShutdownPhase)) {
                        remoteShutdownPhase = "error";
                        remoteShutdownMessage = "暂停播放状态异常，已中止自动关机。";
                        refreshServiceNotification();
                    }
                }
            }
        }
        notifySleepChanged();
    }

    @Nullable
    private static PowerManager.WakeLock acquireRemoteShutdownWakeLock(Context context) {
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return null;
            PowerManager.WakeLock lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "onkyou:remote_shutdown");
            lock.setReferenceCounted(false);
            lock.acquire(45_000L);
            return lock;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    @Nullable
    @SuppressWarnings("deprecation")
    private static WifiManager.WifiLock acquireRemoteShutdownWifiLock(Context context) {
        try {
            WifiManager wm = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm == null) return null;
            int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            WifiManager.WifiLock lock = wm.createWifiLock(mode, "onkyou:remote_shutdown_wifi");
            lock.setReferenceCounted(false);
            lock.acquire();
            return lock;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    private static void releaseWakeLockQuietly(@Nullable PowerManager.WakeLock wakeLock) {
        if (wakeLock == null) return;
        try {
            if (wakeLock.isHeld()) wakeLock.release();
        } catch (RuntimeException ignored) { }
    }

    private static void releaseWifiLockQuietly(@Nullable WifiManager.WifiLock wifiLock) {
        if (wifiLock == null) return;
        try {
            if (wifiLock.isHeld()) wifiLock.release();
        } catch (RuntimeException ignored) { }
    }

    private static void triggerRemoteShutdownLocked(
            @Nullable Context context,
            long seq,
            @Nullable PowerManager.WakeLock wakeLock,
            @Nullable WifiManager.WifiLock wifiLock) {
        AtomicBoolean preLocksReleased = new AtomicBoolean(false);
        Runnable releasePreAcquired = () -> {
            if (preLocksReleased.compareAndSet(false, true)) {
                releaseWifiLockQuietly(wifiLock);
                releaseWakeLockQuietly(wakeLock);
            }
        };
        if (context == null) {
            releasePreAcquired.run();
            keepForegroundForShutdown = false;
            remoteShutdownPhase = "error";
            remoteShutdownAtEpochMs = 0L;
            remoteShutdownDelaySec = 0;
            remoteShutdownMessage = "无法发送电脑关机指令：播放服务上下文不可用。";
            refreshServiceNotification();
            return;
        }
        remoteShutdownPhase = "sending";
        remoteShutdownAtEpochMs = 0L;
        remoteShutdownDelaySec = 0;
        remoteShutdownMessage = "正在发送电脑关机指令…";
        activeRemoteShutdownLockCleanup = releasePreAcquired;
        try {
            Context app = context.getApplicationContext();
            activeRemoteShutdownTask = POWER_IO.submit(() -> sendRemoteShutdown(app, seq, wakeLock, wifiLock, releasePreAcquired));
        } catch (RuntimeException rejected) {
            activeRemoteShutdownLockCleanup = null;
            releasePreAcquired.run();
            keepForegroundForShutdown = false;
            remoteShutdownPhase = "error";
            remoteShutdownAtEpochMs = 0L;
            remoteShutdownDelaySec = 0;
            remoteShutdownMessage = "无法调度电脑关机任务，请重试。";
            refreshServiceNotification();
        }
    }

    private static boolean pairingMatches(JSONObject current, String fingerprint, String deviceId, String token) {
        return current != null
                && fingerprint.equals(current.optString("fingerprint", ""))
                && deviceId.equals(current.optString("deviceId", ""))
                && token.equals(current.optString("token", ""));
    }

    private static void sendRemoteShutdown(
            Context context,
            long seq,
            @Nullable PowerManager.WakeLock preAcquiredLock,
            @Nullable WifiManager.WifiLock preAcquiredWifiLock,
            Runnable releasePreAcquired) {
        PowerManager.WakeLock fallbackWakeLock = null;
        WifiManager.WifiLock fallbackWifiLock = null;
        try {
            if (REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            if (preAcquiredLock == null) {
                fallbackWakeLock = acquireRemoteShutdownWakeLock(context);
            }
            if (preAcquiredWifiLock == null) {
                fallbackWifiLock = acquireRemoteShutdownWifiLock(context);
            }
            PairingStore store = new PairingStore(context);
            JSONObject pairing = store.load();
            if (REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            if (pairing == null) {
                postRemoteShutdownResult(seq, "error", 0, 0, "手机未与电脑配对，无法发送关机指令。");
                return;
            }
            JSONObject payload = executeShutdownRequest(store, pairing, seq);
            if (payload == null || REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            int delaySec = Math.max(0, payload.optInt("delaySec", 60));
            int remainingSec = Math.max(0, payload.optInt("remainingSec", delaySec));
            boolean already = payload.optBoolean("alreadyScheduled", false);
            int displaySec = remainingSec > 0 ? remainingSec : delaySec;
            String message = already
                    ? "电脑已有计划关机，约 " + displaySec + " 秒后关机。"
                    : "已通知电脑，将在约 " + displaySec + " 秒后关机。";
            postRemoteShutdownResult(seq, "scheduled", remainingSec, delaySec, message);
        } catch (LanClient.HttpStatusException statusFailure) {
            String msg = statusFailure.getMessage();
            if (msg == null || msg.isEmpty()) msg = "电脑拒绝了关机请求（" + statusFailure.status + "）。";
            postRemoteShutdownResult(seq, "error", 0, 0, msg);
        } catch (Exception failure) {
            postRemoteShutdownResult(
                    seq,
                    "error",
                    0,
                    0,
                    "无法连接电脑执行关机（" + LanClient.describeFailure(failure) + "），请检查局域网与后台同步服务。"
            );
        } finally {
            if (activeRemoteShutdownLockCleanup == releasePreAcquired) {
                activeRemoteShutdownLockCleanup = null;
            }
            releasePreAcquired.run();
            releaseWifiLockQuietly(fallbackWifiLock);
            releaseWakeLockQuietly(fallbackWakeLock);
        }
    }

    @Nullable
    private static JSONObject executeShutdownRequest(PairingStore store, JSONObject pairing, long seq) throws Exception {
        String fingerprint = pairing.optString("fingerprint", "");
        String deviceId = pairing.optString("deviceId", "");
        String token = pairing.optString("token", "");
        if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
            return null;
        }
        LanClient client = new LanClient(pairing);
        IOException firstFailure;
        try {
            try (Response response = client.requestJson("POST", "/v1/power/shutdown", new JSONObject())) {
                String raw = response.body() == null ? "{}" : response.body().string();
                return new JSONObject(raw);
            }
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException networkFailure) {
            firstFailure = networkFailure;
        } finally {
            client.close();
        }
        if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
            return null;
        }
        // 电脑端 /v1/power/shutdown 天然幂等，短暂退避后同地址重连一次，抵御息屏瞬间 Wi-Fi 抖动。
        try {
            Thread.sleep(600L);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw firstFailure;
        }
        if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
            return null;
        }
        LanClient secondClient = new LanClient(pairing);
        IOException lastFailure = firstFailure;
        try {
            try (Response response = secondClient.requestJson("POST", "/v1/power/shutdown", new JSONObject())) {
                String raw = response.body() == null ? "{}" : response.body().string();
                return new JSONObject(raw);
            }
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException retryFailure) {
            lastFailure = retryFailure;
        } finally {
            secondClient.close();
        }
        if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
            return null;
        }
        LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
        if (found == null) throw lastFailure;
        if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
            return null;
        }
        JSONObject candidate = new JSONObject(pairing.toString());
        candidate.put("host", found.host);
        candidate.put("port", found.port);
        LanClient rediscoveredClient = new LanClient(candidate);
        try (Response retry = rediscoveredClient.requestJson("POST", "/v1/power/shutdown", new JSONObject())) {
            String raw = retry.body() == null ? "{}" : retry.body().string();
            try {
                store.updateHostPortIfMatches(fingerprint, deviceId, token, found.host, found.port);
            } catch (Exception ignored) { }
            return new JSONObject(raw);
        } finally {
            rediscoveredClient.close();
        }
    }

    private static void postRemoteShutdownResult(long seq, String phase, int remainingSec, int delaySec, String message) {
        SLEEP_HANDLER.post(() -> {
            if (REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            remoteShutdownPhase = phase;
            if (!"sending".equals(phase)) keepForegroundForShutdown = false;
            remoteShutdownDelaySec = Math.max(0, delaySec);
            remoteShutdownAtEpochMs = "scheduled".equals(phase) && remainingSec > 0
                    ? System.currentTimeMillis() + remainingSec * 1000L
                    : 0L;
            remoteShutdownMessage = message == null ? "" : message;
            if (!"sending".equals(phase)) refreshServiceNotification();
            notifySleepChanged();
        });
    }

    private static void notifySleepChanged() {
        SleepListener listener = sleepListener;
        if (listener != null) listener.onSleepChanged();
    }

    private MediaSession mediaSession;
    private ExoPlayer player;
    private DefaultTrackSelector trackSelector;
    private DefaultMediaSourceFactory defaultMediaSourceFactory;
    private DefaultMediaSourceFactory mp4TolerantMediaSourceFactory;
    @Nullable private FfmpegMediaSourceFactory ffmpegMediaSourceFactory;
    @Nullable private DecoderManager decoderManager;
    private boolean ffmpegAvailable;
    @Nullable private MediaItem activeVideoItem;
    private VideoSmoothMode smooth = new VideoSmoothMode(null);
    private final ExecutorService qualityIo = Executors.newSingleThreadExecutor();
    private final List<Consumer<VideoQuality.Options>> qualityRequests = new ArrayList<>();
    @Nullable private Future<?> qualityProbe;
    @Nullable private VideoQuality.Options videoOptions;
    private static final String PREFERRED_QUALITY = "lanVideoQuality";
    private VideoCompatibility.PlaybackPlan videoPlan = VideoCompatibility.PlaybackPlan.INITIAL;
    private boolean videoListening;
    private boolean videoSurfaceAttached;
    private boolean pendingVideoStart;
    private boolean escalatingVideoFallback;
    private boolean videoHasBeenReady;
    private long videoFallbackSeq = 0L;
    @Nullable private Runnable pendingVideoFallback;
    private AudioQueue suspendedAudio;

    // Only the service owns the player. The two activities and Capacitor callbacks run on its main looper.
    static PlaybackService current() { return activeInstance; }

    private static final class AudioQueue {
        final List<MediaItem> items = new ArrayList<>();
        final int index;
        final long position;
        final PlaybackParameters parameters;
        final TrackSelectionParameters trackSelection;
        final int repeat;
        final boolean shuffle;

        AudioQueue(Player player) {
            for (int i = 0; i < player.getMediaItemCount(); i++) items.add(player.getMediaItemAt(i));
            index = player.getCurrentMediaItemIndex();
            position = player.getPlaybackState() == Player.STATE_ENDED ? 0 : Math.max(0, player.getCurrentPosition());
            parameters = player.getPlaybackParameters();
            trackSelection = player.getTrackSelectionParameters();
            repeat = player.getRepeatMode();
            shuffle = player.getShuffleModeEnabled();
        }
    }

    private PendingIntent sessionActivity(Class<?> activity) {
        Intent intent = new Intent(this, activity).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private String lastSavedMediaId;
    private long lastSavedPositionMs = -1L;

    String videoId() {
        if (player == null) return null;
        MediaItem item = player.getCurrentMediaItem();
        return item != null && VideoSource.fromMediaId(item.mediaId) != null ? item.mediaId : null;
    }

    boolean isRecoveringVideo(@Nullable String id) {
        return escalatingVideoFallback && id != null && id.equals(videoId());
    }

    boolean isVideoSurfaceAttached() {
        return videoSurfaceAttached && videoId() != null;
    }

    boolean isVideoListening() {
        return videoListening && videoId() != null;
    }

    private MediaSource createVideoMediaSource(MediaItem item, VideoCompatibility.DemuxStage demux) {
        if (smooth.enabled()) {
            Uri original = item.localConfiguration.uri;
            String prefix = original.getEncodedPath() + smooth.quality().subdirectory();
            Uri playlist = original.buildUpon().encodedPath(prefix + "index.m3u8").build();
            MediaItem stream = item.buildUpon().setUri(playlist).setMimeType(MimeTypes.APPLICATION_M3U8).build();
            DataSource.Factory segments = () -> new ReconnectingLanDataSource(prefix);
            return new HlsMediaSource.Factory(segments)
                    .setLoadErrorHandlingPolicy(new DefaultLoadErrorHandlingPolicy(1) {
                        @Override public long getRetryDelayMsFor(LoadErrorInfo info) {
                            if (info.exception instanceof HttpDataSource.InvalidResponseCodeException) {
                                int code = ((HttpDataSource.InvalidResponseCodeException) info.exception).responseCode;
                                if (code < 500 || code == 504) return C.TIME_UNSET;
                            }
                            return super.getRetryDelayMsFor(info);
                        }
                    })
                    .createMediaSource(stream);
        }
        if (demux == VideoCompatibility.DemuxStage.FFMPEG_FULL && ffmpegMediaSourceFactory != null) {
            return ffmpegMediaSourceFactory.createMediaSource(item);
        }
        if (demux == VideoCompatibility.DemuxStage.MP4_TOLERANT && mp4TolerantMediaSourceFactory != null) {
            return mp4TolerantMediaSourceFactory.createMediaSource(item);
        }
        return defaultMediaSourceFactory.createMediaSource(item);
    }

    private void applyDecoderModeForPlan(VideoCompatibility.PlaybackPlan plan) {
        if (decoderManager == null) return;
        DecoderMode videoMode;
        switch (plan.video) {
            case HARDWARE:
                videoMode = DecoderMode.HARDWARE;
                break;
            case SYSTEM_SOFTWARE:
                videoMode = DecoderMode.SOFTWARE;
                break;
            default:
                videoMode = DecoderMode.FFMPEG;
                break;
        }
        DecoderMode audioMode = plan.audio == VideoCompatibility.AudioDecoderStage.FFMPEG
                ? DecoderMode.FFMPEG : DecoderMode.AUTO;
        decoderManager.selectVideoDecoder(videoMode);
        decoderManager.selectAudioDecoder(audioMode);
    }

    private void cancelPendingVideoFallback() {
        videoFallbackSeq++;
        if (pendingVideoFallback != null) {
            handler.removeCallbacks(pendingVideoFallback);
            pendingVideoFallback = null;
        }
        escalatingVideoFallback = false;
    }

    private void resetAudioDefaultDecoderState() {
        cancelPendingVideoFallback();
        resetSmoothMode(null);
        videoPlan = VideoCompatibility.PlaybackPlan.INITIAL;
        videoHasBeenReady = false;
        if (decoderManager != null) {
            decoderManager.selectVideoDecoder(DecoderMode.AUTO);
            decoderManager.selectAudioDecoder(DecoderMode.AUTO);
        }
    }

    private boolean hasUnrenderedVideoTrack(Tracks tracks) {
        if (tracks == null || videoListening) return false;
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() == C.TRACK_TYPE_VIDEO && group.length > 0) {
                return !tracks.isTypeSelected(C.TRACK_TYPE_VIDEO);
            }
        }
        return false;
    }

    private boolean hasUnrenderedAudioTrack(Tracks tracks) {
        if (tracks == null) return false;
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() == C.TRACK_TYPE_AUDIO && group.length > 0) {
                return !tracks.isTypeSelected(C.TRACK_TYPE_AUDIO);
            }
        }
        return false;
    }

    @Nullable
    private static String extractRendererName(@Nullable PlaybackException error) {
        if (error instanceof ExoPlaybackException) {
            return ((ExoPlaybackException) error).rendererName;
        }
        return null;
    }

    @Nullable
    private static String extractRendererMimeType(@Nullable PlaybackException error) {
        if (error instanceof ExoPlaybackException) {
            ExoPlaybackException exo = (ExoPlaybackException) error;
            return exo.rendererFormat == null ? null : exo.rendererFormat.sampleMimeType;
        }
        return null;
    }

    private void resetSmoothMode(@Nullable String id) {
        handler.removeCallbacks(checkVideoFrames);
        if (qualityProbe != null) qualityProbe.cancel(true);
        qualityProbe = null;
        qualityRequests.clear();
        videoOptions = null;
        smooth = new VideoSmoothMode(id);
    }

    VideoQuality videoQuality(String id) {
        return id != null && id.equals(videoId()) ? smooth.quality() : VideoQuality.ORIGINAL;
    }

    // Keep playing the current source while the authenticated PC advertises its supported profiles.
    void requestVideoQualities(String id, Consumer<VideoQuality.Options> callback) {
        if (serviceDestroyed || id == null || !id.equals(videoId()) || !smooth.available()) return;
        if (videoOptions != null) {
            callback.accept(videoOptions);
            return;
        }
        qualityRequests.add(callback);
        if (qualityProbe != null) return;
        VideoSmoothMode session = smooth;
        qualityProbe = qualityIo.submit(() -> {
            VideoQuality.Options result;
            try {
                result = getLanClient().videoQualities(VideoSource.fromMediaId(id));
            } catch (Exception failure) {
                result = new VideoQuality.Options(LanClient.describeFailure(failure));
            }
            VideoQuality.Options options = result;
            handler.post(() -> {
                if (serviceDestroyed || session != smooth) return;
                qualityProbe = null;
                List<Consumer<VideoQuality.Options>> requests = new ArrayList<>(qualityRequests);
                qualityRequests.clear();
                if (!id.equals(videoId())) return;
                if (options.qualities.size() > 1) videoOptions = options;
                for (Consumer<VideoQuality.Options> request : requests) request.accept(options);
            });
        });
    }

    boolean videoTrackUnavailable(String id) {
        return id != null && id.equals(videoId()) && !escalatingVideoFallback
                && player.getPlaybackState() == Player.STATE_READY
                && hasUnrenderedVideoTrack(player.getCurrentTracks());
    }

    void selectVideoQuality(String id, VideoQuality target) {
        if (id == null || !id.equals(videoId()) || !smooth.available() || escalatingVideoFallback
                || activeVideoItem == null || videoListening) return;
        if (target == VideoQuality.ORIGINAL) {
            smooth.suppressAutoSwitch();
            updateFrameChecks();
            if (smooth.enabled()) scheduleVideoFallback(id, smooth.leave());
        } else if (videoOptions != null && videoOptions.qualities.contains(target)) {
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().putString(PREFERRED_QUALITY, target.id).apply();
            if (smooth.quality() != target) startSmoothVideo(id, videoPlan, target);
        }
    }

    private void tryAutomaticQuality(String id, @Nullable VideoCompatibility.PlaybackPlan fallback, boolean failed) {
        smooth.suppressAutoSwitch();
        long seq = videoFallbackSeq;
        if (failed) escalatingVideoFallback = true;
        requestVideoQualities(id, options -> {
            if (seq != videoFallbackSeq) return;
            if (failed) escalatingVideoFallback = false;
            if (!failed && (!videoSurfaceAttached || videoListening || !player.isPlaying()
                    || player.getPlaybackParameters().speed > 1f)) return;
            VideoQuality target = options.preferred(
                    getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(PREFERRED_QUALITY, ""));
            if (target == VideoQuality.ORIGINAL || videoListening) {
                if (options.notice != null) Toast.makeText(this, options.notice, Toast.LENGTH_LONG).show();
                // An old PC should never interrupt a working original. Only a failed decoder needs a retry.
                if (failed) scheduleVideoFallback(id, fallback != null ? fallback : videoPlan);
                return;
            }
            startSmoothVideo(id, fallback != null ? fallback : videoPlan, target);
        });
    }

    private void startSmoothVideo(String id, VideoCompatibility.PlaybackPlan returnTo, VideoQuality target) {
        smooth.enter(returnTo, target);
        scheduleVideoFallback(id, VideoCompatibility.PlaybackPlan.INITIAL);
        Toast.makeText(this, target.label, Toast.LENGTH_SHORT).show();
    }

    private static String smoothFailure(@Nullable PlaybackException error) {
        if (error == null) return "手机无法解码此画质，请选择较低档位";
        Throwable cause = error;
        for (int depth = 0; depth < 12 && cause != null; depth++, cause = cause.getCause()) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                return VideoQuality.failure(((HttpDataSource.InvalidResponseCodeException) cause).responseCode);
            }
            if (cause instanceof SocketTimeoutException) return VideoQuality.failure(504);
        }
        if (VideoCompatibility.isDecoderError(error.errorCode)) {
            return "手机无法解码此画质，请选择较低档位";
        } else if (VideoCompatibility.isParsingError(error.errorCode)) {
            return "转码视频解析失败";
        } else {
            return VideoQuality.failure(0);
        }
    }

    private void updateFrameChecks() {
        handler.removeCallbacks(checkVideoFrames);
        smooth.resetSamples();
        if (!serviceDestroyed && player != null && player.isPlaying() && smooth.canAutoSwitch()
                && videoSurfaceAttached && !videoListening && player.getPlaybackParameters().speed <= 1f) {
            handler.postDelayed(checkVideoFrames, VideoSmoothMode.SAMPLE_MS);
        }
    }

    private final Runnable checkVideoFrames = new Runnable() {
        @Override public void run() {
            if (serviceDestroyed || player == null || !player.isPlaying() || !smooth.canAutoSwitch()
                    || escalatingVideoFallback || activeVideoItem == null || !activeVideoItem.mediaId.equals(videoId())) return;
            DecoderCounters counters = player.getVideoDecoderCounters();
            if (counters == null) {
                smooth.resetSamples();
            } else {
                counters.ensureUpdated();
                if (smooth.sample(counters, counters.renderedOutputBufferCount, counters.droppedBufferCount)) {
                    tryAutomaticQuality(activeVideoItem.mediaId, videoPlan, false);
                    return;
                }
            }
            handler.postDelayed(this, VideoSmoothMode.SAMPLE_MS);
        }
    };

    // Try the PC before CPU-heavy video decoding. Audio-only failures keep the current video decoder.
    private boolean recoverVideo(String id, @Nullable VideoCompatibility.PlaybackPlan next, boolean videoFailure,
                                 @Nullable PlaybackException error) {
        if (escalatingVideoFallback) return true;
        if (smooth.enabled()) {
            next = smooth.leave();
            videoOptions = null;
            Toast.makeText(this, smoothFailure(error) + "，已切回原画", Toast.LENGTH_LONG).show();
        } else if (videoFailure && !videoListening && smooth.canAutoSwitch()) {
            tryAutomaticQuality(id, next, true);
            return true;
        }
        if (next == null) return false;
        scheduleVideoFallback(id, next);
        return true;
    }

    private boolean recoverTracks(String id, Tracks tracks) {
        boolean videoMissing = hasUnrenderedVideoTrack(tracks);
        boolean audioMissing = hasUnrenderedAudioTrack(tracks);
        if (!videoMissing && !audioMissing) return false;
        boolean retrying = recoverVideo(id, VideoCompatibility.nextPlanForUnrenderedTracks(
                videoPlan, videoMissing, audioMissing, ffmpegAvailable), videoMissing, null);
        if (!retrying && videoMissing) player.pause();
        return retrying;
    }

    private void scheduleVideoFallback(String expectedVideoId, VideoCompatibility.PlaybackPlan nextPlan) {
        if (serviceDestroyed || player == null || expectedVideoId == null || nextPlan == null || escalatingVideoFallback) {
            return;
        }
        cancelPendingVideoFallback();
        final long seq = videoFallbackSeq;
        escalatingVideoFallback = true;
        pendingVideoFallback = () -> applyVideoFallbackPlan(expectedVideoId, nextPlan, seq, player.getPlayWhenReady());
        handler.post(pendingVideoFallback);
    }

    private void applyVideoFallbackPlan(
            String id,
            VideoCompatibility.PlaybackPlan plan,
            long expectedSeq,
            boolean autoPlay) {
        if (expectedSeq != videoFallbackSeq) return;
        pendingVideoFallback = null;
        if (serviceDestroyed || player == null || id == null || !id.equals(videoId()) || activeVideoItem == null) {
            escalatingVideoFallback = false;
            return;
        }
        long currentPos = Math.max(0L, player.getCurrentPosition());
        long resumePos = videoHasBeenReady
                ? currentPos
                : (currentPos > 0L
                        ? currentPos
                        : Math.max(0L, getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getLong("position:" + id, 0L)));
        boolean wasListening = videoListening;
        float speed = player.getPlaybackParameters().speed;
        videoPlan = plan;
        videoHasBeenReady = false;
        player.stop();
        applyDecoderModeForPlan(plan);
        if (trackSelector != null) {
            trackSelector.setParameters(trackSelector.buildUponParameters()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, wasListening));
        } else {
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, wasListening).build());
        }
        if (speed > 0f && speed != 1f) {
            player.setPlaybackSpeed(speed);
        }
        player.setMediaSource(createVideoMediaSource(activeVideoItem, plan.demux), resumePos);
        escalatingVideoFallback = false;
        if (wasListening || videoSurfaceAttached) {
            pendingVideoStart = false;
            player.setPlayWhenReady(autoPlay);
            player.prepare();
        } else {
            pendingVideoStart = autoPlay;
        }
    }

    void openVideo(MediaItem item) {
        openVideo(item, false);
    }

    void openVideo(MediaItem item, boolean listenOnly) {
        if (serviceDestroyed || player == null || mediaSession == null || item == null) return;
        boolean effectiveListenOnly = listenOnly && !videoSurfaceAttached;
        if (item.mediaId.equals(videoId())) {
            activeVideoItem = item;
            if (effectiveListenOnly) {
                setListening(item.mediaId, true);
                if (player.getPlaybackState() == Player.STATE_ENDED) {
                    player.seekTo(0);
                    pendingVideoStart = false;
                    player.prepare();
                    player.play();
                } else if (player.getPlayerError() != null) {
                    retryVideo(item.mediaId);
                } else {
                    pendingVideoStart = false;
                    if (player.getPlaybackState() == Player.STATE_IDLE) {
                        player.prepare();
                    }
                    player.play();
                }
                return;
            }
            if (videoSurfaceAttached) {
                setListening(item.mediaId, false);
            } else {
                mediaSession.setSessionActivity(sessionActivity(VideoActivity.class));
            }
            if (player.getPlaybackState() == Player.STATE_ENDED) {
                player.seekTo(0);
                if (videoSurfaceAttached) {
                    pendingVideoStart = false;
                    player.prepare();
                    player.play();
                } else {
                    pendingVideoStart = true;
                }
            } else if (player.getPlayerError() != null) {
                if (videoSurfaceAttached) {
                    retryVideo(item.mediaId);
                } else {
                    pendingVideoStart = true;
                }
            } else if (!videoSurfaceAttached) {
                pendingVideoStart = true;
            }
            return;
        }
        persistPosition();
        boolean wasVideoListening = videoId() != null && videoListening;
        int preservedRepeat = player.getRepeatMode();
        boolean preservedShuffle = player.getShuffleModeEnabled();
        PlaybackParameters preservedParams = player.getPlaybackParameters();
        if (suspendedAudio == null) suspendedAudio = new AudioQueue(player);
        player.pause();
        player.stop();
        cancelPendingVideoFallback();
        resetSmoothMode(item.mediaId);
        videoPlan = VideoCompatibility.PlaybackPlan.INITIAL;
        videoHasBeenReady = false;
        applyDecoderModeForPlan(videoPlan);
        if (listenOnly && (wasVideoListening || videoSurfaceAttached)) {
            player.setRepeatMode(preservedRepeat);
            player.setShuffleModeEnabled(preservedShuffle);
            player.setPlaybackParameters(preservedParams);
        } else {
            player.setRepeatMode(Player.REPEAT_MODE_OFF);
            player.setShuffleModeEnabled(false);
            player.setPlaybackParameters(PlaybackParameters.DEFAULT);
        }
        boolean disableVideoTrack = effectiveListenOnly;
        if (trackSelector != null) {
            trackSelector.setParameters(trackSelector.buildUponParameters()
                    .clearOverrides()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, disableVideoTrack));
        } else {
            player.setTrackSelectionParameters(suspendedAudio.trackSelection.buildUpon()
                    .clearOverrides()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, disableVideoTrack)
                    .build());
        }
        activeVideoItem = item;
        videoListening = effectiveListenOnly;
        long position = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getLong("position:" + item.mediaId, 0);
        player.setMediaSource(createVideoMediaSource(item, videoPlan.demux), position);
        mediaSession.setSessionActivity(sessionActivity(effectiveListenOnly ? MainActivity.class : VideoActivity.class));
        // Wait for VideoActivity to attach its SurfaceView before starting MediaCodec decoding,
        // avoiding PlaceholderSurface -> SurfaceView orientation switch failures on OEM hardware decoders.
        if (effectiveListenOnly || videoSurfaceAttached) {
            pendingVideoStart = false;
            player.prepare();
            player.play();
        } else {
            pendingVideoStart = true;
        }
    }

    void onVideoSurfaceAttached(@Nullable String id) {
        if (serviceDestroyed || player == null || id == null || !id.equals(videoId())) return;
        videoSurfaceAttached = true;
        setListening(id, false);
        if (pendingVideoStart) {
            pendingVideoStart = false;
            if (player.getPlayerError() != null) {
                retryVideo(id);
                return;
            }
            if (player.getPlaybackState() == Player.STATE_IDLE) {
                player.prepare();
            }
            player.play();
        }
    }

    void onVideoSurfaceDetached(@Nullable String id) {
        if (id == null || id.equals(videoId())) {
            videoSurfaceAttached = false;
            updateFrameChecks();
        }
    }

    void retryVideo(@Nullable String id) {
        if (serviceDestroyed || player == null || id == null || !id.equals(videoId())) return;
        cancelPendingVideoFallback();
        if (activeVideoItem == null) {
            player.prepare();
            player.play();
            return;
        }
        PlaybackException error = player.getPlayerError();
        VideoCompatibility.PlaybackPlan target = videoPlan;
        if (error != null) {
            VideoCompatibility.PlaybackPlan next = VideoCompatibility.nextPlan(
                    videoPlan, error.errorCode, error.getCause(),
                    extractRendererName(error), extractRendererMimeType(error), ffmpegAvailable);
            if (next != null) {
                target = next;
            } else if (ffmpegAvailable && VideoCompatibility.isFormatOrCodecError(error.errorCode)) {
                target = new VideoCompatibility.PlaybackPlan(
                        VideoCompatibility.VideoDecoderStage.FFMPEG,
                        VideoCompatibility.AudioDecoderStage.FFMPEG,
                        VideoCompatibility.DemuxStage.FFMPEG_FULL);
            }
        }
        applyVideoFallbackPlan(id, target, videoFallbackSeq, true);
    }

    void setListening(String id, boolean listen) {
        if (player == null || id == null || !id.equals(videoId())) return;
        videoListening = listen;
        updateFrameChecks();
        if (mediaSession != null) {
            mediaSession.setSessionActivity(sessionActivity(listen ? MainActivity.class : VideoActivity.class));
        }
        if (trackSelector != null) {
            trackSelector.setParameters(trackSelector.buildUponParameters()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, listen));
        } else {
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, listen).build());
        }
    }

    boolean pauseVideo(String id) {
        if (player == null || id == null || !id.equals(videoId())) return false;
        boolean resume = player.getPlayWhenReady() && player.getPlaybackState() != Player.STATE_ENDED
                && player.getPlayerError() == null;
        player.pause();
        persistPosition();
        return resume;
    }

    // A closing window must never stop a newer selection or resume the old audio by itself.
    void closeVideo(String id, boolean restoreAudio) {
        if (player == null || mediaSession == null || id == null || !id.equals(videoId())) return;
        persistPosition();
        AudioQueue queue = suspendedAudio;
        suspendedAudio = null;
        activeVideoItem = null;
        videoListening = false;
        videoSurfaceAttached = false;
        pendingVideoStart = false;
        player.pause();
        player.stop();
        player.clearMediaItems();
        mediaSession.setSessionActivity(sessionActivity(MainActivity.class));
        if (queue != null) {
            player.setRepeatMode(queue.repeat);
            player.setShuffleModeEnabled(queue.shuffle);
            player.setPlaybackParameters(queue.parameters);
            player.setTrackSelectionParameters(queue.trackSelection);
        }
        resetAudioDefaultDecoderState();
        if (queue != null && restoreAudio && !queue.items.isEmpty()) {
            player.setMediaItems(queue.items, queue.index, queue.position);
            player.prepare();
        }
    }

    void disconnectLan() {
        synchronized (lanLock) {
            if (cachedLanClient != null) {
                cachedLanClient.evictConnections();
                cachedLanClient = null;
                cachedLanKey = null;
            }
        }
        if (player == null) return;
        boolean lanQueue = "lan".equals(getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString("playSource", "local"));
        VideoSource video = VideoSource.fromMediaId(videoId());
        if (video != null) {
            if (lanQueue && suspendedAudio != null) suspendedAudio.items.clear();
            if ("local".equals(video.source)) return;
            closeVideo(video.mediaId(), true);
        } else if (lanQueue) {
            persistPosition();
            player.stop();
            player.clearMediaItems();
        } else return;
        clearSleep();
    }

    private String previousMediaId;
    private final Object lanLock = new Object();
    private final Object lanRediscoverLock = new Object();
    private volatile boolean serviceDestroyed = false;
    private LanClient cachedLanClient;
    private String cachedLanKey;
    private long lastLanRediscoverMs = -5_000L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable saveProgress = new Runnable() {
        @Override public void run() {
            persistPosition();
            handler.postDelayed(this, 5000);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        appContext = getApplicationContext();
        try {
            // Route content:// and file:// to Android DefaultDataSource, and https:// dynamically via PairingStore with auto-rediscovery.
            DataSource.Factory lanHttpFactory = ReconnectingLanDataSource::new;
            DefaultDataSource.Factory sourceFactory = new DefaultDataSource.Factory(this, lanHttpFactory);

            // Keep 48 MB floor for lossless LAN audio while capping streaming video buffers safely inside Java heap.
            final long maxHeapBytes = Runtime.getRuntime().maxMemory();
            DefaultLoadControl loadControl = new DefaultLoadControl(
                    new DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE),
                    30_000, 30_000,
                    90_000, 90_000,
                    1_500, 1_500,
                    3_000, 3_000,
                    C.LENGTH_UNSET,
                    false, false,
                    0, false) {
                @Override
                protected int calculateTargetBufferBytes(
                        LoadControl.Parameters parameters,
                        ExoTrackSelection[] trackSelectionArray) {
                    return VideoCompatibility.targetBufferBytes(
                            maxHeapBytes,
                            super.calculateTargetBufferBytes(parameters, trackSelectionArray));
                }
            };

            DefaultLoadErrorHandlingPolicy loadErrorPolicy = new DefaultLoadErrorHandlingPolicy(5) {
                @Override
                public long getRetryDelayMsFor(LoadErrorInfo loadErrorInfo) {
                    if (loadErrorInfo.exception instanceof HttpDataSource.InvalidResponseCodeException) {
                        int code = ((HttpDataSource.InvalidResponseCodeException) loadErrorInfo.exception).responseCode;
                        if (code >= 400 && code < 500 && code != 408 && code != 429) {
                            return C.TIME_UNSET;
                        }
                    }
                    long base = super.getRetryDelayMsFor(loadErrorInfo);
                    if (base == C.TIME_UNSET) return C.TIME_UNSET;
                    return Math.min(base, 1_500L);
                }
            };

            defaultMediaSourceFactory = new DefaultMediaSourceFactory(this)
                    .setDataSourceFactory(sourceFactory)
                    .setLoadErrorHandlingPolicy(loadErrorPolicy);
            DefaultExtractorsFactory mp4TolerantExtractors = new DefaultExtractorsFactory()
                    .setMp4ExtractorFlags(Mp4Extractor.FLAG_WORKAROUND_IGNORE_EDIT_LISTS);
            mp4TolerantMediaSourceFactory = new DefaultMediaSourceFactory(sourceFactory, mp4TolerantExtractors)
                    .setLoadErrorHandlingPolicy(loadErrorPolicy);

            boolean hasFfmpeg = false;
            try {
                hasFfmpeg = FfmpegLibrary.isAvailable();
            } catch (Throwable ignored) {
                hasFfmpeg = false;
            }
            ffmpegAvailable = hasFfmpeg;
            ffmpegMediaSourceFactory = ffmpegAvailable ? new FfmpegMediaSourceFactory(sourceFactory) : null;

            trackSelector = new DefaultTrackSelector(this);
            AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build();

            ExoPlayer builtPlayer = null;
            try {
                decoderManager = new DecoderManager(DecoderMode.AUTO, DecoderMode.AUTO);
                final int ffmpegThreads = VideoCompatibility.optimalFfmpegThreads(
                        Runtime.getRuntime().availableProcessors());
                NextRenderersFactory nextRenderersFactory = new NextRenderersFactory(this) {
                    @Override
                    protected void buildVideoRenderers(
                            Context context,
                            int extensionRendererMode,
                            MediaCodecSelector mediaCodecSelector,
                            boolean enableDecoderFallback,
                            Handler eventHandler,
                            VideoRendererEventListener eventListener,
                            long allowedVideoJoiningTimeMs,
                            ArrayList<Renderer> out) {
                        super.buildVideoRenderers(context, extensionRendererMode, mediaCodecSelector,
                                enableDecoderFallback, eventHandler, eventListener, allowedVideoJoiningTimeMs, out);
                        for (int i = 0; i < out.size(); i++) {
                            if (out.get(i) instanceof FfmpegVideoRenderer) {
                                out.set(i, new FfmpegVideoRenderer(
                                        allowedVideoJoiningTimeMs,
                                        eventHandler,
                                        eventListener,
                                        MAX_DROPPED_VIDEO_FRAME_COUNT_TO_NOTIFY,
                                        ffmpegThreads,
                                        8,
                                        6));
                            }
                        }
                    }
                }.setDecoderManager(decoderManager);
                nextRenderersFactory.forceEnableMediaCodecAsynchronousQueueing();
                nextRenderersFactory.setEnableDecoderFallback(true);
                nextRenderersFactory.setExtensionRendererMode(
                        ffmpegAvailable ? DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON
                                : DefaultRenderersFactory.EXTENSION_RENDERER_MODE_OFF);
                builtPlayer = new ExoPlayer.Builder(this, nextRenderersFactory)
                        .setTrackSelector(trackSelector)
                        .setLoadControl(loadControl)
                        .setHandleAudioBecomingNoisy(true)
                        .setMediaSourceFactory(defaultMediaSourceFactory)
                        .build();
                decoderManager.attach(builtPlayer);
            } catch (Throwable ignored) {
                if (decoderManager != null) {
                    try { decoderManager.detach(); } catch (Throwable ignoredDetach) {}
                    decoderManager = null;
                }
                if (builtPlayer != null) {
                    try { builtPlayer.release(); } catch (Throwable ignoredRelease) {}
                    builtPlayer = null;
                }
                ffmpegAvailable = false;
                ffmpegMediaSourceFactory = null;
                trackSelector = new DefaultTrackSelector(this);
                DefaultRenderersFactory fallbackFactory = new DefaultRenderersFactory(this)
                        .setEnableDecoderFallback(true);
                fallbackFactory.forceEnableMediaCodecAsynchronousQueueing();
                builtPlayer = new ExoPlayer.Builder(this, fallbackFactory)
                        .setTrackSelector(trackSelector)
                        .setLoadControl(loadControl)
                        .setHandleAudioBecomingNoisy(true)
                        .setMediaSourceFactory(defaultMediaSourceFactory)
                        .build();
            }
            player = builtPlayer;
            player.setWakeMode(C.WAKE_MODE_NETWORK);
            player.setAudioAttributes(audioAttributes, true);

            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            int repeatMode = prefs.getInt("repeatMode", Player.REPEAT_MODE_OFF);
            if (repeatMode >= Player.REPEAT_MODE_OFF && repeatMode <= Player.REPEAT_MODE_ALL) {
                player.setRepeatMode(repeatMode);
            }
            player.setShuffleModeEnabled(prefs.getBoolean("shuffleMode", false));

            player.addListener(new Player.Listener() {
                @Override public void onMediaItemTransition(MediaItem item, int reason) {
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && previousMediaId != null) {
                        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
                                .putLong("position:" + previousMediaId, 0).apply();
                    }
                    previousMediaId = item == null ? null : item.mediaId;
                    // Video buttons, double taps and the system session share the same interval.
                    boolean video = VideoSource.fromMediaId(previousMediaId) != null;
                    player.setSeekBackIncrementMs(video ? VideoWindow.SEEK_MS : C.DEFAULT_SEEK_BACK_INCREMENT_MS);
                    player.setSeekForwardIncrementMs(video ? VideoWindow.SEEK_MS : C.DEFAULT_SEEK_FORWARD_INCREMENT_MS);
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && "track".equals(sleepMode)) {
                        finishTrackSleep();
                    }
                }
                @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
                    smooth.resetSamples();
                    if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION && "track".equals(sleepMode)) {
                        finishTrackSleep();
                    }
                }
                @Override public void onIsPlayingChanged(boolean playing) {
                    updateFrameChecks();
                }
                @Override public void onPlaybackParametersChanged(PlaybackParameters parameters) {
                    updateFrameChecks();
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) {
                        String activeId = videoId();
                        if (activeId != null && activeVideoItem != null && activeId.equals(activeVideoItem.mediaId)) {
                            if (!escalatingVideoFallback && recoverTracks(activeId, player.getCurrentTracks())) return;
                            videoHasBeenReady = true;
                        }
                    } else if (state == Player.STATE_ENDED) {
                        persistPosition();
                        if ("track".equals(sleepMode)) finishTrackSleep();
                    }
                }
                @Override public void onTracksChanged(Tracks tracks) {
                    if (player.getPlaybackState() != Player.STATE_READY) return;
                    String activeId = videoId();
                    if (activeId != null && activeVideoItem != null && activeId.equals(activeVideoItem.mediaId)
                            && !escalatingVideoFallback) {
                        recoverTracks(activeId, tracks);
                    }
                }
                @Override public void onPlayerError(PlaybackException error) {
                    String activeId = videoId();
                    if (activeId == null || activeVideoItem == null || !activeId.equals(activeVideoItem.mediaId)) return;
                    VideoCompatibility.PlaybackPlan next = VideoCompatibility.nextPlan(
                            videoPlan, error.errorCode, error.getCause(),
                            extractRendererName(error), extractRendererMimeType(error), ffmpegAvailable);
                    boolean tryPc = VideoCompatibility.isFormatOrCodecError(error.errorCode)
                            && (next == null || next.video != videoPlan.video)
                            && VideoCompatibility.classifyFailure(error.errorCode, error.getCause(),
                                    extractRendererName(error), extractRendererMimeType(error)) != VideoCompatibility.TrackScope.AUDIO;
                    recoverVideo(activeId, next, tryPc, error);
                }
            });
            mediaSession = new MediaSession.Builder(this, player)
                    .setSessionActivity(sessionActivity(MainActivity.class)).build();
            activeInstance = this;
            handler.postDelayed(saveProgress, 5000);
        } catch (Exception failure) {
            if (activeInstance == this) activeInstance = null;
            stopSelf();
        }
    }

    private static boolean isCancelledFailure(Throwable error) {
        if (Thread.currentThread().isInterrupted()) return true;
        for (Throwable cur = error; cur != null; cur = cur.getCause()) {
            if (cur instanceof InterruptedException) return true;
            if (cur instanceof InterruptedIOException && !(cur instanceof SocketTimeoutException)) return true;
        }
        return false;
    }

    private LanClient getLanClient() throws Exception {
        if (serviceDestroyed) throw new IOException("播放服务已停止");
        JSONObject pairing = new PairingStore(this).load();
        if (pairing == null) throw new IOException("手机未与电脑配对");
        String key = pairing.getString("host") + ":" + pairing.getInt("port") + ":"
                + pairing.getString("fingerprint") + ":" + pairing.getString("token");
        synchronized (lanLock) {
            if (serviceDestroyed) throw new IOException("播放服务已停止");
            if (cachedLanClient == null || !key.equals(cachedLanKey)) {
                LanClient prev = cachedLanClient;
                cachedLanClient = new LanClient(pairing);
                cachedLanKey = key;
                if (prev != null) prev.evictConnections();
            }
            return cachedLanClient;
        }
    }

    @Nullable
    private LanClient discoverLanCandidate(LanClient failedClient, JSONObject outCandidateMeta) {
        synchronized (lanRediscoverLock) {
            synchronized (lanLock) {
                if (serviceDestroyed) return null;
                if (cachedLanClient != null && cachedLanClient != failedClient) {
                    return failedClient.sameIdentity(cachedLanClient) ? cachedLanClient : null;
                }
            }
            long now = SystemClock.elapsedRealtime();
            if (now - lastLanRediscoverMs < 5_000L) return null;
            lastLanRediscoverMs = now;
            try {
                PairingStore store = new PairingStore(this);
                JSONObject pairing = store.load();
                if (pairing == null || serviceDestroyed) return null;
                String fingerprint = pairing.optString("fingerprint", "");
                String deviceId = pairing.optString("deviceId", "");
                String token = pairing.optString("token", "");
                if (!fingerprint.equals(failedClient.fingerprint())
                        || !deviceId.equals(failedClient.deviceId())
                        || !token.equals(failedClient.token())) {
                    return null;
                }
                LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
                if (found == null || serviceDestroyed) return null;
                JSONObject updated = new JSONObject(pairing.toString());
                updated.put("host", found.host).put("port", found.port);
                outCandidateMeta.put("fingerprint", fingerprint)
                        .put("deviceId", deviceId)
                        .put("token", token)
                        .put("host", found.host)
                        .put("port", found.port)
                        .put("isProbe", true);
                return new LanClient(updated);
            } catch (Exception ignored) {
                return null;
            }
        }
    }

    private boolean adoptRediscoveredLanClient(LanClient failedClient, LanClient probe, JSONObject meta) {
        String fingerprint = meta.optString("fingerprint", "");
        String deviceId = meta.optString("deviceId", "");
        String token = meta.optString("token", "");
        String host = meta.optString("host", "");
        int port = meta.optInt("port", 0);
        if (fingerprint.isEmpty() || host.isEmpty() || port < 1 || port > 65535) return false;
        String nextKey = host + ":" + port + ":" + fingerprint + ":" + token;
        synchronized (lanLock) {
            if (serviceDestroyed) return false;
            if (cachedLanClient != failedClient) {
                return false;
            }
            try {
                if (!new PairingStore(this).updateHostPortIfMatches(fingerprint, deviceId, token, host, port)) {
                    return false;
                }
            } catch (Exception ignored) {
                return false;
            }
            LanClient prev = cachedLanClient;
            cachedLanClient = probe;
            cachedLanKey = nextKey;
            if (prev != null && prev != probe) prev.evictConnections();
            return true;
        }
    }

    private final class ReconnectingLanDataSource implements DataSource {
        @Nullable private final String playlistPrefix;

        ReconnectingLanDataSource() { this(null); }
        ReconnectingLanDataSource(@Nullable String playlistPrefix) { this.playlistPrefix = playlistPrefix; }
        private final List<TransferListener> transferListeners = new ArrayList<>();
        private DataSource delegate;
        private LanClient currentClient;

        @Override public void addTransferListener(TransferListener transferListener) {
            if (transferListener == null) return;
            transferListeners.add(transferListener);
            if (delegate != null) delegate.addTransferListener(transferListener);
        }

        @Override public long open(DataSpec dataSpec) throws IOException {
            close();
            LanClient client;
            try {
                client = getLanClient();
            } catch (Exception failure) {
                throw failure instanceof IOException ? (IOException) failure : new IOException(failure.getMessage(), failure);
            }
            DataSpec targetSpec = rewriteLanUri(dataSpec, client);
            IOException lastNetworkFailure;
            try {
                return openWithClient(client, targetSpec);
            } catch (HttpDataSource.InvalidResponseCodeException statusFailure) {
                throw statusFailure;
            } catch (IOException networkFailure) {
                close();
                if (serviceDestroyed || isCancelledFailure(networkFailure)) throw networkFailure;
                if (playlistPrefix != null && networkFailure.getCause() instanceof SocketTimeoutException) {
                    throw networkFailure;
                }
                lastNetworkFailure = networkFailure;
            }
            // 先驱逐可能已半开假死的空闲长连接，在原地址快速建新连接重试一次，避免无谓等待 UDP 广播超时。
            client.evictConnections();
            try {
                return openWithClient(client, targetSpec);
            } catch (HttpDataSource.InvalidResponseCodeException statusFailure) {
                throw statusFailure;
            } catch (IOException retrySameHostFailure) {
                close();
                if (serviceDestroyed || isCancelledFailure(retrySameHostFailure)) throw retrySameHostFailure;
                lastNetworkFailure = retrySameHostFailure;
            }
            JSONObject meta = new JSONObject();
            LanClient candidate = discoverLanCandidate(client, meta);
            if (candidate == null) throw lastNetworkFailure;
            boolean isProbe = meta.optBoolean("isProbe", false);
            boolean adopted = false;
            try {
                long len = openWithClient(candidate, rewriteLanUri(dataSpec, candidate));
                if (isProbe) {
                    if (!adoptRediscoveredLanClient(client, candidate, meta)) {
                        close();
                        throw new IOException("配对状态已变更");
                    }
                    adopted = true;
                }
                return len;
            } catch (IOException retryFailure) {
                close();
                throw retryFailure;
            } finally {
                if (isProbe && !adopted) candidate.close();
            }
        }

        private DataSpec rewriteLanUri(DataSpec dataSpec, LanClient client) throws IOException {
            Uri uri = dataSpec.uri;
            if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) {
                throw new IOException("无效的局域网媒体协议");
            }
            String path = uri.getEncodedPath();
            if (!LanClient.validMediaStreamPath(path) || uri.getEncodedQuery() != null || uri.getEncodedFragment() != null
                    || (playlistPrefix != null && (!path.startsWith(playlistPrefix)
                            || path.indexOf('/', playlistPrefix.length()) >= 0))) {
                throw new IOException("无效的局域网媒体路径");
            }
            Uri rewritten = Uri.parse(client.mediaUrl(path));
            if (rewritten.equals(uri)) return dataSpec;
            return dataSpec.buildUpon().setUri(rewritten).build();
        }

        private long openWithClient(LanClient client, DataSpec spec) throws IOException {
            DataSource next = new OkHttpDataSource.Factory(playlistPrefix == null ? client.mediaClient() : client.smoothClient())
                    .setDefaultRequestProperties(Collections.singletonMap("Authorization", "Bearer " + client.token()))
                    .createDataSource();
            for (TransferListener listener : transferListeners) next.addTransferListener(listener);
            delegate = next;
            currentClient = client;
            return next.open(spec);
        }

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (delegate == null) return C.RESULT_END_OF_INPUT;
            try {
                return delegate.read(buffer, offset, length);
            } catch (IOException failure) {
                if (!serviceDestroyed && !isCancelledFailure(failure)) {
                    LanClient active = currentClient;
                    if (active != null) active.evictConnections();
                }
                throw failure;
            }
        }

        @Override @Nullable public Uri getUri() {
            return delegate == null ? null : delegate.getUri();
        }

        @Override public java.util.Map<String, List<String>> getResponseHeaders() {
            return delegate == null ? Collections.emptyMap() : delegate.getResponseHeaders();
        }

        @Override public void close() throws IOException {
            currentClient = null;
            if (delegate != null) {
                DataSource current = delegate;
                delegate = null;
                current.close();
            }
        }
    }

    private void finishTrackSleep() {
        completeSleep();
    }

    @Override public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        super.onStartCommand(intent, flags, startId);
        boolean active = player != null
                && player.getMediaItemCount() > 0
                && player.getPlaybackState() != Player.STATE_IDLE
                && player.getPlaybackState() != Player.STATE_ENDED
                && player.getPlayerError() == null;
        return (active || FloatingLyricsService.isRunning()) ? START_STICKY : START_NOT_STICKY;
    }

    @Override public void onTaskRemoved(@Nullable Intent rootIntent) {
        boolean activelyPlaying = player != null
                && player.getPlayWhenReady()
                && player.getMediaItemCount() > 0
                && player.getPlayerError() == null
                && player.getPlaybackState() != Player.STATE_IDLE
                && player.getPlaybackState() != Player.STATE_ENDED;
        if (activelyPlaying || FloatingLyricsService.isRunning()) {
            return;
        }
        stopSelf();
    }

    @Override
    public ListenableFuture<Void> onUpdateNotificationAsync(MediaSession session, boolean startInForegroundRequired) {
        // 定时结束后发送关机请求期间保持已有前台服务，避免暂停瞬间被系统降级并掐断后台网络。
        boolean forceFg = !startInForegroundRequired && keepForegroundForShutdown && "sending".equals(remoteShutdownPhase);
        try {
            return super.onUpdateNotificationAsync(session, startInForegroundRequired || forceFg);
        } catch (RuntimeException failure) {
            if (forceFg) {
                keepForegroundForShutdown = false;
                return super.onUpdateNotificationAsync(session, false);
            }
            throw failure;
        }
    }

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) { return mediaSession; }

    @Override public void onDestroy() {
        if (activeInstance == this) activeInstance = null;
        synchronized (lanLock) {
            serviceDestroyed = true;
        }
        handler.removeCallbacks(saveProgress);
        resetSmoothMode(null);
        qualityIo.shutdownNow();
        cancelPendingVideoFallback();
        clearSleep();
        persistPosition();
        activeVideoItem = null;
        videoListening = false;
        videoSurfaceAttached = false;
        pendingVideoStart = false;
        videoHasBeenReady = false;
        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }
        if (decoderManager != null) {
            try { decoderManager.detach(); } catch (RuntimeException ignored) {}
            decoderManager = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        synchronized (lanLock) {
            if (cachedLanClient != null) {
                cachedLanClient.close();
                cachedLanClient = null;
                cachedLanKey = null;
            }
        }
        super.onDestroy();
    }

    private void persistPosition() {
        if (player == null) return;
        MediaItem item = player.getCurrentMediaItem();
        if (item == null || item.mediaId.isEmpty()) return;
        int state = player.getPlaybackState();
        if (state == Player.STATE_IDLE) return;
        long pos = state == Player.STATE_ENDED ? 0L : Math.max(0L, player.getCurrentPosition());
        if (item.mediaId.equals(lastSavedMediaId) && pos == lastSavedPositionMs) return;
        lastSavedMediaId = item.mediaId;
        lastSavedPositionMs = pos;
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
                .putLong("position:" + item.mediaId, pos)
                .apply();
    }
}
