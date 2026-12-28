package app.onkyou.mobile;

import org.junit.Test;

import static org.junit.Assert.*;

public class VideoSmoothModeTest {
    private final VideoSmoothMode mode = new VideoSmoothMode("video/lan/work/entry");
    private final Object decoder = new Object();

    @Test public void onlySustainedDropsTrigger() {
        assertFalse(mode.sample(decoder, 20, 50)); // Ignore startup.
        assertFalse(mode.sample(decoder, 60, 60));
        assertFalse(mode.sample(decoder, 120, 61)); // Recovery interrupts the streak.
        assertFalse(mode.sample(decoder, 164, 67));
        assertTrue(mode.sample(decoder, 208, 73));
    }

    @Test public void isolatedLossAndSmallPercentagesDoNotTrigger() {
        for (int i = 0; i < 20; i++) assertFalse(mode.sample(decoder, i * 110, i * 10));
        mode.resetSamples();
        for (int i = 0; i < 20; i++) assertFalse(mode.sample(decoder, i * 20, i * 5));
    }

    @Test public void seekPauseSpeedAndDecoderChangesResetHistory() {
        assertFalse(mode.sample(decoder, 0, 0));
        assertFalse(mode.sample(decoder, 24, 24));
        mode.resetSamples();
        assertFalse(mode.sample(decoder, 44, 48));
        assertFalse(mode.sample(decoder, 68, 72));
        Object replacement = new Object();
        assertFalse(mode.sample(replacement, 88, 102));
        assertFalse(mode.sample(replacement, 5, 6));
        assertFalse(mode.sample(replacement, 20, 30));
        assertTrue(mode.sample(replacement, 35, 54));
    }

    @Test public void unavailablePcOrManualReturnDoesNotLoop() {
        VideoCompatibility.PlaybackPlan plan = new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.SYSTEM_SOFTWARE,
                VideoCompatibility.AudioDecoderStage.FFMPEG, VideoCompatibility.DemuxStage.MP4_TOLERANT);
        assertTrue(mode.canAutoSwitch());
        mode.enter(plan);
        assertTrue(mode.enabled());
        assertSame(plan, mode.leave());
        assertFalse(mode.enabled());
        assertFalse(mode.canAutoSwitch());
        for (int i = 0; i < 10; i++) assertFalse(mode.sample(decoder, i * 20, i * 20));
        mode.enter(plan); // The user may still retry explicitly.
        assertTrue(mode.enabled());
    }

    @Test public void audioAndLocalVideosNeverUsePc() {
        for (String id : new String[]{null, "video/local/work/entry", "work:entry", "video/lan/invalid"}) {
            VideoSmoothMode local = new VideoSmoothMode(id);
            local.enter(VideoCompatibility.PlaybackPlan.INITIAL);
            assertFalse(local.available());
            assertFalse(local.enabled());
            assertFalse(local.canAutoSwitch());
        }
    }

    @Test public void onlyVideoManifestsAndNumberedSegmentsAreAllowed() {
        String base = "/v1/works/abc/videos/def/smooth/";
        for (String path : new String[]{"index.m3u8", "0.ts", "1.ts", "14399.ts"}) {
            assertTrue(LanClient.validMediaStreamPath(base + path));
            assertFalse(LanClient.validPath(base + path));
            assertFalse(LanClient.validMediaStreamPath(base.replace("/videos/", "/tracks/") + path));
        }
        for (String path : new String[]{"../0.ts", "%2e%2e/0.ts", "01.ts", "999999.ts", "0.ts?a", "-1.ts",
                "key", "file:///0.ts", "index.m3u8#test", "indexXm3u8", "/0.ts"}) {
            assertFalse(LanClient.validMediaStreamPath(base + path));
        }
    }
}
