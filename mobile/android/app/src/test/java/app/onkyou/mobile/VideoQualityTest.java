package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.EnumSet;
import static org.junit.Assert.*;

public class VideoQualityTest {
    private static final String BASE = "/v1/works/a/videos/b";

    @Test public void advertisedProfilesAreFilteredAndDefaultsRespectPcSupport() throws Exception {
        JSONObject json = new JSONObject().put("smooth", new JSONArray()
                .put("720p").put("1080p60").put("2160p").put("720p").put("../../").put("8k"));
        VideoQuality.Options options = VideoQuality.Options.parse(json);
        assertEquals(EnumSet.of(VideoQuality.ORIGINAL, VideoQuality.P720, VideoQuality.P1080_60,
                VideoQuality.P2160), options.qualities);
        assertNull(options.notice);
        assertEquals(VideoQuality.P1080_60, options.preferred("1080p60"));
        assertEquals(VideoQuality.P720, options.preferred("1440p"));
        assertEquals(VideoQuality.P720, options.preferred(""));
        assertEquals(VideoQuality.P720, options.preferred(null));
    }

    @Test public void onlyRealLegacyHlsIsAcceptedAndOldPcKeepsOriginal() {
        VideoQuality.Options old = VideoQuality.Options.legacy(404, false);
        assertEquals(VideoQuality.ORIGINAL, old.preferred("720p"));
        assertTrue(old.notice.contains("更新电脑端"));
        assertEquals(VideoQuality.ORIGINAL, VideoQuality.Options.legacy(200, false).preferred("1080p"));
        VideoQuality.Options originalServer = VideoQuality.Options.legacy(200, true);
        assertEquals(EnumSet.of(VideoQuality.ORIGINAL, VideoQuality.P720), originalServer.qualities);
        assertEquals(VideoQuality.P720, originalServer.preferred("2160p"));
        assertTrue(originalServer.notice.contains("720p"));
        assertEquals("/smooth/", VideoQuality.P720.subdirectory());
    }

    @Test public void failuresDistinguishMissingToolsFromMediaNetworkAndPermissionIssues() throws Exception {
        VideoQuality.Options missing = VideoQuality.Options.parse(new JSONObject()
                .put("smooth", new JSONArray()).put("reason", "tools-unavailable"));
        assertEquals(VideoQuality.ORIGINAL, missing.preferred("720p"));
        assertTrue(missing.notice.contains("组件"));
        assertTrue(VideoQuality.failure(401).contains("配对"));
        assertTrue(VideoQuality.failure(422).contains("这段视频"));
        assertTrue(VideoQuality.failure(504).contains("超时"));
        assertTrue(VideoQuality.failure(0).contains("连接"));
    }

    @Test public void everyPresetHasAConstrainedAuthenticatedMediaPath() {
        for (VideoQuality quality : VideoQuality.values()) {
            if (quality == VideoQuality.ORIGINAL) continue;
            for (String resource : new String[]{"index.m3u8", "0.ts", "14399.ts"}) {
                String path = BASE + quality.subdirectory() + resource;
                assertTrue(path, LanClient.validMediaStreamPath(path));
                assertFalse(LanClient.validMediaStreamPath(path.replace("videos", "tracks")));
                assertFalse(LanClient.validPath(path));
            }
        }
        for (String value : new String[]{"4k", "1440P", "720p/720p", "..", "1080p%2F60", "2160p60"}) {
            assertFalse(LanClient.validMediaStreamPath(BASE + "/smooth/" + value + "/0.ts"));
        }
    }

    @Test public void changingProfilesPreservesTheOriginalDecoderAndDoesNotLoop() {
        VideoSmoothMode session = new VideoSmoothMode("video/lan/a/b");
        VideoCompatibility.PlaybackPlan original = new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.SYSTEM_SOFTWARE, VideoCompatibility.AudioDecoderStage.FFMPEG,
                VideoCompatibility.DemuxStage.STANDARD);
        session.enter(original, VideoQuality.P1080);
        session.enter(VideoCompatibility.PlaybackPlan.INITIAL, VideoQuality.P1440);
        assertEquals(VideoQuality.P1440, session.quality());
        assertSame(original, session.leave());
        assertEquals(VideoQuality.ORIGINAL, session.quality());
        assertFalse(session.canAutoSwitch());
        session = new VideoSmoothMode("video/lan/a/b");
        session.suppressAutoSwitch();
        assertFalse(session.canAutoSwitch());
        assertFalse(session.enabled());
        session.enter(original, VideoQuality.P480);
        assertEquals(VideoQuality.P480, session.quality());
    }
}
