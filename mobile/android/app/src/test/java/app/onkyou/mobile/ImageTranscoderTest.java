package app.onkyou.mobile;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

public class ImageTranscoderTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();

    @Test public void detectsSupportedImageHeaders() {
        byte[] jpg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 0, 0, 0, 0, 0, 0, 0};
        byte[] png = new byte[]{(byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10, 0, 0, 0, 0};
        byte[] webp = "RIFF0000WEBP".getBytes(StandardCharsets.US_ASCII);
        byte[] gif = "GIF89a000000".getBytes(StandardCharsets.US_ASCII);
        byte[] bmp = "BM0000000000".getBytes(StandardCharsets.US_ASCII);
        byte[] avif = new byte[]{0, 0, 0, 24, 'f', 't', 'y', 'p', 'a', 'v', 'i', 'f'};

        assertEquals("jpg", ImageTranscoder.detectExtensionFromHeader(jpg, jpg.length));
        assertEquals("png", ImageTranscoder.detectExtensionFromHeader(png, png.length));
        assertEquals("webp", ImageTranscoder.detectExtensionFromHeader(webp, webp.length));
        assertEquals("gif", ImageTranscoder.detectExtensionFromHeader(gif, gif.length));
        assertEquals("bmp", ImageTranscoder.detectExtensionFromHeader(bmp, bmp.length));
        assertEquals("avif", ImageTranscoder.detectExtensionFromHeader(avif, avif.length));
        assertNull(ImageTranscoder.detectExtensionFromHeader(new byte[4], 4));
        assertNull(ImageTranscoder.detectExtensionFromHeader("NOT_AN_IMAGE".getBytes(StandardCharsets.US_ASCII), 12));
    }

    @Test public void transcodePolicyProtectsLargeImagesAndKeepsNormalOriginals() {
        long mb = 1024L * 1024L;
        assertFalse(ImageTranscoder.shouldTranscode(false, "jpg", 2 * mb, 1920, 1080));
        assertFalse(ImageTranscoder.shouldTranscode(false, "png", 8 * mb, 2560, 1440));
        assertTrue(ImageTranscoder.shouldTranscode(false, "png", 18 * mb, 2560, 1440));
        assertTrue(ImageTranscoder.shouldTranscode(false, "jpg", 3 * mb, 5000, 3000));
        assertTrue(ImageTranscoder.shouldTranscode(false, "png", 4 * mb, 4096, 4096)); // 16.7M pixels
        assertTrue(ImageTranscoder.shouldTranscode(false, "bmp", 1 * mb, 800, 600));
        assertFalse(ImageTranscoder.shouldTranscode(false, "gif", 20 * mb, 1080, 1080));
        assertTrue(ImageTranscoder.shouldTranscode(false, "gif", 40 * mb, 1080, 1080));
        assertFalse(ImageTranscoder.shouldTranscode(false, "avif", 20 * mb, 0, 0));
        assertTrue(ImageTranscoder.shouldTranscode(true, "jpg", 100_000L, 1200, 1200));

        assertFalse(ImageTranscoder.shouldOptimizeLanCoverOrThumb("jpg", 250_000L, 768, 768));
        assertTrue(ImageTranscoder.shouldOptimizeLanCoverOrThumb("png", 2 * mb, 900, 900));
        assertTrue(ImageTranscoder.shouldOptimizeLanCoverOrThumb("jpg", 500_000L, 2048, 1536));
        assertTrue(ImageTranscoder.shouldOptimizeLanCoverOrThumb("bmp", 200_000L, 640, 480));
    }

    @Test public void sampleSizeAndScaledDimensionsStayWithinBudget() {
        assertEquals(1, ImageTranscoder.computeSampleSize(600, 400, 3072, 20_000_000L));
        assertEquals(1, ImageTranscoder.computeSampleSize(600, 400, 0, 20_000_000L));
        assertEquals(2, ImageTranscoder.computeSampleSize(8000, 6000, 3072, 20_000_000L));
        assertEquals(4, ImageTranscoder.computeSampleSize(12000, 12000, 3072, 20_000_000L));

        assertArrayEquals(new int[]{800, 600}, ImageTranscoder.scaledDimensions(800, 600, 1024));
        assertArrayEquals(new int[]{3072, 1536}, ImageTranscoder.scaledDimensions(6144, 3072, 3072));
        assertArrayEquals(new int[]{512, 1024}, ImageTranscoder.scaledDimensions(2000, 4000, 1024));

        // EXIF orientations: ROTATE_90(6), ROTATE_180(3), ROTATE_270(8),
        // FLIP_H(2), TRANSPOSE(5), TRANSVERSE(7)
        assertEquals(0, ImageTranscoder.exifRotationDegrees(1));
        assertEquals(90, ImageTranscoder.exifRotationDegrees(6));
        assertEquals(180, ImageTranscoder.exifRotationDegrees(3));
        assertEquals(270, ImageTranscoder.exifRotationDegrees(8));
        assertEquals(90, ImageTranscoder.exifRotationDegrees(5));
        assertEquals(270, ImageTranscoder.exifRotationDegrees(7));
        assertFalse(ImageTranscoder.exifFlipHorizontal(1));
        assertTrue(ImageTranscoder.exifFlipHorizontal(2));
        assertTrue(ImageTranscoder.exifFlipHorizontal(5));
        assertTrue(ImageTranscoder.exifFlipHorizontal(7));
        assertFalse(ImageTranscoder.exifFlipHorizontal(6));
    }

    @Test public void copyBoundedToFileStreamsAndEnforcesLimits() throws IOException {
        File ok = temp.newFile("ok.bin");
        byte[] payload = new byte[100_000];
        assertEquals(payload.length, ImageTranscoder.copyBoundedToFile(new ByteArrayInputStream(payload), ok, 200_000L, "too big"));
        assertEquals(payload.length, ok.length());

        File empty = new File(temp.getRoot(), "empty.bin");
        try {
            ImageTranscoder.copyBoundedToFile(new ByteArrayInputStream(new byte[0]), empty, 1024L, "too big");
            fail("Expected empty stream rejection");
        } catch (IOException expected) {
            assertFalse(empty.exists());
        }

        File oversized = new File(temp.getRoot(), "oversized.bin");
        try {
            ImageTranscoder.copyBoundedToFile(new ByteArrayInputStream(new byte[2048]), oversized, 1024L, "too big");
            fail("Expected oversized stream rejection");
        } catch (IOException expected) {
            assertEquals("too big", expected.getMessage());
            assertFalse(oversized.exists());
        }
    }
}
