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
