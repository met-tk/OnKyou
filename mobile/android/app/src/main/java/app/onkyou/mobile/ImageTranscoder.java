package app.onkyou.mobile;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

final class ImageTranscoder {
    static final long MAX_INPUT_IMAGE_BYTES = 128L * 1024 * 1024;
    static final long MAX_COVER_UPLOAD_BYTES = 64L * 1024 * 1024;
    static final long MAX_IMAGE_CACHE_BYTES = 192L * 1024 * 1024;

    static final int THUMB_MAX_DIM = 768;
    static final int LAN_COVER_MAX_DIM = 1024;
    static final int COVER_UPLOAD_MAX_DIM = 1600;
    static final int VIEW_MAX_DIM = 3072;

    static final long DIRECT_VIEW_MAX_BYTES = 10L * 1024 * 1024;
    static final long DIRECT_GIF_MAX_BYTES = 32L * 1024 * 1024;
    static final int DIRECT_VIEW_MAX_DIM = 4096;
    static final long DIRECT_VIEW_MAX_PIXELS = 16_000_000L;
    static final long MAX_DECODED_PIXELS = 20_000_000L;
    static final long LAN_COVER_DIRECT_MAX_BYTES = 1_500_000L;

    private static final int MAX_OOM_RETRIES = 4;

    private ImageTranscoder() {}

    static String detectExtensionFromHeader(byte[] b, int len) {
        if (b == null || len < 12) return null;
        if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) return "jpg";
        if ((b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "png";
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
                && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "webp";
        if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "gif";
        if (b[0] == 'B' && b[1] == 'M') return "bmp";
        if (b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p'
                && b[8] == 'a' && b[9] == 'v' && b[10] == 'i' && (b[11] == 'f' || b[11] == 's')) return "avif";
        return null;
    }

    static String detectExtension(File file) throws IOException {
        byte[] header = new byte[16];
        int total = 0;
        try (FileInputStream in = new FileInputStream(file)) {
            while (total < header.length) {
                int n = in.read(header, total, header.length - total);
                if (n <= 0) break;
                total += n;
            }
        }
        return detectExtensionFromHeader(header, total);
    }

    static boolean shouldTranscode(boolean thumb, String ext, long fileBytes, int width, int height) {
        if (width <= 0 || height <= 0) return false;
        if (thumb) return true;
        long pixels = (long) width * (long) height;
        if ("gif".equals(ext)) {
            return fileBytes > DIRECT_GIF_MAX_BYTES
                    || Math.max(width, height) > DIRECT_VIEW_MAX_DIM
                    || pixels > DIRECT_VIEW_MAX_PIXELS;
        }
        return "bmp".equals(ext)
                || fileBytes > DIRECT_VIEW_MAX_BYTES
                || Math.max(width, height) > DIRECT_VIEW_MAX_DIM
                || pixels > DIRECT_VIEW_MAX_PIXELS;
    }

    static boolean shouldOptimizeLanCoverOrThumb(String ext, long fileBytes, int width, int height) {
        if (width <= 0 || height <= 0) return false;
        return "bmp".equals(ext)
                || fileBytes > LAN_COVER_DIRECT_MAX_BYTES
                || Math.max(width, height) > LAN_COVER_MAX_DIM;
    }

    static int computeSampleSize(int width, int height, int maxDim, long maxDecodedPixels) {
        if (width <= 0 || height <= 0 || maxDim <= 0) return 1;
        int sample = 1;
        while ((width / (sample * 2)) >= maxDim || (height / (sample * 2)) >= maxDim) {
            sample *= 2;
        }
        while (maxDecodedPixels > 0
                && (long) Math.max(1, width / sample) * (long) Math.max(1, height / sample) > maxDecodedPixels
                && (width / (sample * 2)) > 0
                && (height / (sample * 2)) > 0) {
            sample *= 2;
        }
        return sample;
    }

    static int[] scaledDimensions(int width, int height, int maxDim) {
        if (width <= 0 || height <= 0 || maxDim <= 0 || Math.max(width, height) <= maxDim) {
            return new int[]{width, height};
        }
        float ratio = maxDim / (float) Math.max(width, height);
        int tw = Math.max(1, Math.round(width * ratio));
        int th = Math.max(1, Math.round(height * ratio));
        return new int[]{tw, th};
    }

    static int exifRotationDegrees(int orientation) {
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90:
            case ExifInterface.ORIENTATION_TRANSPOSE:
                return 90;
            case ExifInterface.ORIENTATION_ROTATE_180:
                return 180;
            case ExifInterface.ORIENTATION_ROTATE_270:
            case ExifInterface.ORIENTATION_TRANSVERSE:
                return 270;
            default:
                return 0;
        }
    }

