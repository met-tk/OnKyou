package app.onkyou.mobile;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Rational;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.CheckedTextView;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ListPopupWindow;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.OptIn;
import androidx.appcompat.widget.TooltipCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.media3.ui.PlayerView;

import com.google.common.util.concurrent.ListenableFuture;

@OptIn(markerClass = UnstableApi.class)
public final class VideoActivity extends Activity {
    private PlayerView playerView;
    private VideoGestures gestures;
    private LinearLayout toolbar, errorPanel;
    private TextView title, errorText;
    private ImageButton listen, pip, autoRotate, rotate, retry, smooth;
    private ListPopupWindow qualityMenu;
    private boolean loadingQuality;
    private int qualityRequest;
    private ListenableFuture<MediaController> connection;
    private MediaController controller;
    private String videoId, resumeId;
    private boolean listening, wasInPip;
    private final Player.Listener listener = new Player.Listener() {
        @Override public void onEvents(Player player, Player.Events events) { refresh(); }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        setRequestedOrientation(getPreferences(MODE_PRIVATE).getInt("videoOrientation",
                ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR));
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        playerView = (PlayerView) getLayoutInflater().inflate(R.layout.video_player, root, false);
        playerView.setControllerShowTimeoutMs(4000);
        playerView.setShowNextButton(false);
        playerView.setShowPreviousButton(false);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView);
        gestures = VideoControls.attach(playerView, this);

