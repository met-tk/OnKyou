package app.onkyou.mobile;

/** PiP can become temporarily invisible while the device is locked. */
final class VideoWindow {
    enum Exit { KEEP_AUDIO, CLOSE, PAUSE }
    enum Tap { BACK, PLAY_PAUSE, FORWARD }
    enum VerticalZone { NONE, BRIGHTNESS, VOLUME }
    static final long SEEK_MS = 10_000L;
    static final float MIN_BRIGHTNESS = 0.01f;
    static final float VERTICAL_SWIPE_SCALE = 0.65f;

    static Tap doubleTap(float x, int width) {
        if (x < width / 3f) return Tap.BACK;
        if (x >= width * 2f / 3f) return Tap.FORWARD;
        return Tap.PLAY_PAUSE;
    }

    static VerticalZone verticalZone(
            float x,
            float y,
            int width,
            int height,
            float edgeX,
            float edgeTop,
            float edgeBottom) {
        if (width <= 0 || height <= 0 || !Float.isFinite(x) || !Float.isFinite(y)) return VerticalZone.NONE;
        if (x < edgeX || x > width - edgeX || y < edgeTop || y > height - edgeBottom) return VerticalZone.NONE;
        return x < width / 2f ? VerticalZone.BRIGHTNESS : VerticalZone.VOLUME;
    }

    // Relative to the position at touch-down, never to a moving playback clock.
    static long swipePosition(long start, long duration, float distance, int width) {
        if (width <= 0 || duration <= 0) return start;
        double fraction = Math.max(-1d, Math.min(1d, (double) distance / width));
        long delta = Math.round(fraction * Math.min(90_000L, duration));
        return Math.max(0, Math.min(duration, start + delta));
    }

    // Upward swipe (negative deltaY) increases brightness/volume; downward decreases it.
    static float swipeFraction(float start, float deltaY, int height, float min) {
        float safeMin = Float.isFinite(min) ? Math.max(0f, Math.min(1f, min)) : 0f;
        float clampedStart = Math.max(safeMin, Math.min(1f, Float.isFinite(start) ? start : 0.5f));
        if (height <= 0 || !Float.isFinite(deltaY)) return clampedStart;
        float span = Math.max(1f, height * VERTICAL_SWIPE_SCALE);
        float next = clampedStart - (deltaY / span);
        return Math.max(safeMin, Math.min(1f, next));
    }

    static int volumeStep(float fraction, int maxVolume) {
        if (maxVolume <= 0 || !Float.isFinite(fraction)) return 0;
        float clamped = Math.max(0f, Math.min(1f, fraction));
        return Math.max(0, Math.min(maxVolume, Math.round(clamped * maxVolume)));
    }

    static int percent(float fraction) {
        if (!Float.isFinite(fraction)) return 0;
        return Math.max(0, Math.min(100, Math.round(Math.max(0f, Math.min(1f, fraction)) * 100f)));
    }

    static String formatSeekDeltaSeconds(long deltaMs) {
        long seconds = Math.round(deltaMs / 1000.0);
        if (seconds == 0L) return "0s";
        return (seconds > 0L ? "+" : "") + seconds + "s";
    }

    static long accumulateSeekDelta(long previousDeltaMs, long stepMs, long elapsedMs, long windowMs) {
        if (stepMs == 0L) return 0L;
        if (elapsedMs >= 0L && elapsedMs <= windowMs
                && previousDeltaMs != 0L && ((previousDeltaMs > 0L) == (stepMs > 0L))) {
            return previousDeltaMs + stepMs;
        }
        return stepMs;
    }

    static Exit onStop(boolean listening, boolean finishing) {
        if (listening) return Exit.KEEP_AUDIO;
        return finishing ? Exit.CLOSE : Exit.PAUSE;
    }

    static boolean dismissedPip(boolean wasInPip, boolean changingConfiguration, boolean listening) {
        return wasInPip && !changingConfiguration && !listening;
    }

    // Android accepts ratios from 1:2.39 through 2.39:1, including non-square pixels.
    static int aspectThousandths(int width, int height, float pixelRatio) {
        if (width <= 0 || height <= 0 || !(pixelRatio > 0) || !Float.isFinite(pixelRatio)) return 1778;
        return Math.max(419, Math.min(2390, Math.round(1000f * width * pixelRatio / height)));
    }
}
