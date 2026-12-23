package app.onkyou.mobile;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.TransferListener;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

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
        REMOTE_SHUTDOWN_SEQ.incrementAndGet();
        sleepShutdownPc = false;
        remoteShutdownPhase = "idle";
        remoteShutdownAtEpochMs = 0L;
        remoteShutdownDelaySec = 0;
        remoteShutdownMessage = "";
        notifySleepChanged();
    }

    static void syncRemoteShutdownState(String phase, int remainingSec, int delaySec, String message) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> syncRemoteShutdownState(phase, remainingSec, delaySec, message));
            return;
        }
        REMOTE_SHUTDOWN_SEQ.incrementAndGet();
        remoteShutdownPhase = phase == null ? "idle" : phase;
        remoteShutdownDelaySec = Math.max(0, delaySec);
        remoteShutdownAtEpochMs = "scheduled".equals(remoteShutdownPhase) && remainingSec > 0
                ? System.currentTimeMillis() + remainingSec * 1000L
                : 0L;
        remoteShutdownMessage = message == null ? "" : message;
        notifySleepChanged();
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
        if (shouldShutdown && context != null) {
            // 在 player.pause() 释放 ExoPlayer WAKE_MODE_NETWORK 之前提前接管唤醒锁，消除息屏挂起间隙。
            wakeLock = acquireRemoteShutdownWakeLock(context);
        }
        if (service != null && service.player != null) {
            service.player.pause();
            service.persistPosition();
        }
        if (shouldShutdown) {
            triggerRemoteShutdownLocked(context, wakeLock);
        } else {
            releaseWakeLockQuietly(wakeLock);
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

    private static void releaseWakeLockQuietly(@Nullable PowerManager.WakeLock wakeLock) {
        if (wakeLock == null) return;
        try {
            if (wakeLock.isHeld()) wakeLock.release();
        } catch (RuntimeException ignored) { }
    }

    private static void triggerRemoteShutdownLocked(@Nullable Context context, @Nullable PowerManager.WakeLock wakeLock) {
        long seq = REMOTE_SHUTDOWN_SEQ.incrementAndGet();
        if (context == null) {
            releaseWakeLockQuietly(wakeLock);
            remoteShutdownPhase = "error";
            remoteShutdownAtEpochMs = 0L;
            remoteShutdownDelaySec = 0;
            remoteShutdownMessage = "无法发送电脑关机指令：播放服务上下文不可用。";
            return;
        }
        remoteShutdownPhase = "sending";
        remoteShutdownAtEpochMs = 0L;
        remoteShutdownDelaySec = 0;
        remoteShutdownMessage = "正在发送电脑关机指令…";
        try {
            Context app = context.getApplicationContext();
            POWER_IO.execute(() -> sendRemoteShutdown(app, seq, wakeLock));
        } catch (RuntimeException rejected) {
            releaseWakeLockQuietly(wakeLock);
            remoteShutdownPhase = "error";
            remoteShutdownAtEpochMs = 0L;
            remoteShutdownDelaySec = 0;
            remoteShutdownMessage = "无法调度电脑关机任务，请重试。";
        }
    }

    private static boolean pairingMatches(JSONObject current, String fingerprint, String deviceId, String token) {
        return current != null
                && fingerprint.equals(current.optString("fingerprint", ""))
                && deviceId.equals(current.optString("deviceId", ""))
                && token.equals(current.optString("token", ""));
    }

    private static void sendRemoteShutdown(Context context, long seq, @Nullable PowerManager.WakeLock preAcquiredLock) {
        PowerManager.WakeLock wakeLock = preAcquiredLock;
        try {
            if (REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            if (wakeLock == null) {
                wakeLock = acquireRemoteShutdownWakeLock(context);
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
            postRemoteShutdownResult(seq, "error", 0, 0, "无法连接电脑执行关机，请检查局域网与后台同步服务。");
        } finally {
            releaseWakeLockQuietly(wakeLock);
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
        try {
            try (Response response = client.requestJson("POST", "/v1/power/shutdown", new JSONObject())) {
                String raw = response.body() == null ? "{}" : response.body().string();
                return new JSONObject(raw);
            }
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException networkFailure) {
            if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
                return null;
            }
            LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
            if (found == null) throw networkFailure;
            if (REMOTE_SHUTDOWN_SEQ.get() != seq || !pairingMatches(store.load(), fingerprint, deviceId, token)) {
                return null;
            }
            JSONObject candidate = new JSONObject(pairing.toString());
            candidate.put("host", found.host);
            candidate.put("port", found.port);
            LanClient retryClient = new LanClient(candidate);
            try (Response retry = retryClient.requestJson("POST", "/v1/power/shutdown", new JSONObject())) {
                String raw = retry.body() == null ? "{}" : retry.body().string();
                try {
                    store.updateHostPortIfMatches(fingerprint, deviceId, token, found.host, found.port);
                } catch (Exception ignored) { }
                return new JSONObject(raw);
            } finally {
                retryClient.close();
            }
        } finally {
            client.close();
        }
    }

    private static void postRemoteShutdownResult(long seq, String phase, int remainingSec, int delaySec, String message) {
        SLEEP_HANDLER.post(() -> {
            if (REMOTE_SHUTDOWN_SEQ.get() != seq) return;
            remoteShutdownPhase = phase;
            remoteShutdownDelaySec = Math.max(0, delaySec);
            remoteShutdownAtEpochMs = "scheduled".equals(phase) && remainingSec > 0
                    ? System.currentTimeMillis() + remainingSec * 1000L
                    : 0L;
            remoteShutdownMessage = message == null ? "" : message;
            notifySleepChanged();
        });
    }

    private static void notifySleepChanged() {
        SleepListener listener = sleepListener;
        if (listener != null) listener.onSleepChanged();
    }

    private MediaSession mediaSession;
    private ExoPlayer player;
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

    void openVideo(MediaItem item) {
        if (player == null || mediaSession == null || item == null) return;
        if (item.mediaId.equals(videoId())) {
            setListening(item.mediaId, false);
            if (player.getPlaybackState() == Player.STATE_ENDED) {
                player.seekTo(0);
                player.prepare();
                player.play();
            } else if (player.getPlayerError() != null) {
                player.prepare();
                player.play();
            }
            return;
        }
        persistPosition();
        if (suspendedAudio == null) suspendedAudio = new AudioQueue(player);
        player.pause();
        player.setRepeatMode(Player.REPEAT_MODE_OFF);
        player.setShuffleModeEnabled(false);
        player.setPlaybackParameters(PlaybackParameters.DEFAULT);
        player.setTrackSelectionParameters(suspendedAudio.trackSelection.buildUpon().clearOverrides().build());
        long position = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getLong("position:" + item.mediaId, 0);
        player.setMediaItem(item, position);
        setListening(item.mediaId, false);
        mediaSession.setSessionActivity(sessionActivity(VideoActivity.class));
        player.prepare();
        player.play();
    }

    void setListening(String id, boolean listen) {
        if (player == null || id == null || !id.equals(videoId())) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, listen).build());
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
        player.pause();
        player.stop();
        setListening(id, false);
        player.clearMediaItems();
        mediaSession.setSessionActivity(sessionActivity(MainActivity.class));
        if (queue == null) return;
        player.setRepeatMode(queue.repeat);
        player.setShuffleModeEnabled(queue.shuffle);
        player.setPlaybackParameters(queue.parameters);
        player.setTrackSelectionParameters(queue.trackSelection);
        if (restoreAudio && !queue.items.isEmpty()) {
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

            DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                    .setBufferDurationsMs(20_000, 60_000, 1_000, 2_000)
                    .setTargetBufferBytes(32 * 1024 * 1024)
                    .setPrioritizeTimeOverSizeThresholds(false)
                    .build();

            player = new ExoPlayer.Builder(this)
                    .setLoadControl(loadControl)
                    .setHandleAudioBecomingNoisy(true)
                    .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(sourceFactory))
                    .build();
            player.setWakeMode(C.WAKE_MODE_NETWORK);
            player.setAudioAttributes(AudioAttributes.DEFAULT, true);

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
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && "track".equals(sleepMode)) {
                        finishTrackSleep();
                    }
                }
                @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
                    if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION && "track".equals(sleepMode)) {
                        finishTrackSleep();
                    }
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_ENDED) {
                        persistPosition();
                        if ("track".equals(sleepMode)) finishTrackSleep();
                    }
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
        private final List<TransferListener> transferListeners = new ArrayList<>();
        private DataSource delegate;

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
            try {
                return openWithClient(client, targetSpec);
            } catch (HttpDataSource.InvalidResponseCodeException statusFailure) {
                throw statusFailure;
            } catch (IOException networkFailure) {
                close();
                if (serviceDestroyed || isCancelledFailure(networkFailure)) throw networkFailure;
                JSONObject meta = new JSONObject();
                LanClient candidate = discoverLanCandidate(client, meta);
                if (candidate == null) throw networkFailure;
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
        }

        private DataSpec rewriteLanUri(DataSpec dataSpec, LanClient client) throws IOException {
            Uri uri = dataSpec.uri;
            if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) {
                throw new IOException("无效的局域网媒体协议");
            }
            String path = uri.getEncodedPath();
            if (!LanClient.validMediaStreamPath(path)) {
                throw new IOException("无效的局域网媒体路径");
            }
            Uri rewritten = Uri.parse(client.url(path));
            if (rewritten.equals(uri)) return dataSpec;
            return dataSpec.buildUpon().setUri(rewritten).build();
        }

        private long openWithClient(LanClient client, DataSpec spec) throws IOException {
            DataSource next = new OkHttpDataSource.Factory(client.mediaClient())
                    .setDefaultRequestProperties(Collections.singletonMap("Authorization", "Bearer " + client.token()))
                    .createDataSource();
            for (TransferListener listener : transferListeners) next.addTransferListener(listener);
            delegate = next;
            return next.open(spec);
        }

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (delegate == null) return C.RESULT_END_OF_INPUT;
            return delegate.read(buffer, offset, length);
        }

        @Override @Nullable public Uri getUri() {
            return delegate == null ? null : delegate.getUri();
        }

        @Override public java.util.Map<String, List<String>> getResponseHeaders() {
            return delegate == null ? Collections.emptyMap() : delegate.getResponseHeaders();
        }

        @Override public void close() throws IOException {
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

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) { return mediaSession; }

    @Override public void onDestroy() {
        if (activeInstance == this) activeInstance = null;
        synchronized (lanLock) {
            serviceDestroyed = true;
        }
        handler.removeCallbacks(saveProgress);
        clearSleep();
        persistPosition();
        if (mediaSession != null) mediaSession.release();
        if (player != null) player.release();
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
