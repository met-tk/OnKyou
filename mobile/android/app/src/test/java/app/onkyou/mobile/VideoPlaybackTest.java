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

    @Test public void infersVideoMimeFromExtensionBeforeExtensionlessLanPath() {
        String lanPath = "/v1/works/a0/videos/b1";
        assertEquals("video/mp4", VideoCompatibility.mimeTypeFor(lanPath, ".mp4"));
        assertEquals("video/mp4", VideoCompatibility.mimeTypeFor(lanPath, "M4V"));
        assertEquals("video/x-matroska", VideoCompatibility.mimeTypeFor(lanPath, ".mkv"));
        assertEquals("video/webm", VideoCompatibility.mimeTypeFor(lanPath, ".webm"));
        assertEquals("video/quicktime", VideoCompatibility.mimeTypeFor(lanPath, ".mov"));
        assertEquals("video/x-msvideo", VideoCompatibility.mimeTypeFor(lanPath, ".avi"));
        assertEquals("video/mp4", VideoCompatibility.mimeTypeFor("https://192.168.1.2/clip.mp4?t=1", ""));
        assertNull(VideoCompatibility.mimeTypeFor(lanPath, ""));
        assertNull(VideoCompatibility.mimeTypeFor(lanPath, ".unknown"));
    }

    @Test public void fallbackLadderPrioritizesHardwareAndDecouplesAudioVideoAndContainer() {
        VideoCompatibility.PlaybackPlan initial = VideoCompatibility.PlaybackPlan.INITIAL;
        assertEquals(VideoCompatibility.VideoDecoderStage.HARDWARE, initial.video);
        assertEquals(VideoCompatibility.AudioDecoderStage.AUTO, initial.audio);
        assertEquals(VideoCompatibility.DemuxStage.STANDARD, initial.demux);

        // Video decoder failure escalates HARDWARE -> SYSTEM_SOFTWARE -> FFMPEG -> FFMPEG_FULL -> null.
        VideoCompatibility.PlaybackPlan v1 = VideoCompatibility.nextPlan(
                initial, 4001, null, "MediaCodecVideoRenderer", "video/avc", true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.SYSTEM_SOFTWARE,
                VideoCompatibility.AudioDecoderStage.AUTO,
                VideoCompatibility.DemuxStage.STANDARD), v1);
        VideoCompatibility.PlaybackPlan v2 = VideoCompatibility.nextPlan(
                v1, 4003, null, "MediaCodecVideoRenderer", "video/avc", true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.FFMPEG,
                VideoCompatibility.AudioDecoderStage.AUTO,
                VideoCompatibility.DemuxStage.STANDARD), v2);
        VideoCompatibility.PlaybackPlan v3 = VideoCompatibility.nextPlan(
                v2, 4005, null, "FfmpegVideoRenderer", "video/avc", true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.FFMPEG,
                VideoCompatibility.AudioDecoderStage.FFMPEG,
                VideoCompatibility.DemuxStage.FFMPEG_FULL), v3);
        assertNull(VideoCompatibility.nextPlan(v3, 4005, null, "FfmpegVideoRenderer", "video/avc", true));

        // Audio-only failure or silent audio track MUST keep video on HARDWARE.
        VideoCompatibility.PlaybackPlan a1 = VideoCompatibility.nextPlan(
                initial, 4001, null, "MediaCodecAudioRenderer", "audio/ac3", true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.HARDWARE,
                VideoCompatibility.AudioDecoderStage.FFMPEG,
                VideoCompatibility.DemuxStage.STANDARD), a1);
        VideoCompatibility.PlaybackPlan a2 = VideoCompatibility.nextPlan(
                a1, 4003, null, "FfmpegAudioRenderer", "audio/ac3", true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.HARDWARE,
                VideoCompatibility.AudioDecoderStage.FFMPEG,
                VideoCompatibility.DemuxStage.FFMPEG_FULL), a2);
        assertNull(VideoCompatibility.nextPlan(a2, 4003, null, "FfmpegAudioRenderer", "audio/ac3", true));

        VideoCompatibility.PlaybackPlan silentAudio = VideoCompatibility.nextPlanForUnrenderedTracks(
                initial, false, true, true);
        assertEquals(VideoCompatibility.VideoDecoderStage.HARDWARE, silentAudio.video);
        assertEquals(VideoCompatibility.AudioDecoderStage.FFMPEG, silentAudio.audio);

        // Container error keeps video on HARDWARE through MP4_TOLERANT and FFMPEG_FULL first.
        VideoCompatibility.PlaybackPlan c1 = VideoCompatibility.nextPlan(initial, 3001, null, null, null, true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.HARDWARE,
                VideoCompatibility.AudioDecoderStage.AUTO,
                VideoCompatibility.DemuxStage.MP4_TOLERANT), c1);
        VideoCompatibility.PlaybackPlan c2 = VideoCompatibility.nextPlan(c1, 3003, null, null, null, true);
        assertEquals(new VideoCompatibility.PlaybackPlan(
                VideoCompatibility.VideoDecoderStage.HARDWARE,
                VideoCompatibility.AudioDecoderStage.AUTO,
                VideoCompatibility.DemuxStage.FFMPEG_FULL), c2);
        assertNull(VideoCompatibility.nextPlan(c2, 3003, null, null, null, true));
        assertNull(VideoCompatibility.nextPlan(c1, 3003, null, null, null, false));

        // Surface runtime crash still falls back; network IO error never falls back.
        Throwable surfaceCrash = new IllegalArgumentException("native_setSurface failed");
        assertEquals(VideoCompatibility.VideoDecoderStage.SYSTEM_SOFTWARE,
                VideoCompatibility.nextPlan(initial, 1004, surfaceCrash, null, null, true).video);
        assertNull(VideoCompatibility.nextPlan(initial, 2001, null, null, null, true));
        assertNull(VideoCompatibility.nextPlan(initial, 1004, new IllegalStateException("other"), null, null, true));

        // Without FFmpeg, video still degrades HARDWARE -> SYSTEM_SOFTWARE -> null.
        VideoCompatibility.PlaybackPlan noFf = VideoCompatibility.nextPlan(
                initial, 4001, null, "MediaCodecVideoRenderer", "video/avc", false);
        assertEquals(VideoCompatibility.VideoDecoderStage.SYSTEM_SOFTWARE, noFf.video);
        assertNull(VideoCompatibility.nextPlan(noFf, 4001, null, "MediaCodecVideoRenderer", "video/avc", false));

        // FFmpeg thread count stays balanced for big.LITTLE mobile CPUs.
        assertEquals(2, VideoCompatibility.optimalFfmpegThreads(1));
        assertEquals(4, VideoCompatibility.optimalFfmpegThreads(4));
        assertEquals(6, VideoCompatibility.optimalFfmpegThreads(8));
        assertEquals(4, VideoCompatibility.optimalFfmpegThreads(0));

        // LoadControl heap buffer cap scales safely with device Java heap ceiling.
        int mib = 1024 * 1024;
        int media3Audio = 13 * mib;
        int media3Video = 138 * mib;
        assertEquals((128L * mib / 100L) * 35L, VideoCompatibility.targetBufferBytes(128L * mib, media3Video));
        assertEquals((128L * mib / 100L) * 35L, VideoCompatibility.targetBufferBytes(128L * mib, media3Audio));
        assertEquals(48 * mib, VideoCompatibility.targetBufferBytes(192L * mib, media3Audio));
        assertEquals((192L * mib / 100L) * 35L, VideoCompatibility.targetBufferBytes(192L * mib, media3Video));
        assertEquals(48 * mib, VideoCompatibility.targetBufferBytes(256L * mib, media3Audio));
        assertEquals((256L * mib / 100L) * 35L, VideoCompatibility.targetBufferBytes(256L * mib, media3Video));
        assertEquals(96 * mib, VideoCompatibility.targetBufferBytes(512L * mib, media3Video));
        assertEquals(96 * mib, VideoCompatibility.targetBufferBytes(Long.MAX_VALUE, media3Video));
        assertEquals(64 * mib, VideoCompatibility.targetBufferBytes(0L, media3Video));
        assertEquals(32 * mib, VideoCompatibility.targetBufferBytes(64L * mib, media3Video));
    }

    @Test public void describesVideoFailureWithShortDiagnosticCode() {
        assertEquals("手机暂不支持这段视频的格式或编码（4001 · DECODER_INIT_FAILED）。",
                VideoCompatibility.describeFailure(4001, "ERROR_CODE_DECODER_INIT_FAILED", "lan"));
        assertEquals("无法读取视频，请检查文件权限（2005 · IO_FILE_NOT_FOUND）。",
                VideoCompatibility.describeFailure(2005, "ERROR_CODE_IO_FILE_NOT_FOUND", "local"));
        assertEquals("无法加载视频，请检查电脑和 Wi-Fi 连接（2001）。",
                VideoCompatibility.describeFailure(2001, null, "lan"));
    }

    @Test public void verticalZoneRespectsEdgeDeadzonesAndSplitsLeftBrightnessRightVolume() {
        assertEquals(VideoWindow.VerticalZone.BRIGHTNESS,
                VideoWindow.verticalZone(200, 300, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.VOLUME,
                VideoWindow.verticalZone(700, 300, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.NONE,
                VideoWindow.verticalZone(20, 300, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.NONE,
                VideoWindow.verticalZone(980, 300, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.NONE,
                VideoWindow.verticalZone(200, 80, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.NONE,
                VideoWindow.verticalZone(700, 770, 1000, 800, 40, 100, 50));
        assertEquals(VideoWindow.VerticalZone.NONE,
                VideoWindow.verticalZone(Float.NaN, 300, 1000, 800, 40, 100, 50));
    }

    @Test public void verticalSwipeFractionVolumeStepAndSeekAccumulationWorkCleanly() {
        assertEquals(1f, VideoWindow.swipeFraction(0.5f, -650f, 1000, 0.01f), 0.001f);
        assertEquals(0.01f, VideoWindow.swipeFraction(0.5f, 650f, 1000, 0.01f), 0.001f);
        assertEquals(0f, VideoWindow.swipeFraction(0.5f, 650f, 1000, 0f), 0.001f);
        assertEquals(0.5f, VideoWindow.swipeFraction(0.5f, 0f, 1000, 0f), 0.001f);
        assertEquals(0, VideoWindow.volumeStep(0f, 15));
        assertEquals(8, VideoWindow.volumeStep(0.5f, 15));
        assertEquals(15, VideoWindow.volumeStep(1.2f, 15));
        assertEquals(0, VideoWindow.volumeStep(0.5f, 0));
        assertEquals(68, VideoWindow.percent(0.684f));
        assertEquals(0, VideoWindow.percent(-0.2f));
        assertEquals(100, VideoWindow.percent(1.5f));
        assertEquals("+10s", VideoWindow.formatSeekDeltaSeconds(10_000L));
        assertEquals("-20s", VideoWindow.formatSeekDeltaSeconds(-20_000L));
        assertEquals("0s", VideoWindow.formatSeekDeltaSeconds(0L));
        assertEquals(20_000L, VideoWindow.accumulateSeekDelta(10_000L, 10_000L, 400L, 900L));
        assertEquals(-10_000L, VideoWindow.accumulateSeekDelta(20_000L, -10_000L, 400L, 900L));
        assertEquals(10_000L, VideoWindow.accumulateSeekDelta(20_000L, 10_000L, 1200L, 900L));
    }
}
