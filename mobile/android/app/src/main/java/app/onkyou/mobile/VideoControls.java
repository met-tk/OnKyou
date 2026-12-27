package app.onkyou.mobile;

import android.graphics.Color;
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
import androidx.media3.common.util.UnstableApi;
import androidx.media3.ui.PlayerView;

/** Keep Media3's timeline, focus handling, settings and transport actions. */
@OptIn(markerClass = UnstableApi.class)
final class VideoControls {
    static VideoGestures attach(PlayerView view) {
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
        return attachGestures(view, density);
    }

    private static void styleButton(ImageButton button, String tooltip) {
        button.setScaleType(ImageView.ScaleType.FIT_CENTER);
        button.setBackground(circle());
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

    private static GradientDrawable circle() {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.OVAL);
        drawable.setColor(0x92101014);
        drawable.setStroke(1, 0x42FFFFFF);
        return drawable;
    }

    private static VideoGestures attachGestures(PlayerView view, float density) {
        ImageView feedback = new ImageView(view.getContext());
        feedback.setBackground(circle());
        feedback.setColorFilter(Color.WHITE);
        feedback.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        feedback.setVisibility(View.GONE);
        int size = Math.round(56 * density);
        view.getOverlayFrameLayout().addView(feedback, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));

        TextView preview = new TextView(view.getContext());
        preview.setTextColor(Color.WHITE);
        preview.setTextSize(16);
        preview.setTextDirection(View.TEXT_DIRECTION_LTR);
        preview.setSingleLine();
        preview.setGravity(Gravity.CENTER);
        preview.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        int x = Math.round(14 * density), y = Math.round(7 * density);
        preview.setPadding(x, y, x, y);
        GradientDrawable background = new GradientDrawable();
        background.setCornerRadius(18 * density);
        background.setColor(0xB8101014);
        preview.setBackground(background);
        preview.setVisibility(View.GONE);
        FrameLayout.LayoutParams badge = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        badge.topMargin = Math.round(68 * density);
        // Keep the non-interactive time preview legible above the controls in short windows.
        view.addView(preview, badge);
        return new VideoGestures(view, feedback, preview);
    }
}