    static boolean exifFlipHorizontal(int orientation) {
        return orientation == ExifInterface.ORIENTATION_FLIP_HORIZONTAL
                || orientation == ExifInterface.ORIENTATION_TRANSPOSE
                || orientation == ExifInterface.ORIENTATION_TRANSVERSE;
    }

    static long copyBoundedToFile(InputStream in, File dest, long maxBytes, String tooLargeMessage) throws IOException {
        if (in == null) throw new IOException("无法打开图片内容");
        File dir = dest.getParentFile();
        if (dir != null && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException("无法创建图片缓存目录");
        }
        long total = 0L;
        boolean committed = false;
        try (FileOutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    throw new IOException(tooLargeMessage != null ? tooLargeMessage : "图片体积超出限制");
                }
                out.write(buf, 0, n);
            }
            if (total == 0L) throw new IOException("图片内容为空");
            out.getFD().sync();
            committed = true;
        } finally {
            if (!committed) dest.delete();
        }
        return total;
    }

    static boolean shouldTranscodeFile(File file, boolean thumb) {
        try {
            String ext = detectExtension(file);
            if (ext == null) ext = "jpg";
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
            return shouldTranscode(thumb, ext, file.length(), bounds.outWidth, bounds.outHeight);
        } catch (IOException ignored) {
            return false;
        }
    }

    static File materializeForDisplay(
            File sourceFile,
            File outputDir,
            String baseName,
            String fallbackExt,
            int maxDim,
            int quality,
            boolean forceTranscode,
            boolean isLanCoverOrThumb
    ) throws IOException {
        if (!outputDir.exists() && !outputDir.mkdirs() && !outputDir.isDirectory()) {
            throw new IOException("无法创建图片缓存目录");
        }
        String ext = detectExtension(sourceFile);
        if (ext == null) ext = (fallbackExt != null && !fallbackExt.isEmpty()) ? fallbackExt : "jpg";
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(sourceFile.getAbsolutePath(), bounds);
        boolean needTranscode = forceTranscode
                ? (bounds.outWidth > 0 && bounds.outHeight > 0)
                : isLanCoverOrThumb
                    ? shouldOptimizeLanCoverOrThumb(ext, sourceFile.length(), bounds.outWidth, bounds.outHeight)
                    : shouldTranscode(false, ext, sourceFile.length(), bounds.outWidth, bounds.outHeight);

        if (!needTranscode) {
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                long maxDirect = "gif".equals(ext) ? DIRECT_GIF_MAX_BYTES : DIRECT_VIEW_MAX_BYTES;
                if ("bmp".equals(ext) || sourceFile.length() > maxDirect) {
                    throw new IOException("无法解码超大或不受支持的图片");
                }
            }
            return placeFileAtomic(sourceFile, new File(outputDir, baseName + "." + ext));
        }

        Bitmap decoded = decodeWithOomRetry(sourceFile, bounds.outWidth, bounds.outHeight, maxDim);
        if (decoded == null) {
            boolean exceedsDirect = isLanCoverOrThumb
                    ? shouldOptimizeLanCoverOrThumb(ext, sourceFile.length(), bounds.outWidth, bounds.outHeight)
                    : shouldTranscode(false, ext, sourceFile.length(), bounds.outWidth, bounds.outHeight);
            if (exceedsDirect && !"bmp".equals(ext)) {
                throw new IOException("图片分辨率或体积过大，当前内存不足以解码");
            }
            if ("bmp".equals(ext)) {
                throw new IOException("BMP 大图解码失败，当前内存不足");
            }
            return placeFileAtomic(sourceFile, new File(outputDir, baseName + "." + ext));
        }

        Bitmap oriented = decoded;
        Bitmap scaled = null;
        File tmp = null;
        boolean committed = false;
        try {
            oriented = applyExifOrientation(sourceFile, decoded);
            if (oriented != decoded) {
                decoded.recycle();
                decoded = null;
            }
            int[] target = scaledDimensions(oriented.getWidth(), oriented.getHeight(), maxDim);
            if (target[0] != oriented.getWidth() || target[1] != oriented.getHeight()) {
                try {
                    scaled = Bitmap.createScaledBitmap(oriented, target[0], target[1], true);
                } catch (OutOfMemoryError oom) {
                    throw new IOException("图片缩放时内存不足");
                }
                if (scaled != oriented) {
                    oriented.recycle();
                    oriented = null;
                }
            } else {
                scaled = oriented;
            }

            boolean keepAlphaWebp = !forceTranscode
                    && scaled.hasAlpha()
                    && ("png".equals(ext) || "webp".equals(ext));
            String outExt = keepAlphaWebp ? "webp" : "jpg";
            Bitmap.CompressFormat format = keepAlphaWebp ? webpLossyFormat() : Bitmap.CompressFormat.JPEG;
            File dest = new File(outputDir, baseName + "." + outExt);
            tmp = File.createTempFile("img_", ".tmp", outputDir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                if (!scaled.compress(format, quality, out)) {
                    throw new IOException("无法编码优化图片");
                }
                out.getFD().sync();
            }
            File result = replaceFileAtomic(tmp, dest);
            committed = true;
            return result;
        } finally {
            if (!committed && tmp != null && tmp.exists()) tmp.delete();
            if (scaled != null && !scaled.isRecycled()) scaled.recycle();
            if (oriented != null && oriented != scaled && !oriented.isRecycled()) oriented.recycle();
            if (decoded != null && decoded != oriented && decoded != scaled && !decoded.isRecycled()) decoded.recycle();
        }
    }

    @SuppressWarnings("deprecation")
    private static Bitmap.CompressFormat webpLossyFormat() {
        return Build.VERSION.SDK_INT >= 30
                ? Bitmap.CompressFormat.WEBP_LOSSY
                : Bitmap.CompressFormat.WEBP;
    }

    private static Bitmap decodeWithOomRetry(File sourceFile, int width, int height, int maxDim) {
        int sample = computeSampleSize(width, height, maxDim, MAX_DECODED_PIXELS);
        for (int attempt = 0; attempt <= MAX_OOM_RETRIES; attempt++) {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            try {
                return BitmapFactory.decodeFile(sourceFile.getAbsolutePath(), opts);
            } catch (OutOfMemoryError oom) {
                if (attempt == MAX_OOM_RETRIES) return null;
                sample = Math.min(64, sample * 2);
                System.gc();
            }
        }
        return null;
    }

    private static Bitmap applyExifOrientation(File sourceFile, Bitmap bitmap) {
        try {
            ExifInterface exif = new ExifInterface(sourceFile.getAbsolutePath());
            int orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (orientation == ExifInterface.ORIENTATION_NORMAL || orientation == ExifInterface.ORIENTATION_UNDEFINED) {
                return bitmap;
            }
            Matrix matrix = new Matrix();
            if (orientation == ExifInterface.ORIENTATION_FLIP_VERTICAL) {
                matrix.postScale(1f, -1f);
            } else {
                // Rotate first, then horizontal flip so TRANSPOSE (R(90) then flipX -> (y, x))
                // and TRANSVERSE (R(270) then flipX -> (-y, -x)) match EXIF spec in screen coords.
                int rotation = exifRotationDegrees(orientation);
                if (rotation != 0) {
                    matrix.postRotate(rotation);
                }
                if (exifFlipHorizontal(orientation)) {
                    matrix.postScale(-1f, 1f);
                }
            }
            Bitmap transformed = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            return transformed != null ? transformed : bitmap;
        } catch (Throwable ignored) {
            return bitmap;
        }
    }

    private static File placeFileAtomic(File sourceFile, File dest) throws IOException {
        if (sourceFile.getCanonicalPath().equals(dest.getCanonicalPath())) {
            return dest;
        }
        File dir = dest.getParentFile();
        if (dir != null && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException("无法创建图片缓存目录");
        }
        if (sourceFile.getParentFile() != null
                && sourceFile.getParentFile().getCanonicalPath().equals(dir.getCanonicalPath())
                && sourceFile.getName().endsWith(".tmp")) {
            return replaceFileAtomic(sourceFile, dest);
        }
        File tmp = File.createTempFile("img_", ".tmp", dir);
        boolean committed = false;
        try {
            try (FileInputStream in = new FileInputStream(sourceFile)) {
                copyBoundedToFile(in, tmp, MAX_INPUT_IMAGE_BYTES, "图片体积超出限制");
            }
            File result = replaceFileAtomic(tmp, dest);
            committed = true;
            return result;
        } finally {
            if (!committed && tmp.exists()) tmp.delete();
        }
    }

    private static File replaceFileAtomic(File tmp, File dest) throws IOException {
        if (tmp.renameTo(dest)) return dest;
        if (dest.exists() && dest.length() > 0) {
            tmp.delete();
            return dest;
        }
        if (dest.exists() && !dest.delete()) {
            tmp.delete();
            throw new IOException("无法替换目标图片");
        }
        if (!tmp.renameTo(dest)) {
            tmp.delete();
            throw new IOException("无法保存图片缓存");
        }
        return dest;
    }
}
