package app.onkyou.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class LanPowerPathTest {
    @Test public void acceptsValidPowerApiPathsOnly() {
        assertTrue(LanClient.validPath("/v1/power/status"));
        assertTrue(LanClient.validPath("/v1/power/shutdown"));
        assertTrue(LanClient.validPath("/v1/power/cancel"));

        assertFalse(LanClient.validPath("/v1/power"));
        assertFalse(LanClient.validPath("/v1/power/"));
        assertFalse(LanClient.validPath("/v1/power/reboot"));
        assertFalse(LanClient.validPath("/v1/power/shutdown?delay=0"));
        assertFalse(LanClient.validPath("/v1/power/shutdown/../library"));
        assertFalse(LanClient.validPath("/v1/power/status/extra"));
        assertFalse(LanClient.validPath(null));
    }

    @Test public void acceptsValidMediaStreamPathsOnly() {
        assertTrue(LanClient.validMediaStreamPath("/v1/works/abc123/tracks/def456"));
        assertTrue(LanClient.validMediaStreamPath("/v1/works/abc123/videos/def456"));

        assertFalse(LanClient.validMediaStreamPath("/v1/library"));
        assertFalse(LanClient.validMediaStreamPath("/v1/power/shutdown"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/tracks/def456/subtitles"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/cover"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/images/def456"));
        assertFalse(LanClient.validMediaStreamPath(null));
    }
}
