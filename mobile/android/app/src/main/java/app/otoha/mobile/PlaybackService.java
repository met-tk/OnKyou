package app.otoha.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import org.json.JSONObject;

import java.util.Collections;

@OptIn(markerClass = UnstableApi.class)
public final class PlaybackService extends MediaSessionService {
    interface SleepListener { void onSleepChanged(); }

    private static final long SLEEP_FADE_MS = 3_000L;
    private static final Handler SLEEP_HANDLER = new Handler(Looper.getMainLooper());
    private static PlaybackService activeInstance;
    private static SleepListener sleepListener;
    private static volatile String sleepMode = "off";
    private static volatile long sleepEndElapsedMs = 0L;
    private static final Runnable SLEEP_TICK = new Runnable() {
        @Override public void run() {
            if (!"timer".equals(sleepMode)) return;
            long remaining = sleepEndElapsedMs - SystemClock.elapsedRealtime();
            if (remaining <= 0L) {
                PlaybackService service = activeInstance;
                if (service != null && service.player != null) {
                    service.player.pause();
                    service.player.setVolume(1f);
                    service.persistPosition();
                }
                sleepMode = "off";
                sleepEndElapsedMs = 0L;
                notifySleepChanged();
                return;
            }
            if (remaining <= SLEEP_FADE_MS) {
                PlaybackService service = activeInstance;
                if (service != null && service.player != null) {
                    service.player.setVolume(Math.max(0f, Math.min(1f, remaining / (float) SLEEP_FADE_MS)));
                }
                SLEEP_HANDLER.postDelayed(this, Math.min(remaining, 150L));
            } else {
                long delay = Math.min(1000L, Math.max(150L, remaining - SLEEP_FADE_MS));
                SLEEP_HANDLER.postDelayed(this, delay);
            }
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
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> setSleep(mode, minutes));
            return;
        }
        SLEEP_HANDLER.removeCallbacks(SLEEP_TICK);
        PlaybackService service = activeInstance;
        if (service != null && service.player != null) service.player.setVolume(1f);
        if ("timer".equals(mode) && minutes >= 1 && minutes <= 240) {
            sleepMode = "timer";
            sleepEndElapsedMs = SystemClock.elapsedRealtime() + minutes * 60_000L;
            SLEEP_HANDLER.postDelayed(SLEEP_TICK, Math.min(1000L, Math.max(150L, minutes * 60_000L - SLEEP_FADE_MS)));
        } else if ("track".equals(mode)) {
            sleepMode = "track";
            sleepEndElapsedMs = 0L;
        } else {
            sleepMode = "off";
            sleepEndElapsedMs = 0L;
        }
        notifySleepChanged();
    }

    static void clearSleep() {
        setSleep("off", 0);
    }

    static String getSleepMode() {
        return sleepMode;
    }

    static long getSleepRemainingMs() {
        if (!"timer".equals(sleepMode)) return 0L;
        return Math.max(0L, sleepEndElapsedMs - SystemClock.elapsedRealtime());
    }

    private static void notifySleepChanged() {
        SleepListener listener = sleepListener;
        if (listener != null) listener.onSleepChanged();
    }

    private MediaSession mediaSession;
    private ExoPlayer player;
    private String previousMediaId;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable saveProgress = new Runnable() {
        @Override public void run() {
            persistPosition();
            handler.postDelayed(this, 5000);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        activeInstance = this;
        try {
            JSONObject pairing = new PairingStore(this).load();
            if (pairing == null) { stopSelf(); return; }
            LanClient client = new LanClient(pairing);
            OkHttpDataSource.Factory source = new OkHttpDataSource.Factory(client.mediaClient())
                    .setDefaultRequestProperties(Collections.singletonMap("Authorization", "Bearer " + client.token()));
            player = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(source))
                    .build();
            player.setAudioAttributes(AudioAttributes.DEFAULT, true);
            int repeatMode = getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE)
                    .getInt("repeatMode", Player.REPEAT_MODE_OFF);
            if (repeatMode >= Player.REPEAT_MODE_OFF && repeatMode <= Player.REPEAT_MODE_ALL)
                player.setRepeatMode(repeatMode);
            player.addListener(new Player.Listener() {
                @Override public void onMediaItemTransition(MediaItem item, int reason) {
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && previousMediaId != null) {
                        getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE).edit()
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
            mediaSession = new MediaSession.Builder(this, player).build();
            handler.postDelayed(saveProgress, 5000);
        } catch (Exception failure) {
            stopSelf();
        }
    }

    private void finishTrackSleep() {
        sleepMode = "off";
        sleepEndElapsedMs = 0L;
        if (player != null) {
            player.pause();
            player.setVolume(1f);
            persistPosition();
        }
        notifySleepChanged();
    }

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) { return mediaSession; }

    @Override public void onDestroy() {
        if (activeInstance == this) activeInstance = null;
        handler.removeCallbacks(saveProgress);
        clearSleep();
        persistPosition();
        if (mediaSession != null) mediaSession.release();
        if (player != null) player.release();
        super.onDestroy();
    }

    private void persistPosition() {
        if (player == null) return;
        MediaItem item = player.getCurrentMediaItem();
        if (item == null || item.mediaId.isEmpty()) return;
        getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE).edit()
                .putLong("position:" + item.mediaId, player.getPlaybackState() == Player.STATE_ENDED ? 0 : Math.max(0, player.getCurrentPosition()))
                .apply();
    }
}
