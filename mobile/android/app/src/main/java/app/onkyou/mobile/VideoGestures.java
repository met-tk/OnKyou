package app.onkyou.mobile;

import android.os.SystemClock;
import android.text.format.DateUtils;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.common.util.Util;
import androidx.media3.ui.PlayerView;

import java.util.Objects;

/** Handles only touches left over after Media3's buttons and timeline. */
@OptIn(markerClass = UnstableApi.class)
final class VideoGestures extends GestureDetector.SimpleOnGestureListener implements View.OnTouchListener {
    private enum Mode { IDLE, PRESS, HOLD, SCRUB, IGNORE }

    private final PlayerView view;
    private final ImageView feedback;
    private final TextView preview;
    private final GestureDetector detector;
    private final int slop;
    private Mode mode = Mode.IDLE;
    private Player source;
    private String mediaId;
    private float downX, downY, originalSpeed;
    private long start, duration, previewSecond = -1;

    VideoGestures(PlayerView view, ImageView feedback, TextView preview) {
        this.view = view;
        this.feedback = feedback;
        this.preview = preview;
        slop = ViewConfiguration.get(view.getContext()).getScaledTouchSlop();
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
                }
            }
            if (mode == Mode.SCRUB) {
                long target = VideoWindow.swipePosition(start, duration, dx, view.getWidth());
                if (action == MotionEvent.ACTION_UP) {
                    if (canSeek()) source.seekTo(Math.min(target, source.getDuration()));
                } else if (target / 1000 != previewSecond) {
                    previewSecond = target / 1000;
                    showPreview(DateUtils.formatElapsedTime(previewSecond) + "  /  "
                            + DateUtils.formatElapsedTime(duration / 1000));
                }
            }
        }
        if (mode == Mode.PRESS || mode == Mode.HOLD) detector.onTouchEvent(event);
        if (action == MotionEvent.ACTION_UP) finish();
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
        showPreview("2×");
    }

    private void showPreview(String text) {
        feedback.animate().cancel();
        feedback.setVisibility(View.GONE);
        preview.setText(text);
        preview.setVisibility(View.VISIBLE);
    }

    void cancel() {
        cancelDetector();
        finish();
        feedback.animate().cancel();
        feedback.setVisibility(View.GONE);
    }

    private void cancelDetector() {
        long now = SystemClock.uptimeMillis();
        MotionEvent cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0, 0, 0);
        detector.onTouchEvent(cancel);
        cancel.recycle();
    }

    private void finish() {
        Player player = source;
        float restore = originalSpeed;
        boolean shouldRestore = restore > 0 && restore != 2f && sameVideo()
                && player.isCommandAvailable(Player.COMMAND_SET_SPEED_AND_PITCH);
        originalSpeed = 0;
        previewSecond = -1;
        source = null;
        mode = Mode.IDLE;
        preview.setVisibility(View.GONE);
        if (shouldRestore) player.setPlaybackSpeed(restore);
    }

    // Android recognizes a double tap on the second DOWN. Commit only on UP
    // so a hold or horizontal scrub cannot also pause or jump ten seconds.
    @Override public boolean onDoubleTapEvent(MotionEvent event) {
        if (event.getActionMasked() != MotionEvent.ACTION_UP || mode != Mode.PRESS) return true;
        int icon;
        float offset;
        switch (VideoWindow.doubleTap(downX, view.getWidth())) {
            case BACK:
                if (!source.isCommandAvailable(Player.COMMAND_SEEK_BACK)) return false;
                source.seekBack();
                icon = androidx.media3.ui.R.drawable.exo_icon_rewind;
                offset = -view.getWidth() / 3f;
                break;
            case FORWARD:
                if (!source.isCommandAvailable(Player.COMMAND_SEEK_FORWARD)) return false;
                source.seekForward();
                icon = androidx.media3.ui.R.drawable.exo_icon_fastforward;
                offset = view.getWidth() / 3f;
                break;
            default:
                icon = Util.shouldShowPlayButton(source) ? androidx.media3.ui.R.drawable.exo_icon_play
                        : androidx.media3.ui.R.drawable.exo_icon_pause;
                if (!Util.handlePlayPauseButtonAction(source)) return false;
                offset = 0;
        }
        feedback.animate().cancel();
        feedback.setImageResource(icon);
        feedback.setTranslationX(offset);
        feedback.setAlpha(1);
        feedback.setVisibility(View.VISIBLE);
        feedback.animate().alpha(0).setStartDelay(230).setDuration(170)
                .withEndAction(() -> feedback.setVisibility(View.GONE)).start();
        return true;
    }
}
