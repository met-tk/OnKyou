package app.onkyou.mobile;

import android.app.Activity;
import android.content.Context;
import android.content.res.Resources;
import android.media.AudioManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.format.DateUtils;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.common.util.Util;
import androidx.media3.ui.PlayerView;

import java.util.Objects;

/** Handles surface gestures (tap, double-tap, 2x hold, horizontal scrub, left brightness, right volume) and HUD feedback. */
@OptIn(markerClass = UnstableApi.class)
final class VideoGestures extends GestureDetector.SimpleOnGestureListener implements View.OnTouchListener {
    private static final long SEEK_CHAIN_WINDOW_MS = 900L;
    private enum Mode { IDLE, PRESS, HOLD, SCRUB, BRIGHTNESS, VOLUME, IGNORE }

    private final PlayerView view;
    private final Activity activity;
    private final AudioManager audioManager;
    private final ImageView centerFeedback;
    private final LinearLayout seekPill;
    private final ImageView seekIcon;
    private final TextView seekLabel;
    private final LinearLayout topPill;
    private final ImageView topIcon;
    private final FrameLayout barTrack;
    private final View barFill;
    private final int barWidth;
    private final TextView topLabel;
    private final GestureDetector detector;
    private final int slop;
    private final float edgeX, edgeTop, edgeBottom;

    private Mode mode = Mode.IDLE;
    private Player source;
    private String mediaId;
    private float downX, downY, originalSpeed, verticalStart;
    private int maxVolume, lastAppliedVolume = -1;
    private long start, duration, previewSecond = -1;
    private long seekChainDeltaMs = 0L, seekChainAtMs = 0L;

    VideoGestures(
            PlayerView view,
            Activity activity,
            float density,
            ImageView centerFeedback,
            LinearLayout seekPill,
            ImageView seekIcon,
            TextView seekLabel,
            LinearLayout topPill,
            ImageView topIcon,
            FrameLayout barTrack,
            View barFill,
            int barWidth,
            TextView topLabel) {
        this.view = view;
        this.activity = activity;
        this.audioManager = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
        this.centerFeedback = centerFeedback;
        this.seekPill = seekPill;
        this.seekIcon = seekIcon;
        this.seekLabel = seekLabel;
        this.topPill = topPill;
        this.topIcon = topIcon;
        this.barTrack = barTrack;
        this.barFill = barFill;
        this.barWidth = barWidth;
        this.topLabel = topLabel;
        slop = ViewConfiguration.get(view.getContext()).getScaledTouchSlop();
        edgeX = 20f * density;
        edgeTop = 56f * density;
        edgeBottom = 28f * density;
        detector = new GestureDetector(view.getContext(), this);
        view.setOnTouchListener(this);
    }