        toolbar = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                // Fit the icons before allocating the remaining width to the title.
                int buttons = 0;
                for (int i = 0; i < getChildCount(); i++) {
                    View child = getChildAt(i);
                    if (child instanceof ImageButton && child.getVisibility() != View.GONE) buttons++;
                }
                buttons = Math.max(1, buttons);
                int available = MeasureSpec.getSize(widthSpec);
                int side = Math.min(dp(6), Math.max(0, (available - buttons * dp(48)) / 2));
                setPadding(side, 0, side, 0);
                int width = Math.min(dp(48), available / buttons);
                for (int i = 0; i < getChildCount(); i++) {
                    View child = getChildAt(i);
                    if (child instanceof ImageButton) child.getLayoutParams().width = width;
                }
                super.onMeasure(widthSpec, heightSpec);
            }
        };
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0x8C000000, 0x48000000, Color.TRANSPARENT}));
        root.addView(toolbar, new FrameLayout.LayoutParams(-1, dp(60), Gravity.TOP));
        addButton(toolbar, R.drawable.ic_video_back, "返回", view -> finish());
        title = new TextView(this);
        title.setTextColor(Color.WHITE);
        title.setShadowLayer(dp(3), 0, dp(1), 0xBD000000);
        title.setTextSize(15);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        title.setPadding(dp(4), 0, dp(4), 0);
        toolbar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        smooth = addButton(toolbar, R.drawable.ic_video_smooth, "选择画质，当前为原画", view -> requestQualityMenu());
        smooth.setVisibility(View.GONE);
        listen = addButton(toolbar, R.drawable.ic_video_listen, "后台听视频", view -> listenInBackground());
        pip = addButton(toolbar, R.drawable.ic_video_pip, "小窗播放", view -> enterSmallWindow());
        if (Build.VERSION.SDK_INT < 26 || !getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            pip.setVisibility(View.GONE);
        }
        autoRotate = addButton(toolbar, R.drawable.ic_video_unlocked, "重力自动旋转", view -> {
            boolean locking = automatic();
            selectOrientation(locking ? ActivityInfo.SCREEN_ORIENTATION_LOCKED
                    : ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);
            if (gestures != null) {
                gestures.showCenterIcon(locking ? R.drawable.ic_video_locked : R.drawable.ic_video_unlocked);
            }
        });
        rotate = addButton(toolbar, R.drawable.ic_video_rotate, "切换横竖屏", view -> {
            selectOrientation(landscape() ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                    : ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
            if (gestures != null) {
                gestures.showCenterIcon(R.drawable.ic_video_rotate);
            }
        });
        updateRotationLabel();
        enable(listen, false);
        enable(pip, false);

        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setPadding(dp(24), dp(12), dp(24), 0);
        errorText = new TextView(this);
        errorText.setTextColor(Color.WHITE);
        errorText.setTextSize(14);
        errorText.setGravity(Gravity.CENTER);
        errorText.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        errorPanel.addView(errorText, new LinearLayout.LayoutParams(-1, -2));
        retry = addButton(errorPanel, R.drawable.ic_video_retry, "重试", view -> {
            PlaybackService service = PlaybackService.current();
            if (service != null && videoId != null && videoId.equals(service.videoId())) {
                service.retryVideo(videoId);
            } else if (controller != null) {
                controller.prepare();
                controller.play();
            }
        });
        errorPanel.setVisibility(View.GONE);
        root.addView(errorPanel, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
        playerView.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility ->
                toolbar.setVisibility(inPip() ? View.GONE : errorPanel.getVisibility() == View.VISIBLE ? View.VISIBLE : visibility));
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.systemBars());
            v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return insets;
        });
        setContentView(root);
    }

    @Override protected void onStart() {
        super.onStart();
        PlaybackService service = PlaybackService.current();
        videoId = service == null ? null : service.videoId();
        if (videoId == null) { finish(); return; }
        SessionToken token = new SessionToken(this, new ComponentName(this, PlaybackService.class));
        ListenableFuture<MediaController> pending = new MediaController.Builder(this, token).buildAsync();
        connection = pending;
        pending.addListener(() -> {
            if (connection != pending || isFinishing()) return;
            try {
                controller = pending.get();
            } catch (Exception failure) {
                Toast.makeText(this, "播放器连接失败", Toast.LENGTH_SHORT).show();
                finish();
                return;
            }
            controller.addListener(listener);
            playerView.setPlayer(controller);
            refresh();
            if (isFinishing()) return;
            String expectedVideoId = videoId;
            boolean shouldResume = expectedVideoId != null && expectedVideoId.equals(resumeId);
            resumeId = null;
            playerView.post(() -> {
                if (connection != pending || isFinishing() || controller == null) return;
                PlaybackService current = PlaybackService.current();
                if (current != null && expectedVideoId != null) {
                    current.onVideoSurfaceAttached(expectedVideoId);
                }
                if (shouldResume && controller.getPlayerError() == null) {
                    if (controller.getPlaybackState() == Player.STATE_IDLE) {
                        controller.prepare();
                    }
                    controller.play();
                }
                refresh();
            });
            if (!inPip()) playerView.showController();
        }, ContextCompat.getMainExecutor(this));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        dismissQualityMenu();
        gestures.cancel();
        setIntent(intent);
        listening = false;
        PlaybackService service = PlaybackService.current();
        String currentId = service == null ? null : service.videoId();
        if (currentId != null) videoId = currentId;
        if (controller != null) {
            if (service != null && videoId != null) {
                String expectedVideoId = videoId;
                playerView.post(() -> {
                    if (isFinishing() || controller == null) return;
                    PlaybackService active = PlaybackService.current();
                    if (active != null) active.onVideoSurfaceAttached(expectedVideoId);
                    refresh();
                });
            }
            refresh();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        if (!inPip()) wasInPip = false;
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus && gestures != null) gestures.cancel();
    }

    @Override protected void onPause() {
        dismissQualityMenu();
        gestures.cancel();
        super.onPause();
    }

    @Override protected void onStop() {
        PlaybackService service = PlaybackService.current();
        if (service != null) service.onVideoSurfaceDetached(videoId);
        if (service != null && videoId != null && videoId.equals(service.videoId())) {
            switch (VideoWindow.onStop(listening, isFinishing())) {
                case KEEP_AUDIO: break;
                case CLOSE: service.closeVideo(videoId, true); break;
                case PAUSE:
                    resumeId = service.pauseVideo(videoId) ? videoId : null;
                    break;
            }
        }
        playerView.setPlayer(null);
        if (controller != null) controller.removeListener(listener);
        controller = null;
        if (connection != null) MediaController.releaseFuture(connection);
        connection = null;
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (VideoWindow.dismissedPip(wasInPip, isChangingConfigurations(), listening)) {
            PlaybackService service = PlaybackService.current();
            if (service != null) service.closeVideo(videoId, true);
        }
        super.onDestroy();
    }

    private void refresh() {
        MediaItem item = controller.getCurrentMediaItem();
        VideoSource video = item == null ? null : VideoSource.fromMediaId(item.mediaId);
        PlaybackService service = PlaybackService.current();
        boolean recovering = item != null && service != null && service.isRecoveringVideo(item.mediaId);
        PlaybackException failure = recovering ? null : controller.getPlayerError();
        boolean failed = failure != null || (item != null && service != null && service.videoTrackUnavailable(item.mediaId));
        if (item == null || !item.mediaId.equals(videoId) || inPip() || failed) {
            gestures.cancel();
        }
        if (video == null) { finish(); return; }
        videoId = item.mediaId;
        title.setText(item.mediaMetadata.title);
        boolean lan = "lan".equals(video.source);
        smooth.setVisibility(lan ? View.VISIBLE : View.GONE);
        if (lan) {
            VideoQuality quality = service == null ? VideoQuality.ORIGINAL : service.videoQuality(videoId);
            if (smooth.getTag() != quality) {
                boolean active = quality != VideoQuality.ORIGINAL;
                smooth.setTag(quality);
                smooth.setSelected(active);
                smooth.setImageResource(active ? R.drawable.ic_video_smooth_on : R.drawable.ic_video_smooth);
                label(smooth, "选择画质，当前为" + quality.label);
            }
            enable(smooth, service != null && !recovering && !loadingQuality);
        }
        boolean small = inPip();
        boolean ready = controller.getPlaybackState() == Player.STATE_READY;
        enable(listen, ready && controller.getCurrentTracks().isTypeSelected(C.TRACK_TYPE_AUDIO));
        enable(pip, ready && controller.getCurrentTracks().isTypeSelected(C.TRACK_TYPE_VIDEO));
        playerView.setKeepScreenOn(!small && controller.getPlayWhenReady() && !failed
                && controller.getPlaybackState() != Player.STATE_ENDED);
        playerView.setUseController(!small && !failed);
        errorPanel.setVisibility(!small && failed ? View.VISIBLE : View.GONE);
        if (small) toolbar.setVisibility(View.GONE);
        else if (failed) {
            errorText.setText(failure == null ? "无法解码视频画面" : VideoCompatibility.describeFailure(
                    failure.errorCode, failure.getErrorCodeName(), video.source));
            retry.setVisibility(View.VISIBLE);
            toolbar.setVisibility(View.VISIBLE);
        }
    }

    private void requestQualityMenu() {
        PlaybackService service = PlaybackService.current();
        String id = videoId;
        if (service == null || controller == null || id == null || !id.equals(service.videoId()) || loadingQuality) return;
        gestures.cancel();
        int request = ++qualityRequest;
        loadingQuality = true;
        enable(smooth, false);
        service.requestVideoQualities(id, options -> {
            if (request != qualityRequest) return;
            loadingQuality = false;
            if (controller == null || isFinishing() || inPip() || !id.equals(videoId)
                    || service != PlaybackService.current() || !id.equals(service.videoId())) return;
            refresh();
            if (options.notice != null) Toast.makeText(this, options.notice, Toast.LENGTH_LONG).show();
            if (options.qualities.size() <= 1 && service.videoQuality(id) == VideoQuality.ORIGINAL) return;
            showQualityMenu(service, id, options);
        });
    }

    private void showQualityMenu(PlaybackService service, String id, VideoQuality.Options options) {
        VideoQuality[] entries = options.qualities.toArray(new VideoQuality[0]);
        VideoQuality current = service.videoQuality(id);
        ListPopupWindow popup = new ListPopupWindow(this);
        qualityMenu = popup;
        popup.setModal(true);
        popup.setAnchorView(smooth);
        popup.setDropDownGravity(Gravity.END);
        popup.setWidth(Math.min(dp(210), getResources().getDisplayMetrics().widthPixels - dp(16)));
        popup.setInputMethodMode(ListPopupWindow.INPUT_METHOD_NOT_NEEDED);
        GradientDrawable panel = new GradientDrawable();
        panel.setColor(0xF2222529);
        panel.setCornerRadius(dp(14));
        panel.setStroke(dp(1), 0x26FFFFFF);
        popup.setBackgroundDrawable(panel);
        popup.setAdapter(new ArrayAdapter<VideoQuality>(this, android.R.layout.simple_list_item_single_choice, entries) {
            @Override public View getView(int position, View convertView, ViewGroup parent) {
                CheckedTextView row = (CheckedTextView) super.getView(position, convertView, parent);
                VideoQuality value = entries[position];
                row.setText(value.label);
                row.setTextSize(15);
                row.setTextColor(current == value ? 0xFF9BE6CB : Color.WHITE);
                row.setCheckMarkDrawable(current == value ? R.drawable.ic_video_quality_check : 0);
                row.setPaddingRelative(dp(16), 0, dp(14), 0);
                row.setMinHeight(dp(48));
                row.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
                return row;
            }
        });
        popup.setOnItemClickListener((parent, view, position, rowId) -> {
            popup.dismiss();
            if (controller == null || service != PlaybackService.current() || !id.equals(videoId)) return;
            service.selectVideoQuality(id, entries[position]);
            refresh();
        });
        popup.setOnDismissListener(() -> {
            if (qualityMenu == popup) qualityMenu = null;
            playerView.setControllerShowTimeoutMs(4000);
        });
        playerView.setControllerShowTimeoutMs(0);
        if (playerView.getUseController()) playerView.showController();
        popup.show();
        ListView list = popup.getListView();
        if (list != null) {
            list.setChoiceMode(ListView.CHOICE_MODE_SINGLE);
            list.setDivider(null);
            for (int i = 0; i < entries.length; i++) {
                if (entries[i] == current) list.setItemChecked(i, true);
            }
        }
    }

    private void dismissQualityMenu() {
        qualityRequest++;
        loadingQuality = false;
        if (qualityMenu != null) qualityMenu.dismiss();
    }

    private void listenInBackground() {
        PlaybackService service = PlaybackService.current();
        if (service == null || videoId == null || !videoId.equals(service.videoId())) return;
        listening = true;
        service.setListening(videoId, true);
        finish();
    }

    private void enterSmallWindow() {
        if (Build.VERSION.SDK_INT < 26 || controller == null || inPip()) return;
        VideoSize size = controller.getVideoSize();
        int ratio = VideoWindow.aspectThousandths(size.width, size.height, size.pixelWidthHeightRatio);
        PictureInPictureParams.Builder params = new PictureInPictureParams.Builder().setAspectRatio(new Rational(ratio, 1000));
        Rect bounds = new Rect();
        View surface = playerView.getVideoSurfaceView();
        if (surface != null && surface.getGlobalVisibleRect(bounds)) params.setSourceRectHint(bounds);
        try {
            playerView.hideController();
            if (enterPictureInPictureMode(params.build())) return;
        } catch (IllegalStateException | IllegalArgumentException | SecurityException ignored) {
            // Some Android variants report support even when the user has disabled PiP.
        }
        playerView.showController();
        Toast.makeText(this, "无法开启小窗，请检查系统的画中画权限。", Toast.LENGTH_SHORT).show();
    }

    @Override public void onPictureInPictureModeChanged(boolean small, Configuration config) {
        super.onPictureInPictureModeChanged(small, config);
        if (small) wasInPip = true;
        if (!small && !isFinishing()) {
            PlaybackService service = PlaybackService.current();
            if (service != null && videoId != null && service.isVideoListening()) {
                service.setListening(videoId, false);
            }
        }
        if (controller != null) refresh();
        if (!small && !isFinishing()) playerView.showController();
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        dismissQualityMenu();
        if (controller != null) refresh();
        if (gestures != null) gestures.cancelActiveGesture();
        updateRotationLabel();
    }

    private boolean inPip() { return Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode(); }
    private boolean landscape() { return getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE; }
    private boolean automatic() {
        return getRequestedOrientation() == ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR;
    }

    private void selectOrientation(int orientation) {
        // LOCKED retains the exact current rotation, including upside-down landscape.
        // On the next launch, restore its axis instead of locking the launch screen.
        int saved = orientation == ActivityInfo.SCREEN_ORIENTATION_LOCKED
                ? (landscape() ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT)
                : orientation;
        getPreferences(MODE_PRIVATE).edit().putInt("videoOrientation", saved).apply();
        setRequestedOrientation(orientation);
        updateRotationLabel();
    }

    private void updateRotationLabel() {
        if (autoRotate == null || rotate == null) return;
        autoRotate.setImageResource(automatic() ? R.drawable.ic_video_unlocked : R.drawable.ic_video_locked);
        label(autoRotate, automatic() ? "重力自动旋转已开启，点击锁定方向" : "方向已锁定，点击开启重力自动旋转");
        label(rotate, landscape() ? "切换并锁定竖屏" : "切换并锁定横屏");
    }

    private ImageButton addButton(LinearLayout parent, int icon, String description, View.OnClickListener action) {
        ImageButton button = new ImageButton(this);
        button.setImageResource(icon);
        button.setBackgroundResource(R.drawable.video_control_background);
        button.setFocusable(true);
        label(button, description);
        button.setOnClickListener(action);
        parent.addView(button, new LinearLayout.LayoutParams(dp(48), dp(48)));
        return button;
    }

    private void label(ImageButton button, String description) {
        button.setContentDescription(description);
        TooltipCompat.setTooltipText(button, description);
    }

    private void enable(ImageButton button, boolean enabled) {
        button.setEnabled(enabled);
        button.setAlpha(enabled ? 1f : .38f);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
