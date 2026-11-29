package app.otoha.mobile;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.activity.result.ActivityResult;
import androidx.annotation.OptIn;
import androidx.core.content.ContextCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import okhttp3.Response;

@CapacitorPlugin(name = "OtohaMobile")
@OptIn(markerClass = UnstableApi.class)
public final class OtohaMobilePlugin extends Plugin {
    private static final String CREATOR_URL = "https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0";
    private static final long MAX_IMAGE_BYTES = 16_000_000L;
    private static final long MAX_IMAGE_CACHE_BYTES = 128_000_000L;
    private static final long REDISCOVER_COOLDOWN_MS = 5_000L;
    private final ExecutorService io = Executors.newFixedThreadPool(4);
    private final Object coverCacheLock = new Object();
    private final Object rediscoverLock = new Object();
    private long lastRediscoverAttemptMs = -REDISCOVER_COOLDOWN_MS;
    private long pairingEpoch = 0L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ListenableFuture<MediaController> controllerFuture;
    private MediaController controller;
    private LanClient activeClient;
    private String activeClientKey;
    private final Player.Listener playerListener = new Player.Listener() {
        @Override public void onEvents(Player player, Player.Events events) { emitPlayback(); }
    };
    private final Runnable playbackTick = new Runnable() {
        @Override public void run() {
            boolean active = controller != null && controller.isPlaying();
            if (active || !"off".equals(PlaybackService.getSleepMode())) emitPlayback();
            handler.postDelayed(this, active ? 250 : 1000);
        }
    };

    @Override public void load() {
        PlaybackService.setSleepListener(this::emitPlayback);
        handler.postDelayed(playbackTick, 1000);
    }

    @Override protected void handleOnDestroy() {
        PlaybackService.setSleepListener(null);
        handler.removeCallbacks(playbackTick);
        releaseController();
        io.shutdown();
        super.handleOnDestroy();
    }

