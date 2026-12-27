package app.onkyou.mobile;

/** PiP can become temporarily invisible while the device is locked. */
final class VideoWindow {
    enum Exit { KEEP_AUDIO, CLOSE, PAUSE }
    enum Tap { BACK, PLAY_PAUSE, FORWARD }
    static final long SEEK_MS = 10_000L;

    static Tap doubleTap(float x, int width) {
        if (x < width / 3f) return Tap.BACK;
        if (x >= width * 2f / 3f) return Tap.FORWARD;
        return Tap.PLAY_PAUSE;
    }

    // Relative to the position at touch-down, never to a moving playback clock.
    static long swipePosition(long start, long duration, float distance, int width) {
        if (width <= 0 || duration <= 0) return start;
        double fraction = Math.max(-1d, Math.min(1d, (double) distance / width));
        long delta = Math.round(fraction * Math.min(90_000L, duration));
        return Math.max(0, Math.min(duration, start + delta));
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
