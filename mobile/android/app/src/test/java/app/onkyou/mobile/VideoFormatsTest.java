package app.onkyou.mobile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import org.junit.Test;
import static org.junit.Assert.*;

public class VideoFormatsTest {
    @Test public void indexedContainersOnly() {
        assertEquals("video/x-msvideo", VideoFormats.mimeType(".avi"));
        for (String extension : new String[]{".ts", ".mts", ".m2t", ".m2ts"}) {
            assertEquals("video/mp2t", VideoFormats.mimeType(extension));
        }
        for (String extension : new String[]{"", ".m3u8", ".mpd", ".url", ".m3u", ".asx"}) {
            assertNull(VideoFormats.mimeType(extension));
        }
    }

    @Test public void transportStreamsNeedThreeSyncBytesAndABoundedRead() throws IOException {
        for (int step : new int[]{188, 192, 204}) {
            byte[] data = new byte[4096];
            int start = step == 192 ? 4 : 0;
            data[start] = data[start + step] = 0x47;
            assertFalse(VideoFormats.isTransportStream(new ByteArrayInputStream(data)));
            data[start + step * 2] = 0x47;
            ByteArrayInputStream input = new ByteArrayInputStream(data) {
                @Override public int read(byte[] bytes, int offset, int length) {
                    return super.read(bytes, offset, Math.min(length, 17));
                }
            };
            assertTrue(VideoFormats.isTransportStream(input));
            assertEquals(data.length - 409, input.available());
        }
        assertFalse(VideoFormats.isTransportStream(new ByteArrayInputStream(new byte[9])));
        assertFalse(VideoFormats.isTransportStream(null));
    }
}
