package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class SubtitleEngine {
    private static final String[] SUBTITLE_EXTS = { ".lrc", ".vtt", ".srt", ".ass", ".ssa" };
    private static final Pattern LIVE_EXPORT_RE = Pattern.compile("(?i)\\.onkyou\\.(?:original|translated|bilingual)\\.srt$");
    private static final Pattern LRC_TIME_RE = Pattern.compile("\\[(\\d{1,3}):(\\d{1,2})(?:[.:](\\d{1,3}))?]");
    private static final Pattern LRC_OFFSET_RE = Pattern.compile("(?i)^\\[offset\\s*:\\s*([+-]?\\d+)\\s*]$");
    private static final Pattern LRC_META_RE = Pattern.compile("(?i)^\\[(?:ti|ar|al|by|re|ve|length|tool|total|key|offset)\\s*:.*]$");
    private static final Pattern TIMECODE_RANGE_RE = Pattern.compile(
            "^\\s*((?:\\d{1,2}:)?\\d{1,2}:\\d{2}[.,]\\d{1,3})\\s*-->\\s*((?:\\d{1,2}:)?\\d{1,2}:\\d{2}[.,]\\d{1,3})(?:\\s+.*)?$");
    private static final Pattern SUFFIX_STRIP_RE = Pattern.compile(
            "(?i)(?:[._\\-\\s]+(?:zh[-_]?(?:cn|tw|hk)|chs|cht|cn|sc|tc|jp|ja|jpn|en|eng|ko|kor|dual|bilingual|raw|sub))+$");
    private static final Pattern LANG_PAREN_RE = Pattern.compile(
            "(?i)(?:\\[[^\\]]*(?:字幕|双语|雙語|雙语|双語|中字|日字|简体|繁體|繁体|簡体|chs|cht|bilingual)[^\\]]*]|【[^】]*(?:字幕|双语|雙語|雙语|双語|中字|日字|简体|繁體|繁体|簡体|chs|cht|bilingual)[^】]*]|\\([^)]*(?:字幕|双语|雙語|雙语|双語|中字|日字|简体|繁體|繁体|簡体|chs|cht|bilingual)[^)]*\\)|（[^）]*(?:字幕|双语|雙語|雙语|双語|中字|日字|简体|繁體|繁体|簡体|chs|cht|bilingual)[^）]*）)$");
    private static final Pattern DISC_MARKER_RE = Pattern.compile(
            "(?i)(?:^|[^a-z0-9])(?:disc|disk|cd|vol|part)[\\s._\\-]*\\d{1,3}(?=[^0-9]|$)");
    private static final Pattern TRACK_NUM_RE = Pattern.compile("(?:^|[^0-9])0*(\\d{1,3})(?=[^0-9]|$)");
    private static final Pattern NON_ALNUM_CJK_RE = Pattern.compile("[\\p{Z}\\s\\p{P}\\p{S}]+");
    private static final Pattern MEDIA_EXT_RE = Pattern.compile("(?i)\\.(?:mp3|wav|flac|m4a|ogg|opus|aac|wma|mp4|m4v|mkv|webm|mov|avi|ts|mts|m2t|m2ts)$");
    private static final Pattern PARALLEL_SUB_DIR_RE = Pattern.compile("(?i)(?:^|/)(?:lrc|sub|subs|subtitle|subtitles|lyric|lyrics|字幕|歌词|歌詞)$");

    private SubtitleEngine() {}

    static boolean isSubtitleExtension(String ext) {
        if (ext == null) return false;
        String lower = ext.toLowerCase(Locale.ROOT);
        for (String item : SUBTITLE_EXTS) {
            if (item.equals(lower)) return true;
        }
        return false;
    }

    static String formatName(String ext) {
        if (ext == null) return "TEXT";
        String clean = ext.startsWith(".") ? ext.substring(1) : ext;
        return clean.toUpperCase(Locale.ROOT);
    }

    static String decodeTextBytes(byte[] raw) {
        if (raw == null || raw.length == 0) return "";
        if (raw.length >= 3 && (raw[0] & 0xFF) == 0xEF && (raw[1] & 0xFF) == 0xBB && (raw[2] & 0xFF) == 0xBF) {
            return new String(raw, 3, raw.length - 3, StandardCharsets.UTF_8);
        }
        if (raw.length >= 2 && (raw[0] & 0xFF) == 0xFF && (raw[1] & 0xFF) == 0xFE) {
            return new String(raw, 2, raw.length - 2, StandardCharsets.UTF_16LE);
        }
        if (raw.length >= 2 && (raw[0] & 0xFF) == 0xFE && (raw[1] & 0xFF) == 0xFF) {
            return new String(raw, 2, raw.length - 2, StandardCharsets.UTF_16BE);
        }
        String strictUtf8 = decodeStrict(raw, StandardCharsets.UTF_8);
        if (strictUtf8 != null && strictUtf8.indexOf('\uFFFD') < 0) {
            return strictUtf8;
        }
        List<String> candidates = new ArrayList<>();
        List<Integer> bonus = new ArrayList<>();
        if (Charset.isSupported("Shift_JIS")) {
            Charset sjis = Charset.forName("Shift_JIS");
            String strictSjis = decodeStrict(raw, sjis);
            if (strictSjis != null) {
                candidates.add(strictSjis);
                bonus.add(4);
            } else {
                String decoded = decodeLenient(raw, sjis);
                if (decoded != null) {
                    candidates.add(decoded);
                    bonus.add(0);
                }
            }
        }
        String gbName = Charset.isSupported("GB18030") ? "GB18030" : (Charset.isSupported("GBK") ? "GBK" : null);
        if (gbName != null) {
            Charset gb = Charset.forName(gbName);
            String strictGb = decodeStrict(raw, gb);
            if (strictGb != null) {
                candidates.add(strictGb);
                bonus.add(4);
            } else {
                String decoded = decodeLenient(raw, gb);
                if (decoded != null) {
                    candidates.add(decoded);
                    bonus.add(0);
                }
            }
        }
        candidates.add(new String(raw, StandardCharsets.UTF_8));
        bonus.add(0);
        String best = candidates.get(0);
        int bestScore = scoreDecodedText(best) + bonus.get(0);
        for (int i = 1; i < candidates.size(); i++) {
            String cand = candidates.get(i);
            int score = scoreDecodedText(cand) + bonus.get(i);
            if (score > bestScore) {
                bestScore = score;
                best = cand;
            }
        }
        return best;
    }

    private static String decodeStrict(byte[] raw, Charset charset) {
        try {
            CharsetDecoder decoder = charset.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT);
            CharBuffer out = decoder.decode(ByteBuffer.wrap(raw));
            return out.toString();
        } catch (CharacterCodingException ignored) {
            return null;
        }
    }

    private static String decodeLenient(byte[] raw, Charset charset) {
        try {
            return new String(raw, charset);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static int scoreDecodedText(String text) {
        int score = 0;
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (ch == '\uFFFD') score -= 40;
            else if (ch < 32 && ch != '\n' && ch != '\r' && ch != '\t') score -= 12;
            else if ((ch >= 0x3041 && ch <= 0x3096) || (ch >= 0x309D && ch <= 0x309F)
                    || (ch >= 0x30A1 && ch <= 0x30FA) || (ch >= 0x30FC && ch <= 0x30FF)) score += 8;
            else if (ch >= 0x4E00 && ch <= 0x9FFF) score += 4;
            else if ((ch >= 0x3000 && ch <= 0x303F) || (ch >= 0xFF01 && ch <= 0xFF5E)) score += 3;
            else if (ch >= 0xFF61 && ch <= 0xFF9F) score -= 2;
            else if (ch >= 0x20 && ch <= 0x7E) score += 1;
        }
        return score;
    }

    private static final class MutableCue {
        final long startMs;
        Long endMs;
        final List<String> lines = new ArrayList<>();

        MutableCue(long startMs, Long endMs, String text) {
            this.startMs = startMs;
            this.endMs = endMs;
            if (text != null && !text.isEmpty()) lines.add(text);
        }

        void appendLine(String line) {
            if (line == null || line.isEmpty()) return;
            for (String existing : lines) {
                if (existing.equals(line)) return;
            }
            lines.add(line);
        }
    }

    static JSONObject parseSubtitle(String extension, String rawText) throws Exception {
        String cleanExt = extension == null ? ".txt" : extension.toLowerCase(Locale.ROOT);
        String text = rawText == null ? "" : rawText;
        if (text.startsWith("\uFEFF")) text = text.substring(1);
        text = text.replace("\r\n", "\n").replace('\r', '\n');

        List<MutableCue> rawCues;
        String format = cleanExt.startsWith(".") ? cleanExt.substring(1) : cleanExt;
        if (".lrc".equals(cleanExt)) {
            rawCues = parseLrc(text);
        } else if (".srt".equals(cleanExt)) {
            rawCues = parseSrtOrVtt(text, false);
        } else if (".vtt".equals(cleanExt)) {
            rawCues = parseSrtOrVtt(text, true);
        } else if (".ass".equals(cleanExt) || ".ssa".equals(cleanExt)) {
            rawCues = parseAss(text);
        } else {
            rawCues = Collections.emptyList();
        }

        boolean timed = !rawCues.isEmpty();
        List<MutableCue> merged = new ArrayList<>();
        if (timed) {
            Collections.sort(rawCues, new Comparator<MutableCue>() {
                @Override public int compare(MutableCue a, MutableCue b) {
                    return Long.compare(a.startMs, b.startMs);
                }
            });
            Map<Long, MutableCue> byStart = new LinkedHashMap<>();
            for (MutableCue item : rawCues) {
                MutableCue bucket = byStart.get(item.startMs);
                if (bucket == null) {
                    bucket = new MutableCue(item.startMs, item.endMs, null);
                    byStart.put(item.startMs, bucket);
                    merged.add(bucket);
                } else if (item.endMs != null) {
                    if (bucket.endMs == null || item.endMs > bucket.endMs) bucket.endMs = item.endMs;
                }
                for (String line : item.lines) bucket.appendLine(line);
            }
            for (int i = 0; i < merged.size(); i++) {
                MutableCue current = merged.get(i);
                if (current.endMs == null) {
                    if (i + 1 < merged.size()) {
                        current.endMs = merged.get(i + 1).startMs;
                    } else {
                        current.endMs = current.startMs + 6000L;
                    }
                }
            }
        } else {
            String[] lines = text.split("\n");
            for (String line : lines) {
                String trimmed = line.trim();
                if (!trimmed.isEmpty()) {
                    merged.add(new MutableCue(0L, null, trimmed));
                }
            }
        }

        JSONArray cues = new JSONArray();
        for (MutableCue cue : merged) {
            if (cue.lines.isEmpty()) continue;
            StringBuilder joined = new StringBuilder();
            for (int i = 0; i < cue.lines.size(); i++) {
                if (i > 0) joined.append('\n');
                joined.append(cue.lines.get(i));
            }
            JSONObject obj = new JSONObject();
            obj.put("startMs", cue.startMs);
            obj.put("endMs", cue.endMs == null ? JSONObject.NULL : cue.endMs);
            obj.put("text", joined.toString());
            cues.put(obj);
        }

        return new JSONObject()
                .put("format", format)
                .put("timed", timed)
                .put("cues", cues);
    }

    private static List<MutableCue> parseLrc(String text) {
        List<Long> rawCueTs = new ArrayList<>();
        List<String> rawCueBody = new ArrayList<>();
        List<Long> rawEndAnchors = new ArrayList<>();
        long offsetMs = 0L;
        String[] lines = text.split("\n");
        for (String line : lines) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) continue;
            Matcher offsetMatcher = LRC_OFFSET_RE.matcher(trimmed);
            if (offsetMatcher.matches()) {
                try { offsetMs = Long.parseLong(offsetMatcher.group(1)); } catch (Exception ignored) {}
                continue;
            }
            if (LRC_META_RE.matcher(trimmed).matches()) continue;

            Matcher tm = LRC_TIME_RE.matcher(trimmed);
            List<Long> timestamps = new ArrayList<>();
            int lastMatchEnd = 0;
            while (tm.find()) {
                if (tm.start() != lastMatchEnd && trimmed.substring(lastMatchEnd, tm.start()).trim().length() > 0) {
                    break;
                }
                long min = Long.parseLong(tm.group(1));
                long sec = Long.parseLong(tm.group(2));
                String fracStr = tm.group(3);
                long msPart = 0;
                if (fracStr != null) {
                    if (fracStr.length() == 1) msPart = Long.parseLong(fracStr) * 100L;
                    else if (fracStr.length() == 2) msPart = Long.parseLong(fracStr) * 10L;
                    else msPart = Long.parseLong(fracStr.substring(0, 3));
                }
                timestamps.add((min * 60L + sec) * 1000L + msPart);
                lastMatchEnd = tm.end();
            }
            if (timestamps.isEmpty()) continue;
            String body = stripInlineFormatting(trimmed.substring(lastMatchEnd).trim(), false);
            if (body.isEmpty()) {
                rawEndAnchors.addAll(timestamps);
                continue;
            }
            for (long ts : timestamps) {
                rawCueTs.add(ts);
                rawCueBody.add(body);
            }
        }
        List<MutableCue> result = new ArrayList<>(rawCueTs.size());
        for (int i = 0; i < rawCueTs.size(); i++) {
            result.add(new MutableCue(Math.max(0L, rawCueTs.get(i) - offsetMs), null, rawCueBody.get(i)));
        }
        if (!rawEndAnchors.isEmpty() && !result.isEmpty()) {
            Collections.sort(result, new Comparator<MutableCue>() {
                @Override public int compare(MutableCue a, MutableCue b) {
                    return Long.compare(a.startMs, b.startMs);
                }
            });
            List<Long> anchors = new ArrayList<>(rawEndAnchors.size());
            for (long rawAnchor : rawEndAnchors) anchors.add(Math.max(0L, rawAnchor - offsetMs));
            Collections.sort(anchors);
            int cueIdx = 0;
            for (long endAnchor : anchors) {
                while (cueIdx < result.size() && result.get(cueIdx).startMs < endAnchor) {
                    cueIdx++;
                }
                if (cueIdx > 0) {
                    MutableCue prev = result.get(cueIdx - 1);
                    if (prev.endMs == null || endAnchor < prev.endMs) prev.endMs = endAnchor;
                }
            }
        }
        return result;
    }

    private static final Pattern VTT_HEADER_BLOCK_RE = Pattern.compile("^(?:WEBVTT|NOTE|STYLE|REGION)(?:[\\s\\t\\n]|$)");

    private static List<MutableCue> parseSrtOrVtt(String text, boolean isVtt) {
        List<MutableCue> result = new ArrayList<>();
        String[] blocks = text.split("\n(?:[ \\t]*\n)+");
        for (String block : blocks) {
            String trimmedBlock = block.trim();
            if (trimmedBlock.isEmpty()) continue;
            if (isVtt && VTT_HEADER_BLOCK_RE.matcher(trimmedBlock).find()) {
                continue;
            }
            String[] lines = trimmedBlock.split("\n");
            int timeIdx = -1;
            long startMs = -1L;
            long endMs = -1L;
            for (int i = 0; i < lines.length; i++) {
                Matcher m = TIMECODE_RANGE_RE.matcher(lines[i]);
                if (m.matches()) {
                    startMs = parseTimestampMs(m.group(1));
                    endMs = parseTimestampMs(m.group(2));
                    timeIdx = i;
                    break;
                }
            }
            if (timeIdx < 0 || startMs < 0) continue;
            StringBuilder bodyBuilder = new StringBuilder();
            for (int i = timeIdx + 1; i < lines.length; i++) {
                String cleaned = stripInlineFormatting(lines[i].trim(), false);
                if (!cleaned.isEmpty()) {
                    if (bodyBuilder.length() > 0) bodyBuilder.append('\n');
                    bodyBuilder.append(cleaned);
                }
            }
            if (bodyBuilder.length() > 0) {
                result.add(new MutableCue(startMs, endMs >= startMs ? endMs : null, bodyBuilder.toString()));
            }
        }
        return result;
    }

    private static List<MutableCue> parseAss(String text) {
        List<MutableCue> result = new ArrayList<>();
        boolean inEvents = false;
        int startCol = 1;
        int endCol = 2;
        int textCol = 9;
        int formatCols = 10;
        String[] lines = text.split("\n");
        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            if (line.startsWith("[") && line.endsWith("]")) {
                inEvents = "[events]".equalsIgnoreCase(line);
                continue;
            }
            if (!inEvents) continue;
            if (line.regionMatches(true, 0, "Format:", 0, 7)) {
                String[] cols = line.substring(7).split(",");
                formatCols = cols.length;
                for (int i = 0; i < cols.length; i++) {
                    String colName = cols[i].trim().toLowerCase(Locale.ROOT);
                    if ("start".equals(colName)) startCol = i;
                    else if ("end".equals(colName)) endCol = i;
                    else if ("text".equals(colName)) textCol = i;
                }
                continue;
            }
            if (line.regionMatches(true, 0, "Dialogue:", 0, 9)) {
                String payload = line.substring(9).trim();
                String[] parts = payload.split(",", Math.max(formatCols, textCol + 1));
                if (parts.length <= Math.max(startCol, Math.max(endCol, textCol))) continue;
                long startMs = parseTimestampMs(parts[startCol].trim());
                long endMs = parseTimestampMs(parts[endCol].trim());
                if (startMs < 0) continue;
                String dialog = parts[textCol]
                        .replace("\\N", "\n")
                        .replace("\\n", "\n")
                        .replace("\\h", " ");
                String clean = stripInlineFormatting(dialog, true).trim();
                if (!clean.isEmpty()) {
                    result.add(new MutableCue(startMs, endMs >= startMs ? endMs : null, clean));
                }
            }
        }
        return result;
    }

    private static long parseTimestampMs(String token) {
        if (token == null || token.indexOf('-') >= 0) return -1L;
        String clean = token.trim().replace(',', '.');
        String[] hms = clean.split(":");
        try {
            long hours = 0L;
            long minutes;
            String secPart;
            if (hms.length == 3) {
                hours = Long.parseLong(hms[0]);
                minutes = Long.parseLong(hms[1]);
                secPart = hms[2];
            } else if (hms.length == 2) {
                minutes = Long.parseLong(hms[0]);
                secPart = hms[1];
            } else {
                return -1L;
            }
            String[] secDot = secPart.split("\\.");
            long sec = Long.parseLong(secDot[0]);
            long ms = 0L;
            if (secDot.length > 1) {
                String frac = secDot[1];
                if (frac.length() == 1) ms = Long.parseLong(frac) * 100L;
                else if (frac.length() == 2) ms = Long.parseLong(frac) * 10L;
                else ms = Long.parseLong(frac.substring(0, 3));
            }
            if (hours < 0 || minutes < 0 || sec < 0 || ms < 0) return -1L;
            return ((hours * 3600L) + (minutes * 60L) + sec) * 1000L + ms;
        } catch (Exception ignored) {
            return -1L;
        }
    }

    // Linear-time state scan so malformed unclosed brackets never cause regex backtracking.
    private static String stripInlineFormatting(String input, boolean stripBraces) {
        if (input == null || input.isEmpty()) return "";
        StringBuilder out = new StringBuilder(input.length());
        int n = input.length();
        int i = 0;
        boolean noMoreCloseBrace = false;
        while (i < n) {
            char ch = input.charAt(i);
            if (stripBraces && ch == '{' && !noMoreCloseBrace) {
                int close = input.indexOf('}', i + 1);
                if (close > i) { i = close + 1; continue; }
                noMoreCloseBrace = true;
            }
            if (ch == '<' && i + 1 < n) {
                char next = input.charAt(i + 1);
                if (next == '/' || (next >= 'a' && next <= 'z') || (next >= 'A' && next <= 'Z')) {
                    int close = findClosingBounded(input, i + 1, '>', 64);
                    if (close > i) {
                        i = close + 1;
                        continue;
                    }
                }
            }
            out.append(ch);
            i++;
        }
        return out.toString().replaceAll("[ \\t]+\n", "\n").replaceAll("\n{3,}", "\n\n").trim();
    }

    private static int findClosingBounded(String input, int from, char target, int maxSpan) {
        int limit = Math.min(input.length(), from + maxSpan);
        for (int j = from; j < limit; j++) {
            if (input.charAt(j) == target) return j;
        }
        return -1;
    }

    static JSONArray matchSubtitles(String workId, JSONObject trackEntry, List<JSONObject> subtitleEntries) throws Exception {
        String trackName = trackEntry.optString("name", "");
        String trackParent = trackEntry.optString("parent", "");
        String trackStem = baseName(trackName);
        String trackNorm = normalizeStem(trackStem);
        Integer trackNum = extractTrackNumber(trackStem);

        List<JSONObject> scored = new ArrayList<>();
        for (JSONObject sub : subtitleEntries) {
            String subId = sub.optString("id", "");
            String subName = sub.optString("name", "");
            String subParent = sub.optString("parent", "");
            String subExt = sub.optString("extension", "");
            String subPath = sub.optString("path", "");
            String subStem = stripLangSuffix(MEDIA_EXT_RE.matcher(baseName(subName)).replaceFirst(""));
            String subNorm = normalizeStem(subStem);
            Integer subNum = extractTrackNumber(subStem);

            int score = 0;
            boolean sameDir = trackParent.equals(subParent);
            boolean parallelSubDir = !sameDir && isParallelSubDir(trackParent, subParent);
            if (!trackNorm.isEmpty() && trackNorm.equals(subNorm)) {
                score += 500;
            } else if (Math.min(trackNorm.length(), subNorm.length()) >= 4
                    && (trackNorm.contains(subNorm) || subNorm.contains(trackNorm))) {
                score += 220;
            }
            if (trackNum != null && subNum != null && trackNum.equals(subNum)) {
                if (score > 0) score += 120;
                else if (sameDir || parallelSubDir) score += 180;
                else score += 80;
            }
            if (score > 0 && sameDir) score += 120;
            else if (score > 0 && parallelSubDir) score += 60;
            if (score > 0 && ".lrc".equalsIgnoreCase(subExt)) score += 15;
            else if (score > 0 && ".vtt".equalsIgnoreCase(subExt)) score += 10;

            // A partially generated track must never displace a manually supplied subtitle.
            if (LIVE_EXPORT_RE.matcher(subName).find()) {
                String source = LIVE_EXPORT_RE.matcher(subName).replaceFirst("");
                boolean shortened = trackName.length() > 220 && source.startsWith(trackName.substring(0, 200) + "~");
                if (!sameDir || (!source.equalsIgnoreCase(trackName) && !shortened)) continue;
                score = 0;
            }
            boolean matched = score >= 180;
            JSONObject item = new JSONObject()
                    .put("id", subId)
                    .put("path", subPath)
                    .put("name", subName)
                    .put("parent", subParent)
                    .put("extension", subExt)
                    .put("format", formatName(subExt))
                    .put("label", formatName(subExt) + " - " + subName)
                    .put("matched", matched)
                    .put("score", score)
                    .put("url", "local://subtitle/" + workId + "/" + subId);
            scored.add(item);
        }

        Collections.sort(scored, new Comparator<JSONObject>() {
            @Override public int compare(JSONObject a, JSONObject b) {
                int sCmp = Integer.compare(b.optInt("score", 0), a.optInt("score", 0));
                if (sCmp != 0) return sCmp;
                return a.optString("name", "").compareToIgnoreCase(b.optString("name", ""));
            }
        });

        JSONArray array = new JSONArray();
        for (JSONObject item : scored) array.put(item);
        return array;
    }

    private static String baseName(String filename) {
        int dot = filename.lastIndexOf('.');
        return dot > 0 ? filename.substring(0, dot) : filename;
    }

    private static String stripLangSuffix(String stem) {
        String s = stem == null ? "" : stem.trim();
        for (int i = 0; i < 4; i++) {
            String next = SUFFIX_STRIP_RE.matcher(LANG_PAREN_RE.matcher(s).replaceAll("").trim()).replaceAll("").trim();
            if (next.equals(s)) break;
            s = next;
        }
        return s;
    }

    private static String normalizeStem(String stem) {
        if (stem == null) return "";
        return NON_ALNUM_CJK_RE.matcher(stem).replaceAll("").toLowerCase(Locale.ROOT);
    }

    private static boolean isParallelSubDir(String trackParent, String subParent) {
        if (subParent == null || subParent.isEmpty() || !PARALLEL_SUB_DIR_RE.matcher(subParent).find()) {
            return false;
        }
        String tp = trackParent == null ? "" : trackParent;
        int subSlash = subParent.lastIndexOf('/');
        String subBaseParent = subSlash >= 0 ? subParent.substring(0, subSlash) : "";
        if (subBaseParent.equals(tp)) return true;
        int trackSlash = tp.lastIndexOf('/');
        String trackBaseParent = trackSlash >= 0 ? tp.substring(0, trackSlash) : "";
        return subBaseParent.equals(trackBaseParent);
    }

    private static Integer extractTrackNumber(String stem) {
        if (stem == null) return null;
        String cleaned = DISC_MARKER_RE.matcher(stem).replaceAll(" ");
        Matcher m = TRACK_NUM_RE.matcher(cleaned);
        if (m.find()) {
            try { return Integer.parseInt(m.group(1)); } catch (Exception ignored) {}
        }
        return null;
    }
}
