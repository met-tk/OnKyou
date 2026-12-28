package app.onkyou.mobile;

/** One video session. A manual return or an unavailable PC must not cause a retry loop. */
final class VideoSmoothMode {
    static final int SAMPLE_MS = 2_000;
    private final boolean lan;
    private boolean attempted;
    private VideoQuality quality = VideoQuality.ORIGINAL;
    private VideoCompatibility.PlaybackPlan directPlan;
    private Object decoder;
    private int lastRendered, lastDropped, slowWindows;

    VideoSmoothMode(String mediaId) {
        VideoSource source = VideoSource.fromMediaId(mediaId);
        lan = source != null && "lan".equals(source.source);
    }

    boolean available() { return lan; }
    boolean enabled() { return directPlan != null; }
    boolean canAutoSwitch() { return lan && !attempted; }
    VideoQuality quality() { return quality; }

    void suppressAutoSwitch() {
        attempted = true;
        resetSamples();
    }

    void enter(VideoCompatibility.PlaybackPlan returnTo) {
        enter(returnTo, VideoQuality.P720);
    }

    void enter(VideoCompatibility.PlaybackPlan returnTo, VideoQuality target) {
        if (!lan || returnTo == null || target == VideoQuality.ORIGINAL) return;
        suppressAutoSwitch();
        // Switching between two PC qualities must not replace the original decoder plan.
        if (!enabled()) directPlan = returnTo;
        quality = target;
    }

    VideoCompatibility.PlaybackPlan leave() {
        VideoCompatibility.PlaybackPlan plan = directPlan;
        directPlan = null;
        quality = VideoQuality.ORIGINAL;
        return plan;
    }

    void resetSamples() {
        decoder = null;
        slowWindows = 0;
    }

    // DecoderCounters are cumulative. Ignore the first sample after a seek, pause or decoder change.
    boolean sample(Object counters, int rendered, int dropped) {
        if (!canAutoSwitch() || counters == null) {
            resetSamples();
            return false;
        }
        int drawn = rendered - lastRendered;
        int lost = dropped - lastDropped;
        boolean continuous = decoder == counters && drawn >= 0 && lost >= 0;
        decoder = counters;
        lastRendered = rendered;
        lastDropped = dropped;
        // At least six frames and 12% lost in each of two consecutive two-second windows.
        boolean slow = continuous && lost >= 6 && lost * 100L >= (drawn + (long) lost) * 12;
        slowWindows = slow ? slowWindows + 1 : 0;
        return slowWindows >= 2;
    }
}
