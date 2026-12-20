package app.onkyou.mobile;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Source-scoped keys keep videos separate from the audio queue's workId:trackId keys. */
final class VideoSource {
    private static final String ID = "([A-Za-z0-9_-]+)";
    private static final Pattern LOCAL = Pattern.compile("local://video/" + ID + "/" + ID);
    private static final Pattern LAN = Pattern.compile("/v1/works/" + ID + "/videos/" + ID);
    private static final Pattern MEDIA_ID = Pattern.compile("video/(local|lan)/" + ID + "/" + ID);

    final String source;
    final String workId;
    final String entryId;

    private VideoSource(String source, String workId, String entryId) {
        this.source = source;
        this.workId = workId;
        this.entryId = entryId;
    }

    static VideoSource fromRequest(String path, String source, String workId, String entryId) {
        if (path == null) throw new IllegalArgumentException("视频地址无效");
        String safeSource = source == null ? "" : source;
        String safeWorkId = workId == null ? "" : workId;
        String safeEntryId = entryId == null ? "" : entryId;
        Matcher match = LOCAL.matcher(path);
        boolean local = match.matches();
        if (!local) match = LAN.matcher(path);
        String expected = local ? "local" : "lan";
        if (!match.matches() || (!safeSource.isEmpty() && !safeSource.equals(expected))
                || (!safeWorkId.isEmpty() && !safeWorkId.equals(match.group(1)))
                || (!safeEntryId.isEmpty() && !safeEntryId.equals(match.group(2)))) {
            throw new IllegalArgumentException("视频地址无效");
        }
        return new VideoSource(expected, match.group(1), match.group(2));
    }

    static VideoSource fromMediaId(String mediaId) {
        if (mediaId == null || !mediaId.startsWith("video/")) return null;
        Matcher match = MEDIA_ID.matcher(mediaId);
        return match.matches() ? new VideoSource(match.group(1), match.group(2), match.group(3)) : null;
    }

    String mediaId() {
        return "video/" + source + "/" + workId + "/" + entryId;
    }
}
