package app.onkyou.mobile;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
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
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

@OptIn(markerClass = UnstableApi.class)
public final class PlaybackService extends MediaSessionService {
    interface SleepListener { void onSleepChanged(); }

    static final String PREFS_NAME = "onkyou_mobile_progress";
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
                    service.persistPosition();
                }
                sleepMode = "off";
                sleepEndElapsedMs = 0L;
                notifySleepChanged();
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
        if (Looper.myLooper() != Looper.getMainLooper()) {
            SLEEP_HANDLER.post(() -> setSleep(mode, minutes));
            return;
        }
        SLEEP_HANDLER.removeCallbacks(SLEEP_TICK);
        if ("timer".equals(mode) && minutes >= 1 && minutes <= 240) {
            sleepMode = "timer";
            sleepEndElapsedMs = SystemClock.elapsedRealtime() + minutes * 60_000L;
            SLEEP_HANDLER.postDelayed(SLEEP_TICK, Math.min(1000L, Math.max(150L, minutes * 60_000L)));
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
    private LanClient cachedLanClient;
    private String cachedLanKey;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable saveProgress = new Runnable() {
        @Override public void run() {
            persistPosition();
            handler.postDelayed(this, 5000);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        try {
            // Route content:// and file:// to Android DefaultDataSource, and https:// dynamically via PairingStore.
            DataSource.Factory lanHttpFactory = () -> {
                try {
                    LanClient client = getLanClient();
                    return new OkHttpDataSource.Factory(client.mediaClient())
                            .setDefaultRequestProperties(Collections.singletonMap("Authorization", "Bearer " + client.token()))
                            .createDataSource();
                } catch (Exception failure) {
                    return new FailingDataSource(failure);
                }
            };
            DefaultDataSource.Factory sourceFactory = new DefaultDataSource.Factory(this, lanHttpFactory);

            player = new ExoPlayer.Builder(this)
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

    private LanClient getLanClient() throws Exception {
        JSONObject pairing = new PairingStore(this).load();
        if (pairing == null) throw new IOException("手机未与电脑配对");
        String key = pairing.getString("host") + ":" + pairing.getInt("port") + ":"
                + pairing.getString("fingerprint") + ":" + pairing.getString("token");
        synchronized (lanLock) {
            if (cachedLanClient == null || !key.equals(cachedLanKey)) {
                LanClient prev = cachedLanClient;
                cachedLanClient = new LanClient(pairing);
                cachedLanKey = key;
                if (prev != null) prev.evictConnections();
            }
            return cachedLanClient;
        }
    }

    private void finishTrackSleep() {
        sleepMode = "off";
        sleepEndElapsedMs = 0L;
        if (player != null) {
            player.pause();
            persistPosition();
        }
        notifySleepChanged();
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

    private static final class FailingDataSource extends BaseDataSource {
        private final Exception failure;

        FailingDataSource(Exception failure) {
            super(true);
            this.failure = failure;
        }

        @Override public long open(DataSpec dataSpec) throws IOException {
            throw failure instanceof IOException ? (IOException) failure : new IOException(failure.getMessage(), failure);
        }

        @Override public int read(byte[] buffer, int offset, int length) {
            return C.RESULT_END_OF_INPUT;
        }

        @Override @Nullable public Uri getUri() {
            return null;
        }

        @Override public void close() {}
    }
}
