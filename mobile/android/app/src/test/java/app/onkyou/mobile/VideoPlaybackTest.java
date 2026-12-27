package app.onkyou.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class VideoPlaybackTest {
    @Test public void horizontalScrubIsRelativeAndUsesTheCurrentViewport() {
        assertEquals(345_000, VideoWindow.swipePosition(300_000, 600_000, 180, 360));
        assertEquals(255_000, VideoWindow.swipePosition(300_000, 600_000, -400, 800));
        assertEquals(300_000, VideoWindow.swipePosition(300_000, 600_000, 0, 800));
        assertEquals(390_000, VideoWindow.swipePosition(300_000, 600_000, 990, 800));
        assertEquals(210_000, VideoWindow.swipePosition(300_000, 600_000, -990, 800));
    }

    @Test public void shortClipsAndTimelineEdgesLimitScrubDistance() {
        assertEquals(25_000, VideoWindow.swipePosition(10_000, 30_000, 180, 360));
        assertEquals(0, VideoWindow.swipePosition(2_000, 60_000, -200, 360));
        assertEquals(60_000, VideoWindow.swipePosition(58_000, 60_000, 200, 360));
        assertEquals(10_000, VideoWindow.swipePosition(10_000, -1, 220, 360));
        assertEquals(10_000, VideoWindow.swipePosition(10_000, 60_000, 220, 0));
    }

    @Test public void doubleTapsUseCurrentWidthInPortraitAndLandscape() {
        for (int width : new int[] {320, 1080, 2341}) {
            assertEquals(VideoWindow.Tap.BACK, VideoWindow.doubleTap(0, width));
            assertEquals(VideoWindow.Tap.BACK, VideoWindow.doubleTap(width / 3f - 1, width));
            assertEquals(VideoWindow.Tap.PLAY_PAUSE, VideoWindow.doubleTap(width / 3f, width));
            assertEquals(VideoWindow.Tap.PLAY_PAUSE, VideoWindow.doubleTap(width / 2f, width));
            assertEquals(VideoWindow.Tap.PLAY_PAUSE, VideoWindow.doubleTap(width * 2f / 3f - 1, width));
            assertEquals(VideoWindow.Tap.FORWARD, VideoWindow.doubleTap(width * 2f / 3f, width));
            assertEquals(VideoWindow.Tap.FORWARD, VideoWindow.doubleTap(width - 1, width));
        }
        assertEquals(10_000L, VideoWindow.SEEK_MS);
    }

    @Test public void sourcesRoundTripWithoutCollidingWithAudioOrEachOther() {
        VideoSource local = VideoSource.fromRequest("local://video/abc/def", "local", "abc", "def");
        VideoSource lan = VideoSource.fromRequest("/v1/works/abc/videos/def", "lan", "abc", "def");
        assertNotEquals(local.mediaId(), lan.mediaId());
        for (VideoSource source : new VideoSource[]{local, lan}) {
            VideoSource parsed = VideoSource.fromMediaId(source.mediaId());
            assertEquals(source.source, parsed.source);
            assertEquals("abc", parsed.workId);
            assertEquals("def", parsed.entryId);
        }
        assertNull(VideoSource.fromMediaId("abc:def"));
        assertNull(VideoSource.fromMediaId("video:abc"));
        assertNull(VideoSource.fromMediaId(null));
    }

    @Test public void acceptsIndexedPathsOnly() {
        String path = "/v1/works/a_0/videos/b-1";
        assertEquals("video/lan/a_0/b-1", VideoSource.fromRequest(path, "", "", "").mediaId());
        assertThrows(IllegalArgumentException.class, () -> VideoSource.fromRequest(path, "local", "", ""));
        assertThrows(IllegalArgumentException.class, () -> VideoSource.fromRequest(path, "lan", "other", ""));
        assertThrows(IllegalArgumentException.class, () -> VideoSource.fromRequest(path, "lan", "", "other"));
        for (String invalid : new String[]{"file:///x", "content://files/1", "https://other" + path,
                "/v1/works/a/tracks/b", path + "?token=1", path + "/../x", "local://video/x/a/b", "", null}) {
            assertThrows(IllegalArgumentException.class, () -> VideoSource.fromRequest(invalid, null, null, null));
        }
    }

    @Test public void listeningSurvivesFinishingButBackAndPipDismissalClose() {
        assertEquals(VideoWindow.Exit.KEEP_AUDIO, VideoWindow.onStop(true, true));
        assertEquals(VideoWindow.Exit.CLOSE, VideoWindow.onStop(false, true));
        assertEquals(VideoWindow.Exit.PAUSE, VideoWindow.onStop(false, false));
        assertTrue(VideoWindow.dismissedPip(true, false, false));
        assertFalse(VideoWindow.dismissedPip(true, true, false));
        assertFalse(VideoWindow.dismissedPip(true, false, true));
        assertFalse(VideoWindow.dismissedPip(false, false, false));
    }

    @Test public void pipFitsPortraitWideAndAnamorphicVideo() {
        assertEquals(1778, VideoWindow.aspectThousandths(1920, 1080, 1f));
        assertEquals(563, VideoWindow.aspectThousandths(1080, 1920, 1f));
        assertEquals(1333, VideoWindow.aspectThousandths(720, 576, 16f / 15));
        assertEquals(419, VideoWindow.aspectThousandths(100, 1000, 1f));
        assertEquals(2390, VideoWindow.aspectThousandths(1000, 100, 1f));
        assertEquals(1778, VideoWindow.aspectThousandths(0, 0, Float.NaN));
    }
}