    @Override public boolean onTouch(View v, MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            if (mode != Mode.IDLE) cancel();
            if (!view.getUseController() || view.getPlayer() == null) return false;
            source = view.getPlayer();
            mediaId = currentId(source);
            downX = event.getX();
            downY = event.getY();
            start = source.getCurrentPosition();
            mode = Mode.PRESS;
        } else if (mode == Mode.IDLE) {
            return true;
        }
        if (action == MotionEvent.ACTION_CANCEL || event.getPointerCount() > 1
                || !view.getUseController() || !sameVideo()) {
            cancel();
            return true;
        }
        if (action == MotionEvent.ACTION_MOVE || action == MotionEvent.ACTION_UP) {
            float dx = event.getX() - downX, dy = event.getY() - downY;
            if (mode == Mode.PRESS && dx * dx + dy * dy > slop * slop) {
                // A second tap may still turn into a drag. Cancel both tap timers
                // before choosing a direction, then lock it for this pointer.
                cancelDetector();
                mode = Mode.IGNORE;
                if (Math.abs(dx) > Math.abs(dy) * 1.25f && canSeek()) {
                    duration = source.getDuration();
                    mode = Mode.SCRUB;
                } else if (Math.abs(dy) > Math.abs(dx) * 1.25f) {
                    VideoWindow.VerticalZone zone = VideoWindow.verticalZone(
                            downX, downY, view.getWidth(), view.getHeight(), edgeX, edgeTop, edgeBottom);
                    if (zone == VideoWindow.VerticalZone.BRIGHTNESS) {
                        verticalStart = currentBrightness();
                        mode = Mode.BRIGHTNESS;
                    } else if (zone == VideoWindow.VerticalZone.VOLUME && audioManager != null) {
                        maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                        if (maxVolume > 0) {
                            lastAppliedVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
                            verticalStart = lastAppliedVolume / (float) maxVolume;
                            mode = Mode.VOLUME;
                        }
                    }
                }
            }
            if (mode == Mode.SCRUB) {
                long target = VideoWindow.swipePosition(start, duration, dx, view.getWidth());
                if (action == MotionEvent.ACTION_UP) {
                    if (canSeek()) source.seekTo(Math.min(target, source.getDuration()));
                } else if (target / 1000 != previewSecond) {
                    previewSecond = target / 1000;
                    long deltaMs = target - start;
                    int icon = deltaMs >= 0L
                            ? androidx.media3.ui.R.drawable.exo_icon_fastforward
                            : androidx.media3.ui.R.drawable.exo_icon_rewind;
                    String deltaText = VideoWindow.formatSeekDeltaSeconds(deltaMs);
                    String timeText = DateUtils.formatElapsedTime(previewSecond) + " / "
                            + DateUtils.formatElapsedTime(duration / 1000);
                    showTopStatus(icon, deltaMs == 0L ? timeText : (deltaText + "  ·  " + timeText));
                }
            } else if (mode == Mode.BRIGHTNESS) {
                float next = VideoWindow.swipeFraction(
                        verticalStart, dy, view.getHeight(), VideoWindow.MIN_BRIGHTNESS);
                applyBrightness(next);
                showTopBar(R.drawable.ic_video_brightness, next, VideoWindow.percent(next) + "%");
            } else if (mode == Mode.VOLUME) {
                float next = VideoWindow.swipeFraction(verticalStart, dy, view.getHeight(), 0f);
                int step = VideoWindow.volumeStep(next, maxVolume);
                if (step != lastAppliedVolume) {
                    lastAppliedVolume = step;
                    try {
                        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, step, 0);
                    } catch (SecurityException ignored) {
                        // Ignore Do-Not-Disturb restrictions on some OEM devices.
                    }
                }
                int pct = VideoWindow.percent(maxVolume > 0 ? step / (float) maxVolume : next);
                int icon = step == 0 ? R.drawable.ic_video_mute : R.drawable.ic_video_volume;
                showTopBar(icon, maxVolume > 0 ? step / (float) maxVolume : next, pct + "%");
            }
        }
        if (mode == Mode.PRESS || mode == Mode.HOLD) detector.onTouchEvent(event);
        if (action == MotionEvent.ACTION_UP) finish(true);
        return true;
    }

    private boolean canSeek() {
        return view.getWidth() > 0 && source.isCommandAvailable(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                && source.isCurrentMediaItemSeekable() && source.getDuration() > 0;
    }

    private static String currentId(Player player) {
        MediaItem item = player.getCurrentMediaItem();
        return item == null ? null : item.mediaId;
    }

    private boolean sameVideo() {
        return source != null && source == view.getPlayer() && Objects.equals(mediaId, currentId(source));
    }

    private float currentBrightness() {
        Window window = activity.getWindow();
        if (window != null) {
            float current = window.getAttributes().screenBrightness;
            if (current >= 0f && Float.isFinite(current)) {
                return Math.max(VideoWindow.MIN_BRIGHTNESS, Math.min(1f, current));
            }
        }
        try {
            int system = Settings.System.getInt(activity.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
            if (system >= 0) {
                int max = 255;
                int resId = Resources.getSystem().getIdentifier(
                        "config_screenBrightnessSettingMaximum", "integer", "android");
                if (resId != 0) {
                    int configured = Resources.getSystem().getInteger(resId);
                    if (configured > 0) max = configured;
                }
                if (system > max) max = system > 255 ? 4095 : 255;
                return Math.max(VideoWindow.MIN_BRIGHTNESS, Math.min(1f, system / (float) max));
            }
        } catch (Settings.SettingNotFoundException | SecurityException | Resources.NotFoundException ignored) {
            // Fall back to mid brightness if unreadable.
        }
        return 0.5f;
    }

    private void applyBrightness(float fraction) {
        Window window = activity.getWindow();
        if (window == null) return;
        WindowManager.LayoutParams params = window.getAttributes();
        params.screenBrightness = Math.max(VideoWindow.MIN_BRIGHTNESS, Math.min(1f, fraction));
        window.setAttributes(params);
    }

    @Override public boolean onDown(MotionEvent event) { return true; }

    @Override public boolean onSingleTapConfirmed(MotionEvent event) {
        if (view.getUseController() && view.getPlayer() != null) view.performClick();
        return true;
    }

    @Override public void onLongPress(MotionEvent event) {
        if (mode != Mode.PRESS || !sameVideo() || !view.getUseController()) return;
        mode = Mode.HOLD;
        if (!source.getPlayWhenReady() || source.getPlaybackState() == Player.STATE_ENDED
                || !source.isCommandAvailable(Player.COMMAND_SET_SPEED_AND_PITCH)) return;
        originalSpeed = source.getPlaybackParameters().speed;
        if (originalSpeed != 2f) source.setPlaybackSpeed(2f);
        showTopStatus(androidx.media3.ui.R.drawable.exo_icon_fastforward, "2×");
    }

    void showPlayPauseFeedback(boolean playing) {
        showCenterIcon(playing
                ? androidx.media3.ui.R.drawable.exo_icon_play
                : androidx.media3.ui.R.drawable.exo_icon_pause);
    }

    void showCenterIcon(int iconRes) {
        hideSeekPill();
        centerFeedback.animate().cancel();
        centerFeedback.setImageResource(iconRes);
        centerFeedback.setScaleX(0.88f);
        centerFeedback.setScaleY(0.88f);
        centerFeedback.setAlpha(0.95f);
        centerFeedback.setVisibility(View.VISIBLE);
        centerFeedback.animate()
                .scaleX(1f).scaleY(1f).alpha(1f)
                .setStartDelay(0).setDuration(110)
                .withEndAction(() -> centerFeedback.animate()
                        .alpha(0f)
                        .setStartDelay(520).setDuration(220)
                        .withEndAction(() -> centerFeedback.setVisibility(View.GONE))
                        .start())
                .start();
    }

    void showSeekFeedback(long stepMs) {
        if (stepMs == 0L) return;
        long now = SystemClock.uptimeMillis();
        seekChainDeltaMs = VideoWindow.accumulateSeekDelta(
                seekChainDeltaMs, stepMs, now - seekChainAtMs, SEEK_CHAIN_WINDOW_MS);
        seekChainAtMs = now;
        boolean forward = seekChainDeltaMs > 0L;
        hideCenterFeedback();
        seekPill.animate().cancel();
        seekIcon.setImageResource(forward
                ? androidx.media3.ui.R.drawable.exo_icon_fastforward
                : androidx.media3.ui.R.drawable.exo_icon_rewind);
        seekLabel.setText(VideoWindow.formatSeekDeltaSeconds(seekChainDeltaMs));
        float offset = view.getWidth() > 0 ? (forward ? view.getWidth() * 0.24f : -view.getWidth() * 0.24f) : 0f;
        seekPill.setTranslationX(offset);
        seekPill.setScaleX(0.92f);
        seekPill.setScaleY(0.92f);
        seekPill.setAlpha(0.95f);
        seekPill.setVisibility(View.VISIBLE);
        seekPill.animate()
                .scaleX(1f).scaleY(1f).alpha(1f)
                .setStartDelay(0).setDuration(100)
                .withEndAction(() -> seekPill.animate()
                        .alpha(0f)
                        .setStartDelay(680).setDuration(220)
                        .withEndAction(() -> {
                            seekPill.setVisibility(View.GONE);
                            seekChainDeltaMs = 0L;
                        })
                        .start())
                .start();
    }

    private void showTopStatus(int iconRes, String text) {
        hideCenterFeedback();
        hideSeekPill();
        topPill.animate().cancel();
        topIcon.setImageResource(iconRes);
        barTrack.setVisibility(View.GONE);
        topLabel.setText(text);
        topPill.setAlpha(1f);
        topPill.setVisibility(View.VISIBLE);
    }

    private void showTopBar(int iconRes, float fraction, String text) {
        hideCenterFeedback();
        hideSeekPill();
        topPill.animate().cancel();
        topIcon.setImageResource(iconRes);
        barTrack.setVisibility(View.VISIBLE);
        float clamped = Math.max(0f, Math.min(1f, fraction));
        int fillW = Math.round(barWidth * clamped);
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) barFill.getLayoutParams();
        if (params.width != fillW) {
            params.width = fillW;
            barFill.setLayoutParams(params);
        }
        topLabel.setText(text);
        topPill.setAlpha(1f);
        topPill.setVisibility(View.VISIBLE);
    }

    private void fadeTopPill() {
        if (topPill.getVisibility() != View.VISIBLE) return;
        topPill.animate().cancel();
        topPill.animate()
                .alpha(0f)
                .setStartDelay(480).setDuration(200)
                .withEndAction(() -> topPill.setVisibility(View.GONE))
                .start();
    }

    private void hideCenterFeedback() {
        centerFeedback.animate().cancel();
        centerFeedback.setVisibility(View.GONE);
    }

    private void hideSeekPill() {
        seekPill.animate().cancel();
        seekPill.setVisibility(View.GONE);
        seekChainDeltaMs = 0L;
    }

    private void hideTopPill() {
        topPill.animate().cancel();
        topPill.setVisibility(View.GONE);
    }

    void cancelActiveGesture() {
        cancelDetector();
        finish(false);
    }

    void cancel() {
        cancelActiveGesture();
        hideCenterFeedback();
        hideSeekPill();
        hideTopPill();
    }

    private void cancelDetector() {
        long now = SystemClock.uptimeMillis();
        MotionEvent cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0, 0, 0);
        detector.onTouchEvent(cancel);
        cancel.recycle();
    }

    private void finish(boolean fadeVerticalHud) {
        Mode finishedMode = mode;
        Player player = source;
        float restore = originalSpeed;
        boolean shouldRestore = restore > 0 && restore != 2f && sameVideo()
                && player.isCommandAvailable(Player.COMMAND_SET_SPEED_AND_PITCH);
        originalSpeed = 0;
        previewSecond = -1;
        lastAppliedVolume = -1;
        source = null;
        mode = Mode.IDLE;
        if (fadeVerticalHud && (finishedMode == Mode.BRIGHTNESS || finishedMode == Mode.VOLUME)) {
            fadeTopPill();
        } else {
            hideTopPill();
        }
        if (shouldRestore) player.setPlaybackSpeed(restore);
    }

    // Android recognizes a double tap on the second DOWN. Commit only on UP
    // so a hold or swipe cannot also pause or jump ten seconds.
    @Override public boolean onDoubleTapEvent(MotionEvent event) {
        if (event.getActionMasked() != MotionEvent.ACTION_UP || mode != Mode.PRESS) return true;
        switch (VideoWindow.doubleTap(downX, view.getWidth())) {
            case BACK: {
                if (!source.isCommandAvailable(Player.COMMAND_SEEK_BACK)) return false;
                long step = Math.max(1_000L, source.getSeekBackIncrement());
                source.seekBack();
                showSeekFeedback(-step);
                return true;
            }
            case FORWARD: {
                if (source.getPlaybackState() == Player.STATE_ENDED
                        || !source.isCommandAvailable(Player.COMMAND_SEEK_FORWARD)) return false;
                long step = Math.max(1_000L, source.getSeekForwardIncrement());
                source.seekForward();
                showSeekFeedback(step);
                return true;
            }
            default: {
                boolean willPlay = Util.shouldShowPlayButton(source);
                if (!Util.handlePlayPauseButtonAction(source)) return false;
                showPlayPauseFeedback(willPlay);
                return true;
            }
        }
    }
}
