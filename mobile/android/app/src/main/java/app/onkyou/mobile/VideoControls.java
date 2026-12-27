package app.onkyou.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.appcompat.widget.TooltipCompat;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.common.util.Util;
import androidx.media3.ui.PlayerView;

/** Keep Media3's timeline, focus handling, settings and transport actions, plus unified top-layer HUD feedback. */
@OptIn(markerClass = UnstableApi.class)
final class VideoControls {
    static VideoGestures attach(PlayerView view, Activity activity) {
        float density = view.getResources().getDisplayMetrics().density;
        View shade = view.findViewById(androidx.media3.ui.R.id.exo_controls_background);
        shade.setBackgroundColor(0x16000000);
        View bottom = view.findViewById(androidx.media3.ui.R.id.exo_bottom_bar);
        bottom.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0x46000000, 0x97000000}));

        LinearLayout row = view.findViewById(androidx.media3.ui.R.id.exo_center_controls);
        FrameLayout.LayoutParams dock = (FrameLayout.LayoutParams) row.getLayoutParams();
        dock.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        row.setLayoutParams(dock);
        ImageButton back = view.findViewById(androidx.media3.ui.R.id.exo_rew);
        ImageButton play = view.findViewById(androidx.media3.ui.R.id.exo_play_pause);
        ImageButton forward = view.findViewById(androidx.media3.ui.R.id.exo_ffwd);
        View progress = view.findViewById(androidx.media3.ui.R.id.exo_progress);
        styleButton(back, "后退 10 秒");
        styleButton(play, "播放或暂停");
        styleButton(forward, "快进 10 秒");
        view.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            // Reserve the toolbar and the space below the timeline. In short
            // split-screen windows shrink the buttons before the scrub area.
            FrameLayout.LayoutParams bar = (FrameLayout.LayoutParams) progress.getLayoutParams();
            int available = b - t - Math.round(60 * density) - bar.bottomMargin;
            int primary = Math.max(Math.round(48 * density),
                    Math.min(Math.round(68 * density), available - Math.round(48 * density)));
            int secondary = Math.min(Math.round(52 * density), primary);
            int barHeight = Math.max(Math.round(24 * density), Math.min(Math.round(48 * density), available - primary));
            if (bar.height != barHeight) {
                bar.height = barHeight;
                progress.setLayoutParams(bar);
            }
            // Padding keeps the empty area touch-through and out of Media3's minimum size check.
            row.setPadding(0, 0, 0, bar.bottomMargin + barHeight + Math.round(4 * density));
            int gap = Math.max(0, Math.min(Math.round(52 * density), (r - l - primary - secondary * 2) / 4));
            sizeButton(back, secondary, 0);
            sizeButton(play, primary, gap);
            sizeButton(forward, secondary, 0);
        });

        VideoGestures gestures = attachGestures(view, activity, density);
        back.setOnClickListener(v -> {
            Player player = view.getPlayer();
            if (player == null) return;
            view.showController();
            if (player.isCommandAvailable(Player.COMMAND_SEEK_BACK)) {
                long step = Math.max(1_000L, player.getSeekBackIncrement());
                player.seekBack();
                gestures.showSeekFeedback(-step);
            }
        });
        forward.setOnClickListener(v -> {
            Player player = view.getPlayer();
            if (player == null) return;
            view.showController();
            if (player.getPlaybackState() != Player.STATE_ENDED
                    && player.isCommandAvailable(Player.COMMAND_SEEK_FORWARD)) {
                long step = Math.max(1_000L, player.getSeekForwardIncrement());
                player.seekForward();
                gestures.showSeekFeedback(step);
            }
        });
        play.setOnClickListener(v -> {
            Player player = view.getPlayer();
            if (player == null) return;
            view.showController();
            boolean willPlay = Util.shouldShowPlayButton(player);
            if (Util.handlePlayPauseButtonAction(player)) {
                gestures.showPlayPauseFeedback(willPlay);
            }
        });
        return gestures;
    }

    private static void styleButton(ImageButton button, String tooltip) {
        button.setScaleType(ImageView.ScaleType.FIT_CENTER);
        button.setBackground(circle(0x92101014, 0x42FFFFFF));
        button.setForeground(button.getContext().getDrawable(R.drawable.video_control_background));
        button.setFocusable(true);
        TooltipCompat.setTooltipText(button, tooltip);
    }

    private static void sizeButton(ImageButton button, int size, int gap) {
        LinearLayout.LayoutParams params = (LinearLayout.LayoutParams) button.getLayoutParams();
        int padding = Math.round(size * .18f);
        button.setPadding(padding, padding, padding, padding);
        if (params.width == size && params.height == size && params.leftMargin == gap) return;
        params.width = params.height = size;
        params.setMargins(gap, 0, gap, 0);
        button.setLayoutParams(params);
    }

    private static GradientDrawable circle(int fill, int stroke) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.OVAL);
        drawable.setColor(fill);
        drawable.setStroke(1, stroke);
        return drawable;
    }

    private static GradientDrawable pill(float radius, int fill, int stroke) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setCornerRadius(radius);
        drawable.setColor(fill);
        drawable.setStroke(1, stroke);
        return drawable;
    }

    private static VideoGestures attachGestures(PlayerView view, Activity activity, float density) {
        // 1. Top-layer centered icon feedback (play/pause, lock/unlock, rotate) above exo_controller.
        ImageView centerFeedback = new ImageView(view.getContext());
        centerFeedback.setBackground(circle(0xB8101014, 0x48FFFFFF));
        centerFeedback.setColorFilter(Color.WHITE);
        centerFeedback.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int centerPad = Math.round(16 * density);
        centerFeedback.setPadding(centerPad, centerPad, centerPad, centerPad);
        centerFeedback.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        centerFeedback.setVisibility(View.GONE);
        int centerSize = Math.round(64 * density);
        view.addView(centerFeedback, new FrameLayout.LayoutParams(centerSize, centerSize, Gravity.CENTER));

        // 2. Top-layer side seek feedback pill (<< -10s / >> +10s) above exo_controller.
        LinearLayout seekPill = new LinearLayout(view.getContext());
        seekPill.setOrientation(LinearLayout.HORIZONTAL);
        seekPill.setGravity(Gravity.CENTER_VERTICAL);
        int seekX = Math.round(14 * density), seekY = Math.round(9 * density);
        seekPill.setPadding(seekX, seekY, seekX, seekY);
        seekPill.setBackground(pill(22 * density, 0xC4101014, 0x44FFFFFF));
        seekPill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        seekPill.setVisibility(View.GONE);

        ImageView seekIcon = new ImageView(view.getContext());
        seekIcon.setColorFilter(Color.WHITE);
        seekIcon.setScaleType(ImageView.ScaleType.FIT_CENTER);
        seekIcon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams seekIconParams = new LinearLayout.LayoutParams(
                Math.round(20 * density), Math.round(20 * density));
        seekIconParams.setMarginEnd(Math.round(6 * density));
        seekPill.addView(seekIcon, seekIconParams);

        TextView seekLabel = new TextView(view.getContext());
        seekLabel.setTextColor(Color.WHITE);
        seekLabel.setTextSize(15);
        seekLabel.setTypeface(Typeface.DEFAULT_BOLD);
        seekLabel.setTextDirection(View.TEXT_DIRECTION_LTR);
        seekLabel.setSingleLine();
        seekLabel.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        seekPill.addView(seekLabel, new LinearLayout.LayoutParams(-2, -2));
        view.addView(seekPill, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));

        // 3. Top-layer status pill (2x speed, horizontal scrub, brightness bar, volume bar).
        LinearLayout topPill = new LinearLayout(view.getContext());
        topPill.setOrientation(LinearLayout.HORIZONTAL);
        topPill.setGravity(Gravity.CENTER_VERTICAL);
        int topX = Math.round(14 * density), topY = Math.round(8 * density);
        topPill.setPadding(topX, topY, topX, topY);
        topPill.setBackground(pill(20 * density, 0xC4101014, 0x44FFFFFF));
        topPill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        topPill.setVisibility(View.GONE);

        ImageView topIcon = new ImageView(view.getContext());
        topIcon.setColorFilter(Color.WHITE);
        topIcon.setScaleType(ImageView.ScaleType.FIT_CENTER);
        topIcon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams topIconParams = new LinearLayout.LayoutParams(
                Math.round(18 * density), Math.round(18 * density));
        topIconParams.setMarginEnd(Math.round(7 * density));
        topPill.addView(topIcon, topIconParams);

        int barWidth = Math.round(92 * density);
        int barHeight = Math.round(4 * density);
        FrameLayout barTrack = new FrameLayout(view.getContext());
        barTrack.setBackground(pill(barHeight / 2f, 0x40FFFFFF, Color.TRANSPARENT));
        barTrack.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        barTrack.setVisibility(View.GONE);
        View barFill = new View(view.getContext());
        barFill.setBackground(pill(barHeight / 2f, Color.WHITE, Color.TRANSPARENT));
        barFill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        barTrack.addView(barFill, new FrameLayout.LayoutParams(0, barHeight, Gravity.START | Gravity.CENTER_VERTICAL));
        LinearLayout.LayoutParams barParams = new LinearLayout.LayoutParams(barWidth, barHeight);
        barParams.setMarginEnd(Math.round(8 * density));
        topPill.addView(barTrack, barParams);

        TextView topLabel = new TextView(view.getContext());
        topLabel.setTextColor(Color.WHITE);
        topLabel.setTextSize(15);
        topLabel.setTextDirection(View.TEXT_DIRECTION_LTR);
        topLabel.setSingleLine();
        topLabel.setGravity(Gravity.CENTER);
        topLabel.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        topPill.addView(topLabel, new LinearLayout.LayoutParams(-2, -2));

        FrameLayout.LayoutParams badge = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        badge.topMargin = Math.round(68 * density);
        view.addView(topPill, badge);

        return new VideoGestures(
                view, activity, density,
                centerFeedback, seekPill, seekIcon, seekLabel,
                topPill, topIcon, barTrack, barFill, barWidth, topLabel);
    }
}
