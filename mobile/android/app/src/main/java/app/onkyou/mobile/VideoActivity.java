package app.onkyou.mobile;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

import java.util.Collections;

@OptIn(markerClass = UnstableApi.class)
public final class VideoActivity extends Activity {
    public static final String EXTRA_PATH = "videoPath";
    public static final String EXTRA_URI = "videoUri";
    public static final String EXTRA_TITLE = "videoTitle";

    private PlayerView playerView;
    private ExoPlayer player;
    private LinearLayout errorPanel;
    private TextView errorText;
    private Button retryButton;
    private long resumePosition;
    private boolean resumePlaying = true;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setNavigationBarColor(Color.BLACK);
        if (savedInstanceState != null) {
            resumePosition = savedInstanceState.getLong("position", 0);
            resumePlaying = savedInstanceState.getBoolean("playing", true);
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        playerView = new PlayerView(this);
        playerView.setUseController(true);
        playerView.setControllerShowTimeoutMs(5000);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS);
        root.addView(playerView, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setPadding(dp(12), 0, dp(12), 0);
        toolbar.setBackgroundColor(0xCC000000);
        FrameLayout.LayoutParams toolbarParams = new FrameLayout.LayoutParams(-1, dp(56), Gravity.TOP);
        root.addView(toolbar, toolbarParams);

        Button back = toolbarButton("返回");
        back.setOnClickListener(view -> finish());
        toolbar.addView(back, new LinearLayout.LayoutParams(dp(66), dp(48)));

        TextView title = new TextView(this);
        title.setText(getIntent().getStringExtra(EXTRA_TITLE));
        title.setTextColor(Color.WHITE);
        title.setTextSize(14);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        toolbar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));

        Button rotate = toolbarButton(getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE ? "竖屏" : "横屏");
        rotate.setOnClickListener(view -> setRequestedOrientation(
                getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE
                        ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                        : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE));
        toolbar.addView(rotate, new LinearLayout.LayoutParams(dp(66), dp(48)));

        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setPadding(dp(24), dp(22), dp(24), dp(22));
        GradientDrawable panelBackground = new GradientDrawable();
        panelBackground.setColor(0xFF18251D);
        panelBackground.setCornerRadius(dp(12));
        errorPanel.setBackground(panelBackground);
        errorText = new TextView(this);
        errorText.setTextColor(0xFFEAF2E9);
        errorText.setTextSize(14);
        errorText.setGravity(Gravity.CENTER);
        errorPanel.addView(errorText, new LinearLayout.LayoutParams(-1, -2));
        retryButton = toolbarButton("重试");
        retryButton.setTextColor(0xFFB9DCCC);
        retryButton.setOnClickListener(view -> {
            errorPanel.setVisibility(View.GONE);
            if (player == null) startPlayer();
            else { player.prepare(); player.play(); }
        });
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(dp(96), dp(48));
        retryParams.topMargin = dp(12);
        errorPanel.addView(retryButton, retryParams);
        FrameLayout.LayoutParams panelParams = new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER);
        panelParams.leftMargin = dp(24);
        panelParams.rightMargin = dp(24);
        root.addView(errorPanel, panelParams);
        errorPanel.setVisibility(View.GONE);
        setContentView(root);
    }

    @Override protected void onStart() {
        super.onStart();
        startPlayer();
    }

    @Override protected void onStop() {
        if (player != null) {
            resumePosition = Math.max(0, player.getCurrentPosition());
            resumePlaying = player.getPlayWhenReady();
            playerView.setPlayer(null);
            player.release();
            player = null;
        }
        super.onStop();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        state.putLong("position", player == null ? resumePosition : Math.max(0, player.getCurrentPosition()));
        state.putBoolean("playing", player == null ? resumePlaying : player.getPlayWhenReady());
        super.onSaveInstanceState(state);
    }

    private void startPlayer() {
        if (player != null) return;
        String localUriStr = getIntent().getStringExtra(EXTRA_URI);
        if (localUriStr != null && !localUriStr.isEmpty()) {
            Uri uri = Uri.parse(localUriStr);
            String scheme = uri.getScheme();
            if (!"content".equals(scheme) && !"file".equals(scheme)) {
                showError("本地视频地址无效，请返回作品页重试。", false);
                return;
            }
            DefaultDataSource.Factory localFactory = new DefaultDataSource.Factory(this);
            player = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(localFactory))
                    .build();
            player.addListener(new Player.Listener() {
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) errorPanel.setVisibility(View.GONE);
                }
                @Override public void onPlayerError(PlaybackException error) {
                    boolean codec = error.errorCode >= 4000 && error.errorCode < 5000;
                    showError(codec
                            ? "本手机不支持这段视频的编码。请在电脑端播放，或转换为 H.264/AAC MP4。"
                            : "无法读取本地视频文件，请返回重试。", !codec);
                }
            });
            playerView.setPlayer(player);
            player.setMediaItem(MediaItem.fromUri(uri));
            if (resumePosition > 0) player.seekTo(resumePosition);
            player.prepare();
            if (resumePlaying) player.play();
            return;
        }

        String path = getIntent().getStringExtra(EXTRA_PATH);
        if (path == null || !path.matches("/v1/works/[A-Za-z0-9_-]+/videos/[A-Za-z0-9_-]+")) {
            showError("视频地址无效，请返回作品页重试。", false);
            return;
        }
        try {
            JSONObject pairing = new PairingStore(this).load();
            if (pairing == null) { showError("手机未配对，请返回并重新连接电脑。", false); return; }
            LanClient client = new LanClient(pairing);
            OkHttpDataSource.Factory source = new OkHttpDataSource.Factory(client.mediaClient())
                    .setDefaultRequestProperties(Collections.singletonMap("Authorization", "Bearer " + client.token()));
            player = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(source))
                    .build();
            player.addListener(new Player.Listener() {
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) errorPanel.setVisibility(View.GONE);
                }
                @Override public void onPlayerError(PlaybackException error) {
                    boolean codec = error.errorCode >= 4000 && error.errorCode < 5000;
                    showError(codec
                            ? "本手机不支持这段视频的编码。请在电脑端播放，或转换为 H.264/AAC MP4。"
                            : "视频加载失败。请检查电脑和 Wi-Fi 连接，然后重试。", !codec);
                }
            });
            playerView.setPlayer(player);
            player.setMediaItem(new MediaItem.Builder()
                    .setUri(client.url(path))
                    .setMimeType(MimeTypes.VIDEO_MP4)
                    .build());
            if (resumePosition > 0) player.seekTo(resumePosition);
            player.prepare();
            if (resumePlaying) player.play();
        } catch (Exception failure) {
            showError("无法连接电脑的视频服务。请检查配对和网络后重试。", true);
        }
    }

    private void showError(String message, boolean retry) {
        errorText.setText(message);
        retryButton.setVisibility(retry ? View.VISIBLE : View.GONE);
        errorPanel.setVisibility(View.VISIBLE);
    }

    private Button toolbarButton(String label) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(label);
        button.setTextColor(Color.WHITE);
        button.setTextSize(14);
        button.setBackgroundColor(Color.TRANSPARENT);
        button.setMinWidth(dp(48));
        button.setMinHeight(dp(48));
        return button;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
