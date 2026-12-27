package app.onkyou.mobile;

import androidx.annotation.Nullable;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;

import java.util.Locale;

/** Pure video compatibility, MIME inference, and automatic decoder/container fallback rules. */
final class VideoCompatibility {
    enum FallbackStage {
        /** Media3 default extractors + hardware-first MediaCodec with decoder & FFmpeg extension fallback. */
        STANDARD,
        /** Media3 default extractors + forced FFmpeg software video/audio decoders. */
        FFMPEG_DECODERS,
        /** Media3 MP4 edit-list tolerant extractors + forced FFmpeg software video/audio decoders. */
        MP4_TOLERANT_FFMPEG,
        /** FFmpeg libavformat demuxer + forced FFmpeg software video/audio decoders. */
        FFMPEG_FULL,
        /** System software MediaCodec fallback when FFmpeg native libraries are unavailable. */
        SYSTEM_SOFTWARE,
        /** MP4 edit-list tolerant extractors + system software MediaCodec when FFmpeg is unavailable. */
        MP4_TOLERANT_SYSTEM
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

    @Nullable
    static FallbackStage nextStage(
            FallbackStage current,
            int errorCode,
            @Nullable Throwable cause,
            boolean ffmpegAvailable) {
        if (current == null || !shouldAutoFallback(errorCode, cause)) return null;
        if (ffmpegAvailable) {
            if (isParsingError(errorCode)) {
                switch (current) {
                    case STANDARD:
                    case FFMPEG_DECODERS:
                        return FallbackStage.MP4_TOLERANT_FFMPEG;
                    case MP4_TOLERANT_FFMPEG:
                        return FallbackStage.FFMPEG_FULL;
                    default:
                        return null;
                }
            }
            switch (current) {
                case STANDARD:
                    return FallbackStage.FFMPEG_DECODERS;
                case FFMPEG_DECODERS:
                case MP4_TOLERANT_FFMPEG:
                    return FallbackStage.FFMPEG_FULL;
                default:
                    return null;
            }
        }
        if (isParsingError(errorCode)) {
            switch (current) {
                case STANDARD:
                case SYSTEM_SOFTWARE:
                    return FallbackStage.MP4_TOLERANT_SYSTEM;
                default:
                    return null;
            }
        }
        return current == FallbackStage.STANDARD ? FallbackStage.SYSTEM_SOFTWARE : null;
    }

    @Nullable
    static FallbackStage nextStageForUnrenderedTrack(FallbackStage current, boolean ffmpegAvailable) {
        if (current == null) return null;
        if (ffmpegAvailable) {
            switch (current) {
                case STANDARD:
                    return FallbackStage.FFMPEG_DECODERS;
                case FFMPEG_DECODERS:
                case MP4_TOLERANT_FFMPEG:
                    return FallbackStage.FFMPEG_FULL;
                default:
                    return null;
            }
        }
        return current == FallbackStage.STANDARD ? FallbackStage.SYSTEM_SOFTWARE : null;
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
