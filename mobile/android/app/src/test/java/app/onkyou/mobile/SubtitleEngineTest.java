package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;

import static org.junit.Assert.*;

public class SubtitleEngineTest {
    private static JSONObject entry(String id, String name, String parent, String ext) throws Exception {
        String path = parent.isEmpty() ? name : parent + "/" + name;
        return new JSONObject()
                .put("id", id)
                .put("name", name)
                .put("parent", parent)
                .put("path", path)
                .put("extension", ext);
    }

    @Test
    public void decodeTextBytesPrefersShiftJisForJapaneseAndGb18030ForChinese() {
        String jp = "おやすみなさい、今日も一日お疲れ様でした。";
        byte[] sjisBytes = jp.getBytes(Charset.forName("Shift_JIS"));
        assertEquals(jp, SubtitleEngine.decodeTextBytes(sjisBytes));

        String zh = "晚上好，今天辛苦了。欢迎来到雨声治愈房间。";
        byte[] gbBytes = zh.getBytes(Charset.forName("GB18030"));
        assertEquals(zh, SubtitleEngine.decodeTextBytes(gbBytes));

        String bomUtf8 = "测试字幕内容";
        byte[] raw = ("\uFEFF" + bomUtf8).getBytes(StandardCharsets.UTF_8);
        assertEquals(bomUtf8, SubtitleEngine.decodeTextBytes(raw));
        assertEquals(jp, SubtitleEngine.decodeTextBytes(jp.getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    public void parseSrtAndVttHandleWhitespaceOnlyBlankLines() throws Exception {
        String srt = "1\n00:00:01,000 --> 00:00:03,000\n第一句\n   \t  \n2\n00:00:04,000 --> 00:00:06,000\n第二句\n";
        JSONObject parsedSrt = SubtitleEngine.parseSubtitle(".srt", srt);
        assertTrue(parsedSrt.getBoolean("timed"));
        JSONArray srtCues = parsedSrt.getJSONArray("cues");
        assertEquals(2, srtCues.length());
        assertEquals("第一句", srtCues.getJSONObject(0).getString("text"));
        assertEquals("第二句", srtCues.getJSONObject(1).getString("text"));

        String vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nAlpha\n  \n00:00:03.000 --> 00:00:04.500\nBeta\n";
        JSONObject parsedVtt = SubtitleEngine.parseSubtitle(".vtt", vtt);
        assertEquals(2, parsedVtt.getJSONArray("cues").length());
        assertEquals("Beta", parsedVtt.getJSONArray("cues").getJSONObject(1).getString("text"));
    }

    @Test
    public void generatedSubtitlesAreManualChoicesEvenWhenTrackNumbersMatch() throws Exception {
        JSONObject track = entry("t", "01_雨夜.wav", "audio", ".wav");
        JSONObject generated = entry("g", "01_雨夜.wav.onkyou.bilingual.srt", "audio", ".srt");
        JSONObject supplied = entry("s", "01_雨夜.srt", "audio", ".srt");
        JSONObject other = entry("o", "02.wav.onkyou.original.srt", "audio", ".srt");
        JSONArray list = SubtitleEngine.matchSubtitles("w", track, Arrays.asList(generated, supplied, other));
        assertEquals(2, list.length());
        assertEquals("s", list.getJSONObject(0).getString("id"));
        assertTrue(list.getJSONObject(0).getBoolean("matched"));
        assertFalse(list.getJSONObject(1).getBoolean("matched"));
    }

    @Test
    public void matchSubtitlesPreventsDiscShortStemAndCrossDirFalseMatches() throws Exception {
        JSONObject discTrack = entry("t1", "Disc1_02.mp3", "audio", ".mp3");
        JSONObject wrongDiscSub = entry("s1", "Disc1_05.lrc", "audio", ".lrc");
        JSONArray discRes = SubtitleEngine.matchSubtitles("w1", discTrack, Collections.singletonList(wrongDiscSub));
        assertFalse("Disc1_02 不应误匹配 Disc1_05", discRes.getJSONObject(0).getBoolean("matched"));

        JSONObject longTrack = entry("t2", "02_Track_10.mp3", "audio", ".mp3");
        JSONObject shortSub = entry("s2", "1.lrc", "audio", ".lrc");
        JSONArray shortRes = SubtitleEngine.matchSubtitles("w1", longTrack, Collections.singletonList(shortSub));
        assertFalse("过短文件名 1.lrc 不应通过子串误匹配 02_Track_10.mp3", shortRes.getJSONObject(0).getBoolean("matched"));

        JSONObject numTrack = entry("t3", "Track01.mp3", "audio", ".mp3");
        JSONObject crossDirSub = entry("s3", "01.lrc", "other", ".lrc");
        JSONObject parallelDirSub = entry("s4", "01.lrc", "lrc", ".lrc");
        JSONArray dirRes = SubtitleEngine.matchSubtitles("w1", numTrack, Arrays.asList(crossDirSub, parallelDirSub));
        boolean crossMatched = false;
        boolean parallelMatched = false;
        for (int i = 0; i < dirRes.length(); i++) {
            JSONObject item = dirRes.getJSONObject(i);
            if ("s3".equals(item.getString("id"))) crossMatched = item.getBoolean("matched");
            if ("s4".equals(item.getString("id"))) parallelMatched = item.getBoolean("matched");
        }
        assertFalse("非平行目录仅靠序号不应自动匹配", crossMatched);
        assertTrue("平行字幕目录相同序号应自动匹配", parallelMatched);
    }

    @Test
    public void parsesLongAssTagsTrailingLrcOffsetNegativeTimesVttNotesAndFullWidthSuffixes() throws Exception {
        String longTag = "\\pos(100,200)" + "\\alpha&H00&".repeat(30);
        assertTrue(longTag.length() > 300);
        String ass = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                + "Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{" + longTag + "}你好世界\n";
        JSONObject parsedAss = SubtitleEngine.parseSubtitle(".ass", ass);
        assertEquals(1, parsedAss.getJSONArray("cues").length());
        assertEquals("你好世界", parsedAss.getJSONArray("cues").getJSONObject(0).getString("text"));

        String lrc = "[00:02.00]第一句\n[00:05.00]第二句\n[offset:500]\n";
        JSONObject parsedLrc = SubtitleEngine.parseSubtitle(".lrc", lrc);
        assertEquals(1500L, parsedLrc.getJSONArray("cues").getJSONObject(0).getLong("startMs"));
        assertEquals(4500L, parsedLrc.getJSONArray("cues").getJSONObject(1).getLong("startMs"));

        String vtt = "WEBVTT\n\nNOTE 这是注释\n\n00:00:01.000 --> 00:00:03.000\nNOTES: <i>保留内容</i> <3 you >\n\n"
                + "00:-1:00.000 --> 00:00:05.000\n非法负时间戳\n";
        JSONObject parsedVtt = SubtitleEngine.parseSubtitle(".vtt", vtt);
        assertEquals(1, parsedVtt.getJSONArray("cues").length());
        assertEquals("NOTES: 保留内容 <3 you >", parsedVtt.getJSONArray("cues").getJSONObject(0).getString("text"));

        JSONObject track = entry("t10", "雨夜　治愈：第一幕.wav", "audio", ".wav");
        JSONObject sub = entry("s10", "雨夜 治愈!第一幕（繁體）【双语】.lrc", "audio", ".lrc");
        JSONArray res = SubtitleEngine.matchSubtitles("w1", track, Collections.singletonList(sub));
        assertTrue("全角标点与多层全角语言后缀应准确匹配", res.getJSONObject(0).getBoolean("matched"));

        JSONObject videoTrack = entry("v1", "特典映像01.mp4", "video", ".mp4");
        JSONObject videoDoubleExtSub = entry("vs1", "特典映像01.mp4.srt", "video", ".srt");
        JSONObject videoLangSub = entry("vs2", "特典映像01.zh.lrc", "video", ".lrc");
        JSONArray videoRes = SubtitleEngine.matchSubtitles("w1", videoTrack, Arrays.asList(videoDoubleExtSub, videoLangSub));
        assertTrue("视频双扩展名外挂字幕应精确匹配", videoRes.getJSONObject(0).getBoolean("matched"));
        assertTrue("视频语言后缀外挂字幕应精确匹配", videoRes.getJSONObject(1).getBoolean("matched"));
    }
}
