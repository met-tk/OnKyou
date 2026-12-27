package app.onkyou.mobile;

import androidx.annotation.Nullable;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;

import java.util.Locale;
import java.util.Objects;

/** Pure video compatibility, MIME inference, and hardware-first decoupled fallback rules. */
final class VideoCompatibility {
    enum TrackScope { VIDEO, AUDIO, CONTAINER, UNKNOWN }

    enum VideoDecoderStage {
        /** Hardware MediaCodec only; prevents software decoders from stealing high-res/high-bitrate streams. */
        HARDWARE,
        /** Android system software MediaCodec (c2.android.*) with zero-copy Surface output. */
        SYSTEM_SOFTWARE,
        /** Bundled FFmpeg / dav1d software video decoder for codecs hardware/system MediaCodec cannot decode. */
        FFMPEG
    }

    enum AudioDecoderStage {
        /** Platform MediaCodec audio first, with FFmpeg audio extension automatically used for unsupported codecs. */
        AUTO,
        /** Forced FFmpeg audio decoder when platform audio decoding fails or stays unselected. */
        FFMPEG
    }

    enum DemuxStage {
        /** Default Media3 extractors. */
        STANDARD,
        /** Media3 MP4 extractor ignoring malformed edit lists while keeping fast HTTP range seeks. */
        MP4_TOLERANT,
        /** FFmpeg libavformat progressive demuxer for quirky containers or misnamed files. */
        FFMPEG_FULL
    }

    static final class PlaybackPlan {
        static final PlaybackPlan INITIAL = new PlaybackPlan(
                VideoDecoderStage.HARDWARE, AudioDecoderStage.AUTO, DemuxStage.STANDARD);

        final VideoDecoderStage video;
        final AudioDecoderStage audio;
        final DemuxStage demux;

        PlaybackPlan(VideoDecoderStage video, AudioDecoderStage audio, DemuxStage demux) {
            this.video = Objects.requireNonNull(video);
            this.audio = Objects.requireNonNull(audio);
            this.demux = Objects.requireNonNull(demux);
        }