    @PluginMethod public void setSystemBarBackground(PluginCall call) {
        String color = call.getString("color");
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) {
            call.reject("Invalid system bar color"); return;
        }
        handler.post(() -> {
            ((MainActivity) getActivity()).setSystemBarBackground(Color.parseColor(color));
            call.resolve();
        });
    }

    @PluginMethod public void scan(PluginCall call) {
        try {
            ScanOptions options = new ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("扫描电脑端的配对二维码")
                    .setBeepEnabled(false);
            startActivityForResult(call, options.createScanIntent(getActivity()), "onScanResult");
        } catch (Exception failure) {
            call.reject("无法启动扫码，请检查相机是否可用；也可以粘贴配对内容。", failure);
        }
    }

    @ActivityCallback private void onScanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ScanIntentResult scanned = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        if (scanned.getContents() != null) {
            call.resolve(new JSObject().put("value", scanned.getContents()));
        } else if (scanned.getOriginalIntent() != null &&
                scanned.getOriginalIntent().getBooleanExtra(Intents.Scan.MISSING_CAMERA_PERMISSION, false)) {
            call.reject("相机权限未开启。请在系统设置中允许音羽使用相机，或粘贴配对内容。");
        } else {
            call.reject("cancelled");
        }
    }

    @PluginMethod public void pair(PluginCall call) {
        String qr = call.getString("qr");
        String suppliedName = call.getString("deviceName", "Android 音羽");
        final String deviceName = suppliedName.length() > 64 ? suppliedName.substring(0, 64) : suppliedName;
        if (qr == null) { call.reject("请扫描电脑上的配对二维码"); return; }
        io.execute(() -> {
            try {
                JSONObject pairing = LanClient.parseQr(qr);
                String response = new LanClient(pairing).pair(pairing.getString("code"), deviceName);
                JSONObject result = new JSONObject(response);
                String token = result.getString("token");
                String deviceId = result.getString("deviceId");
                if (token.length() < 24 || deviceId.length() < 8) throw new IOException("电脑返回的授权内容无效");
                pairing.remove("code");
                pairing.put("token", token).put("deviceId", deviceId);
                synchronized (this) {
                    pairingEpoch++;
                    activeClient = null;
                    activeClientKey = null;
                    new PairingStore(getContext()).save(pairing);
                }
                handler.post(() -> {
                    releaseController();
                    getContext().stopService(new Intent(getContext(), PlaybackService.class));
                    call.resolve(publicPairing(pairing));
                });
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void getPairing(PluginCall call) {
        JSONObject pairing = new PairingStore(getContext()).load();
        call.resolve(new JSObject().put("pairing", pairing == null ? JSONObject.NULL : publicPairing(pairing)));
    }

    @PluginMethod public void disconnect(PluginCall call) {
        handler.post(() -> {
            PlaybackService.clearSleep();
            if (controller != null) { controller.stop(); controller.clearMediaItems(); }
            releaseController();
            getContext().stopService(new Intent(getContext(), PlaybackService.class));
            synchronized (this) {
                pairingEpoch++;
                activeClient = null;
                activeClientKey = null;
                new PairingStore(getContext()).clear();
            }
            call.resolve();
        });
    }

    @PluginMethod public void minimize(PluginCall call) {
        handler.post(() -> {
            getActivity().moveTaskToBack(true);
            call.resolve();
        });
    }

    @PluginMethod public void openCreatorProfile(PluginCall call) {
        handler.post(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(CREATOR_URL));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
                call.resolve();
            } catch (Exception failure) {
                call.reject("无法打开外部浏览器：" + failure.getMessage());
            }
        });
    }

    @PluginMethod public void request(PluginCall call) {
        String path = call.getString("path");
        if (!LanClient.validPath(path)) { call.reject("无效的音声库地址"); return; }
        io.execute(() -> {
            try (Response response = executeGetWithReconnect(path)) {
                if (response.body() == null) throw new IOException("电脑没有返回内容");
                call.resolve(new JSObject().put("data", new JSONObject(response.body().string())));
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void image(PluginCall call) {
        String path = call.getString("path");
        String revision = call.getString("revision", "0");
        if (!LanClient.validPath(path) || !path.matches(".*/(?:cover|images/[A-Za-z0-9_-]+(?:/thumb)?)$")) { call.reject("无效的图片地址"); return; }
        if (revision.length() > 128) { call.reject("无效的音声库版本"); return; }
        io.execute(() -> {
            try {
                call.resolve(new JSObject().put("fileUri", Uri.fromFile(cacheImage(path, revision)).toString()));
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void play(PluginCall call) {
        JSArray tracks = call.getArray("tracks");
        Integer selected = call.getInt("index");
        if (tracks == null || tracks.length() == 0 || tracks.length() > 1000 || selected == null || selected < 0 || selected >= tracks.length()) {
            call.reject("播放队列无效"); return;
        }
        io.execute(() -> {
            try {
                LanClient client = pairedClient();
                JSONObject first = tracks.getJSONObject(selected);
                String coverPath = first.optString("coverPath", "");
                Uri artwork = null;
                if (LanClient.validPath(coverPath) && coverPath.endsWith("/cover")) {
                    try { artwork = Uri.fromFile(cacheImage(coverPath, call.getString("revision", "0"))); }
                    catch (Exception ignored) { /* Playback must work without artwork. */ }
                }
                List<MediaItem> items = new ArrayList<>();
                for (int index = 0; index < tracks.length(); index++) {
                    JSONObject track = tracks.getJSONObject(index);
                    String workId = track.getString("workId");
                    String entryId = track.getString("entryId");
                    String path = track.getString("path");
                    if (!path.equals("/v1/works/" + workId + "/tracks/" + entryId) || !LanClient.validPath(path)) throw new IllegalArgumentException("播放地址无效");
                    MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                            .setTitle(track.optString("title", "音轨"))
                            .setArtist(track.optString("artist", "音羽"));
                    if (artwork != null) metadata.setArtworkUri(artwork);
                    items.add(new MediaItem.Builder()
                            .setMediaId(workId + ":" + entryId)
                            .setUri(client.url(path))
                            .setMediaMetadata(metadata.build())
                            .build());
                }
                long saved = getContext().getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE)
                        .getLong("position:" + items.get(selected).mediaId, 0);
                Long position = call.getLong("positionMs");
                long start = position == null ? saved : Math.max(0, position);
                getContext().getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE).edit()
                        .putString("coverPath", coverPath).apply();
                withController(call, media -> {
                    media.setMediaItems(items, selected, start);
                    media.prepare();
                    media.play();
                    call.resolve();
                    emitPlayback();
                });
            } catch (Exception failure) { call.reject(failure.getMessage()); }
        });
    }

    @PluginMethod public void openVideo(PluginCall call) {
        String path = call.getString("path");
        if (path == null || !path.matches("/v1/works/[A-Za-z0-9_-]+/videos/[A-Za-z0-9_-]+")) {
            call.reject("视频地址无效"); return;
        }
        if (new PairingStore(getContext()).load() == null) { call.reject("请先与电脑配对"); return; }
        String title = call.getString("title", "视频");
        if (title.length() > 200) title = title.substring(0, 200);
        final String videoTitle = title;
        handler.post(() -> {
            try {
                if (controller != null) controller.pause();
                Intent intent = new Intent(getContext(), VideoActivity.class);
                intent.putExtra(VideoActivity.EXTRA_PATH, path);
                intent.putExtra(VideoActivity.EXTRA_TITLE, videoTitle);
                getActivity().startActivity(intent);
                call.resolve();
            } catch (Exception failure) { call.reject("无法打开视频播放器：" + failure.getMessage()); }
        });
    }

    @PluginMethod public void control(PluginCall call) {
        String action = call.getString("action", "");
        Double value = call.getDouble("value");
        withController(call, media -> {
            switch (action) {
                case "play": media.play(); break;
                case "pause": media.pause(); break;
                case "next": media.seekToNextMediaItem(); break;
                case "previous": media.seekToPreviousMediaItem(); break;
                case "seek": if (value != null && Double.isFinite(value)) media.seekTo(Math.max(0, value.longValue())); break;
                case "speed": if (value != null && value >= .5 && value <= 3) media.setPlaybackSpeed(value.floatValue()); break;
                case "repeat":
                    if (value == null || !Double.isFinite(value) || value < 0 || value > 2 || value % 1 != 0) {
                        call.reject("无效的播放模式"); return;
                    }
                    media.setRepeatMode(value.intValue());
                    getContext().getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE).edit()
                            .putInt("repeatMode", value.intValue()).apply();
                    break;
                case "retry": media.prepare(); media.play(); break;
                default: call.reject("未知的播放操作"); return;
            }
            call.resolve(); emitPlayback();
        });
    }

    @PluginMethod public void getPlayback(PluginCall call) {
        if (new PairingStore(getContext()).load() == null) { call.resolve(emptyPlayback()); return; }
        withController(call, media -> call.resolve(playbackState(media)));
    }

    @PluginMethod public void setSleep(PluginCall call) {
        String mode = call.getString("mode", "off");
        Integer minutes = call.getInt("minutes", 0);
        if (!"off".equals(mode) && !"timer".equals(mode) && !"track".equals(mode)) {
            call.reject("未知的睡眠定时模式"); return;
        }
        int safeMinutes = minutes == null ? 0 : minutes;
        if ("timer".equals(mode) && (safeMinutes < 1 || safeMinutes > 240)) {
            call.reject("定时时长需在 1 到 240 分钟之间"); return;
        }
        handler.post(() -> {
            PlaybackService.setSleep(mode, safeMinutes);
            notifyListeners("playback", controller != null ? playbackState(controller) : emptyPlayback());
            call.resolve();
        });
    }

    private synchronized void resetActiveClient() {
        activeClient = null;
        activeClientKey = null;
    }

    private synchronized LanClient pairedClient() throws Exception {
        JSONObject pairing = new PairingStore(getContext()).load();
        if (pairing == null) throw new IllegalStateException("请先与电脑配对");
        String key = pairing.getString("host") + ":" + pairing.getInt("port") + ":" + pairing.getString("fingerprint") + ":" + pairing.getString("token");
        if (activeClient == null || !key.equals(activeClientKey)) {
            activeClient = new LanClient(pairing);
            activeClientKey = key;
        }
        return activeClient;
    }

    private Response executeGetWithReconnect(String path) throws Exception {
        final LanClient client;
        final long requestEpoch;
        synchronized (this) {
            client = pairedClient();
            requestEpoch = pairingEpoch;
        }
        try {
            return client.get(path);
        } catch (LanClient.HttpStatusException statusFailure) {
            throw statusFailure;
        } catch (IOException networkFailure) {
            if (tryRediscoverComputer(client, requestEpoch)) {
                return pairedClient().get(path);
            }
            throw networkFailure;
        }
    }

    private boolean tryRediscoverComputer(LanClient failedClient, long requestEpoch) {
        synchronized (rediscoverLock) {
            final LanClient current;
            final boolean epochChanged;
            synchronized (this) {
                current = activeClient;
                epochChanged = pairingEpoch != requestEpoch;
            }
            if (epochChanged) return false;
            if (current != null && current != failedClient) return true;
            long now = SystemClock.elapsedRealtime();
            if (now - lastRediscoverAttemptMs < REDISCOVER_COOLDOWN_MS) return false;
            lastRediscoverAttemptMs = now;
            try {
                PairingStore store = new PairingStore(getContext());
                JSONObject pairing = store.load();
                if (pairing == null) return false;
                String fingerprint = pairing.optString("fingerprint", "");
                LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
                if (found == null) return false;
                JSONObject candidatePairing = new JSONObject(pairing.toString());
                candidatePairing.put("host", found.host);
                candidatePairing.put("port", found.port);
                LanClient probe = new LanClient(candidatePairing);
                try (Response verification = probe.get("/v1/library")) {
                    if (!verification.isSuccessful()) return false;
                }
                synchronized (this) {
                    if (pairingEpoch != requestEpoch || activeClient != failedClient) {
                        return false;
                    }
                    store.save(candidatePairing);
                    activeClient = probe;
                    activeClientKey = candidatePairing.getString("host") + ":" + candidatePairing.getInt("port") + ":" + fingerprint + ":" + candidatePairing.getString("token");
                }
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    private void withController(PluginCall call, ControllerAction action) {
        handler.post(() -> {
            if (new PairingStore(getContext()).load() == null) { call.reject("请先与电脑配对"); return; }
            if (controller != null) { action.accept(controller); return; }
            if (controllerFuture == null) {
                SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
                controllerFuture = new MediaController.Builder(getContext(), token).buildAsync();
            }
            ListenableFuture<MediaController> future = controllerFuture;
            future.addListener(() -> {
                try {
                    controller = future.get();
                    controller.removeListener(playerListener);
                    controller.addListener(playerListener);
                    action.accept(controller);
                } catch (Exception failure) { call.reject("播放器无法启动：" + failure.getMessage()); }
            }, ContextCompat.getMainExecutor(getContext()));
        });
    }

    private void releaseController() {
        if (Looper.myLooper() != Looper.getMainLooper()) { handler.post(this::releaseController); return; }
        if (controller != null) { controller.removeListener(playerListener); controller = null; }
        if (controllerFuture != null) { MediaController.releaseFuture(controllerFuture); controllerFuture = null; }
    }

    private void emitPlayback() {
        if (Looper.myLooper() != Looper.getMainLooper()) { handler.post(this::emitPlayback); return; }
        if (controller != null) notifyListeners("playback", playbackState(controller));
        else if (!"off".equals(PlaybackService.getSleepMode())) notifyListeners("playback", emptyPlayback());
    }

    private JSObject playbackState(MediaController media) {
        MediaItem item = media.getCurrentMediaItem();
        String[] ids = item == null ? new String[0] : item.mediaId.split(":", 2);
        return new JSObject()
                .put("workId", ids.length == 2 ? ids[0] : JSONObject.NULL)
                .put("entryId", ids.length == 2 ? ids[1] : JSONObject.NULL)
                .put("title", item == null || item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString())
                .put("artist", item == null || item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString())
                .put("coverPath", getContext().getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE).getString("coverPath", null))
                .put("playing", media.isPlaying())
                .put("error", media.getPlayerError() == null ? JSONObject.NULL : "播放中断。请确认电脑仍在运行、手机连接同一 Wi-Fi，然后重试。")
                .put("positionMs", Math.max(0, media.getCurrentPosition()))
                .put("durationMs", Math.max(0, media.getDuration()))
                .put("index", Math.max(0, media.getCurrentMediaItemIndex()))
                .put("repeatMode", media.getRepeatMode())
                .put("count", media.getMediaItemCount())
                .put("sleepMode", PlaybackService.getSleepMode())
                .put("sleepRemainingMs", PlaybackService.getSleepRemainingMs());
    }

    private JSObject emptyPlayback() {
        return new JSObject().put("workId", JSONObject.NULL).put("entryId", JSONObject.NULL).put("title", "")
                .put("artist", "").put("coverPath", JSONObject.NULL).put("playing", false)
                .put("error", JSONObject.NULL)
                .put("positionMs", 0).put("durationMs", 0).put("index", 0).put("count", 0)
                .put("sleepMode", PlaybackService.getSleepMode())
                .put("sleepRemainingMs", PlaybackService.getSleepRemainingMs())
                .put("repeatMode", getContext().getSharedPreferences("otoha_mobile_progress", Context.MODE_PRIVATE)
                        .getInt("repeatMode", Player.REPEAT_MODE_OFF));
    }

    private JSObject publicPairing(JSONObject pairing) {
        return new JSObject().put("host", pairing.optString("host"))
                .put("port", pairing.optInt("port"))
                .put("deviceId", pairing.optString("deviceId"));
    }

    private interface ControllerAction { void accept(MediaController controller); }

    private File cacheImage(String path, String revision) throws Exception {
        JSONObject pairing = new PairingStore(getContext()).load();
        if (pairing == null) throw new IllegalStateException("请先与电脑配对");
        if (revision.length() > 128 || !LanClient.validPath(path) || !path.matches(".*/(?:cover|images/[A-Za-z0-9_-]+(?:/thumb)?)$")) throw new IllegalArgumentException("无效的图片地址");
        byte[] digest = MessageDigest.getInstance("SHA-256").digest((pairing.getString("fingerprint") + ":" + revision + ":" + path).getBytes(StandardCharsets.UTF_8));
        StringBuilder name = new StringBuilder();
        for (byte value : digest) name.append(String.format("%02x", value & 0xff));
        File directory = new File(getContext().getCacheDir(), "otoha-covers");
        if (!directory.exists() && !directory.mkdirs()) throw new IOException("无法缓存封面");
        File[] cached = directory.listFiles((dir, fileName) -> fileName.startsWith(name + ".") && fileName.matches("[0-9a-f]{64}\\.(?:jpg|png|webp|gif|bmp|avif)"));
        File image = cached != null && cached.length > 0 ? cached[0] : null;
        if (image == null || image.length() == 0) {
            try (Response response = executeGetWithReconnect(path)) {
                if (response.body() == null) throw new IOException("图片内容为空");
                long size = response.body().contentLength();
                if (size > MAX_IMAGE_BYTES) throw new IOException("图片过大");
                String type = response.header("Content-Type", "").split(";")[0].trim().toLowerCase();
                if (!type.matches("image/(?:jpeg|png|webp|gif|bmp|avif)")) throw new IOException("不支持的图片类型");
                String extension = type.equals("image/jpeg") ? "jpg" : type.substring("image/".length());
                image = new File(directory, name + "." + extension);
                File temporary = File.createTempFile(name.toString(), ".tmp", directory);
                try (InputStream input = response.body().byteStream(); FileOutputStream output = new FileOutputStream(temporary)) {
                    byte[] chunk = new byte[32 * 1024];
                    long readSize = 0;
                    int count;
                    while ((count = input.read(chunk)) != -1) {
                        readSize += count;
                        if (readSize > MAX_IMAGE_BYTES) throw new IOException("图片过大");
                        output.write(chunk, 0, count);
                    }
                    if (readSize == 0) throw new IOException("图片内容为空");
                } catch (Exception failure) {
                    temporary.delete();
                    throw failure;
                }
                if (!temporary.renameTo(image)) { temporary.delete(); throw new IOException("无法保存封面缓存"); }
            }
        }
        synchronized (coverCacheLock) {
            image.setLastModified(System.currentTimeMillis());
            trimCovers(directory);
        }
        return image;
    }

    private void trimCovers(File directory) {
        File[] files = directory.listFiles((dir, name) -> name.matches("[0-9a-f]{64}\\.(?:jpg|png|webp|gif|bmp|avif)"));
        if (files == null) return;
        long total = 0;
        for (File file : files) total += file.length();
        long[][] order = new long[files.length][2];
        for (int i = 0; i < files.length; i++) {
            order[i][0] = i;
            order[i][1] = files[i].lastModified();
        }
        Arrays.sort(order, Comparator.comparingLong(item -> item[1]));
        for (long[] entry : order) {
            if (total <= MAX_IMAGE_CACHE_BYTES) break;
            File file = files[(int) entry[0]];
            long size = file.length();
            if (file.delete()) total -= size;
        }
    }
}
