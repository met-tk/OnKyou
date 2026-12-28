package app.onkyou.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.EnumSet;

/** Only these local IDs may be used to build media URLs, including after a server upgrade. */
enum VideoQuality {
    ORIGINAL("", "原画"),
    P480("480p", "480p · 30 fps"),
    P720("720p", "720p · 30 fps"),
    P1080("1080p", "1080p · 30 fps"),
    P1080_60("1080p60", "1080p · 60 fps"),
    P1440("1440p", "1440p · 30 fps"),
    P2160("2160p", "2160p · 30 fps");

    final String id;
    final String label;

    VideoQuality(String id, String label) {
        this.id = id;
        this.label = label;
    }

    String subdirectory() {
        if (this == ORIGINAL) throw new IllegalStateException("Original video has no playlist");
        return this == P720 ? "/smooth/" : "/smooth/" + id + "/";
    }

    static final class Options {
        final EnumSet<VideoQuality> qualities = EnumSet.of(ORIGINAL);
        final String notice;

        Options(String notice) { this.notice = notice; }

        static Options parse(JSONObject json) {
            JSONArray values = json.optJSONArray("smooth");
            Options options = new Options(null);
            if (values != null) {
                for (int i = 0; i < values.length(); i++) {
                    String id = values.optString(i);
                    for (VideoQuality quality : VideoQuality.values()) {
                        if (quality.id.equals(id)) options.qualities.add(quality);
                    }
                }
            }
            if (options.qualities.size() > 1) return options;
            return new Options("tools-unavailable".equals(json.optString("reason"))
                    ? "电脑端缺少转码组件，请重新安装完整版本" : "电脑端未提供可用的转码画质");
        }

        static Options legacy(int status, boolean playlist) {
            if (status == 200 && playlist) {
                Options options = new Options("电脑端仅支持 720p，更多画质请更新至 1.0.29");
                options.qualities.add(P720);
                return options;
            }
            return new Options(status == 404
                    ? "请更新电脑端至 1.0.29 并重启局域网同步" : failure(status));
        }

        VideoQuality preferred(String saved) {
            for (VideoQuality q : qualities) if (q != ORIGINAL && q.id.equals(saved)) return q;
            if (qualities.contains(P720)) return P720;
            for (VideoQuality q : qualities) if (q != ORIGINAL) return q;
            return ORIGINAL;
        }
    }

    static String failure(int status) {
        switch (status) {
            case 401:
            case 403: return "配对已失效，请重新连接电脑";
            case 404: return "电脑未找到视频或所选画质，请检查电脑端版本";
            case 422: return "电脑无法转换这段视频";
            case 503: return "电脑转码繁忙或组件不可用";
            case 504: return "电脑转码超时，请降低画质";
            default: return "无法读取转码视频，请检查局域网连接";
        }
    }
}
