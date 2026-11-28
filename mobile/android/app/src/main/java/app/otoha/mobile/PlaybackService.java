package app.otoha.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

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
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_ENDED) persistPosition();
                }
            });
            mediaSession = new MediaSession.Builder(this, player).build();
            handler.postDelayed(saveProgress, 5000);
        } catch (Exception failure) {
            stopSelf();
        }
    }

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) { return mediaSession; }

    @Override public void onDestroy() {
        handler.removeCallbacks(saveProgress);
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