        @Override public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof PlaybackPlan)) return false;
            PlaybackPlan other = (PlaybackPlan) o;
            return video == other.video && audio == other.audio && demux == other.demux;
        }

        @Override public int hashCode() {
            return Objects.hash(video, audio, demux);
        }

        @Override public String toString() {
            return video + "/" + audio + "/" + demux;
        }
    }

    private VideoCompatibility() {}

    static boolean isParsingError(int errorCode) {
        return errorCode >= PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
                && errorCode <= PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED;
    }

    static boolean isDecoderError(int errorCode) {
        return errorCode >= 4000 && errorCode < 5000;
    }

    static boolean isFormatOrCodecError(int errorCode) {
        return isParsingError(errorCode) || isDecoderError(errorCode);
    }

    static boolean isSurfaceOrCodecRuntimeError(int errorCode, @Nullable Throwable cause) {
        if (errorCode != PlaybackException.ERROR_CODE_FAILED_RUNTIME_CHECK
                && errorCode != PlaybackException.ERROR_CODE_UNSPECIFIED) {
            return false;
        }
        Throwable cur = cause;
        for (int depth = 0; cur != null && depth < 12; depth++, cur = cur.getCause()) {
            String name = cur.getClass().getName().toLowerCase(Locale.ROOT);
            String msg = cur.getMessage() == null ? "" : cur.getMessage().toLowerCase(Locale.ROOT);
            if (name.contains("mediacodec")
                    || name.contains("codecexception")
                    || name.contains("ffmpegdecoder")
                    || msg.contains("mediacodec")
                    || msg.contains("setoutputsurface")
                    || msg.contains("native_setsurface")
                    || msg.contains("surface")) {
                return true;
            }
        }
        return false;
    }

    static boolean shouldAutoFallback(int errorCode, @Nullable Throwable cause) {
        return isFormatOrCodecError(errorCode) || isSurfaceOrCodecRuntimeError(errorCode, cause);
    }

    static TrackScope classifyFailure(
            int errorCode,
            @Nullable Throwable cause,
            @Nullable String rendererName,
            @Nullable String rendererMimeType) {
        if (isParsingError(errorCode)) return TrackScope.CONTAINER;
        if (rendererMimeType != null && !rendererMimeType.isEmpty()) {
            if (MimeTypes.isVideo(rendererMimeType)) return TrackScope.VIDEO;
            if (MimeTypes.isAudio(rendererMimeType)) return TrackScope.AUDIO;
        }
        if (rendererName != null && !rendererName.isEmpty()) {
            String lower = rendererName.toLowerCase(Locale.ROOT);
            if (lower.contains("video")) return TrackScope.VIDEO;
            if (lower.contains("audio")) return TrackScope.AUDIO;
        }
        if (isSurfaceOrCodecRuntimeError(errorCode, cause)) return TrackScope.VIDEO;
        return TrackScope.UNKNOWN;
    }

    @Nullable
    static PlaybackPlan nextPlan(
            PlaybackPlan current,
            int errorCode,
            @Nullable Throwable cause,
            @Nullable String rendererName,
            @Nullable String rendererMimeType,
            boolean ffmpegAvailable) {
        if (current == null || !shouldAutoFallback(errorCode, cause)) return null;
        TrackScope scope = classifyFailure(errorCode, cause, rendererName, rendererMimeType);
        if (scope == TrackScope.CONTAINER) {
            if (current.demux == DemuxStage.STANDARD) {
                return new PlaybackPlan(current.video, current.audio, DemuxStage.MP4_TOLERANT);
            }
            if (current.demux == DemuxStage.MP4_TOLERANT && ffmpegAvailable) {
                return new PlaybackPlan(current.video, current.audio, DemuxStage.FFMPEG_FULL);
            }
            return null;
        }
        if (scope == TrackScope.AUDIO) {
            // Keep video on its current decoder (typically HARDWARE) when only audio needs FFmpeg.
            if (ffmpegAvailable && current.audio != AudioDecoderStage.FFMPEG) {
                return new PlaybackPlan(current.video, AudioDecoderStage.FFMPEG, current.demux);
            }
            if (ffmpegAvailable && current.demux != DemuxStage.FFMPEG_FULL) {
                return new PlaybackPlan(current.video, AudioDecoderStage.FFMPEG, DemuxStage.FFMPEG_FULL);
            }
            return null;
        }
        return escalateVideoOrFull(current, current.audio, ffmpegAvailable);
    }

    @Nullable
    static PlaybackPlan nextPlanForUnrenderedTracks(
            PlaybackPlan current,
            boolean unrenderedVideo,
            boolean unrenderedAudio,
            boolean ffmpegAvailable) {
        if (current == null || (!unrenderedVideo && !unrenderedAudio)) return null;
        if (!unrenderedVideo) {
            // Only audio was unselected; never downgrade hardware video decoding for an audio track issue.
            if (ffmpegAvailable && current.audio != AudioDecoderStage.FFMPEG) {
                return new PlaybackPlan(current.video, AudioDecoderStage.FFMPEG, current.demux);
            }
            if (ffmpegAvailable && current.demux != DemuxStage.FFMPEG_FULL) {
                return new PlaybackPlan(current.video, AudioDecoderStage.FFMPEG, DemuxStage.FFMPEG_FULL);
            }
            return null;
        }
        AudioDecoderStage nextAudio = (unrenderedAudio && ffmpegAvailable)
                ? AudioDecoderStage.FFMPEG : current.audio;
        return escalateVideoOrFull(current, nextAudio, ffmpegAvailable);
    }

    @Nullable
    private static PlaybackPlan escalateVideoOrFull(
            PlaybackPlan current,
            AudioDecoderStage targetAudio,
            boolean ffmpegAvailable) {
        if (current.video == VideoDecoderStage.HARDWARE) {
            return new PlaybackPlan(VideoDecoderStage.SYSTEM_SOFTWARE, targetAudio, current.demux);
        }
        if (current.video == VideoDecoderStage.SYSTEM_SOFTWARE && ffmpegAvailable) {
            return new PlaybackPlan(VideoDecoderStage.FFMPEG, targetAudio, current.demux);
        }
        if (ffmpegAvailable && current.demux != DemuxStage.FFMPEG_FULL) {
            return new PlaybackPlan(VideoDecoderStage.FFMPEG, AudioDecoderStage.FFMPEG, DemuxStage.FFMPEG_FULL);
        }
        return null;
    }

    static int optimalFfmpegThreads(int availableProcessors) {
        if (availableProcessors <= 0) return 4;
        return Math.max(2, Math.min(6, availableProcessors));
    }

    /**
     * Bounds Media3's Java-heap LoadControl buffer below 35% of process maxMemory (clamped to 32..96 MiB)
     * so high-bitrate LAN video gets generous buffering without triggering OOM or ART GC frame drops.
     */
    static int targetBufferBytes(long maxHeapBytes, int media3TargetBytes) {
        long ceilingBytes = maxHeapBytes > 0L
                ? Math.min(96L * 1024 * 1024, Math.max(32L * 1024 * 1024, (maxHeapBytes / 100L) * 35L))
                : 64L * 1024 * 1024;
        int heapSafeCeiling = (int) ceilingBytes;
        int audioFloor = Math.min(48 * 1024 * 1024, heapSafeCeiling);
        return Math.min(heapSafeCeiling, Math.max(audioFloor, media3TargetBytes));
    }

    @Nullable
    static String mimeTypeFor(@Nullable String path, @Nullable String extension) {
        String ext = normalizeExtension(extension);
        if (ext.isEmpty()) ext = extractExtension(path);
        switch (ext) {
            case ".mp4":
            case ".m4v":
                return MimeTypes.VIDEO_MP4;
            case ".mov":
                return MimeTypes.VIDEO_QUICK_TIME;
            case ".mkv":
                return MimeTypes.VIDEO_MATROSKA;
            case ".webm":
                return MimeTypes.VIDEO_WEBM;
            case ".avi":
                return MimeTypes.VIDEO_AVI;
            default:
                return null;
        }
    }

    static String describeFailure(int errorCode, @Nullable String errorCodeName, @Nullable String source) {
        String code = formatCodeLabel(errorCode, errorCodeName);
        if (isFormatOrCodecError(errorCode)) {
            return "手机暂不支持这段视频的格式或编码（" + code + "）。";
        }
        if ("local".equals(source)) {
            return "无法读取视频，请检查文件权限（" + code + "）。";
        }
        return "无法加载视频，请检查电脑和 Wi-Fi 连接（" + code + "）。";
    }

    static String formatCodeLabel(int errorCode, @Nullable String errorCodeName) {
        if (errorCodeName == null || errorCodeName.isEmpty()) {
            return String.valueOf(errorCode);
        }
        String shortName = errorCodeName.startsWith("ERROR_CODE_")
                ? errorCodeName.substring("ERROR_CODE_".length())
                : errorCodeName;
        return shortName.isEmpty() ? String.valueOf(errorCode) : (errorCode + " · " + shortName);
    }

    private static String normalizeExtension(@Nullable String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim().toLowerCase(Locale.ROOT);
        if (trimmed.isEmpty()) return "";
        return trimmed.startsWith(".") ? trimmed : ("." + trimmed);
    }

    private static String extractExtension(@Nullable String path) {
        if (path == null || path.isEmpty()) return "";
        String clean = path;
        int query = clean.indexOf('?');
        if (query >= 0) clean = clean.substring(0, query);
        int fragment = clean.indexOf('#');
        if (fragment >= 0) clean = clean.substring(0, fragment);
        int slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
        int dot = clean.lastIndexOf('.');
        if (dot <= slash || dot >= clean.length() - 1) return "";
        return clean.substring(dot).toLowerCase(Locale.ROOT);
    }
}
