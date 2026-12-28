package app.onkyou.mobile;

import java.io.IOException;
import java.io.InputStream;

/** Single-file video types shared by the SAF scanner and extensionless LAN requests. */
final class VideoFormats {
    private VideoFormats() {}

    static String mimeType(String extension) {
        switch (extension) {
            case ".mp4":
            case ".m4v": return "video/mp4";
            case ".mov": return "video/quicktime";
            case ".mkv": return "video/x-matroska";
            case ".webm": return "video/webm";
            case ".avi": return "video/x-msvideo";
            case ".ts":
            case ".mts":
            case ".m2t":
            case ".m2ts": return "video/mp2t";
            default: return null;
        }
    }

    // .ts and .mts can also be TypeScript. Check three packet sync bytes, reading
    // at most 409 bytes even when the provider cannot report the file size.
    static boolean isTransportStream(InputStream input) throws IOException {
        if (input == null) return false;
        byte[] header = new byte[409];
        int length = 0;
        while (length < header.length) {
            int read = input.read(header, length, header.length - length);
            if (read <= 0) break;
            length += read;
        }
        return hasSyncBytes(header, length, 0, 188)
                || hasSyncBytes(header, length, 4, 192)
                || hasSyncBytes(header, length, 0, 204);
    }

    private static boolean hasSyncBytes(byte[] header, int length, int start, int step) {
        return length > start + 2 * step && header[start] == 0x47
                && header[start + step] == 0x47 && header[start + 2 * step] == 0x47;
    }
}
