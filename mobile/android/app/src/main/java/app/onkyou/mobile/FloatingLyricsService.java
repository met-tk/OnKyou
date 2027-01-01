package app.onkyou.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.TextPaint;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.HorizontalScrollView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.appcompat.widget.AppCompatTextView;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

import okhttp3.Response;

@OptIn(markerClass = UnstableApi.class)
public final class FloatingLyricsService extends Service {
    interface StateListener {
        void onFloatingLyricsStateChanged();
    }

    static final String PREFS_NAME = "onkyou_floating_lyrics";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_LOCKED = "locked";
    private static final String KEY_FONT_SIZE = "fontSizeSp";
    private static final String KEY_THEME = "themeId";
    private static final String KEY_COMPACT_CONTEXT = "compactContext";
    private static final String KEY_POS_X = "posX";
    private static final String KEY_POS_Y = "posY";

    private static final String DEFAULT_THEME = "dark-pink";

    private static final class ThemePalette {
        final int primary;
        final int secondary;
        final int context;
        final int accent;
        final int iconNormal;
        final int stroke;
        final int shadow;
        final int panelBg;
        final int panelBorder;
        final int btnBg;
        final int divider;

        ThemePalette(
                int primary, int secondary, int context, int accent, int iconNormal,
                int stroke, int shadow, int panelBg, int panelBorder, int btnBg, int divider
        ) {
            this.primary = primary;
            this.secondary = secondary;
            this.context = context;
            this.accent = accent;
            this.iconNormal = iconNormal;
            this.stroke = stroke;
            this.shadow = shadow;
            this.panelBg = panelBg;
            this.panelBorder = panelBorder;
            this.btnBg = btnBg;
            this.divider = divider;
        }
    }

    private static final ThemePalette THEME_DARK_PINK = new ThemePalette(
            0xFFE6B8CE, 0xFFF7EDF3, 0xFFC3B1BE, 0xFFE6B8CE, 0xFFF7EDF3,
            0xEB130F16, 0xB809050A, 0xD41D1720, 0x66806479, 0x382C2230, 0x44806479
    );
    private static final ThemePalette THEME_NIGHT_BLUE = new ThemePalette(
            0xFFB1CDE7, 0xFFF0F5FB, 0xFFBACBDD, 0xFFB1CDE7, 0xFFF0F5FB,
            0xEB0C1420, 0xB8070C17, 0xD4131D2D, 0x66708CA8, 0x38233449, 0x44708CA8
    );
    private static final ThemePalette THEME_INK_GREEN = new ThemePalette(
            0xFFBADDC5, 0xFFEEF5EF, 0xFFB6CAB9, 0xFFBADDC5, 0xFFEEF5EF,
            0xEB0C1512, 0xB8050C07, 0xD4111D19, 0x66719278, 0x3820342B, 0x44719278
    );
    private static final ThemePalette THEME_LIGHT_PINK = new ThemePalette(
            0xFF925575, 0xFF352A34, 0xFF655262, 0xFF925575, 0xFF352A34,
            0xEBFFFAFB, 0x444B3043, 0xE8FFFAFB, 0x88B78DA4, 0x24925575, 0x40B78DA4
    );
    private static final ThemePalette THEME_MIST_BLUE = new ThemePalette(
            0xFF517690, 0xFF253847, 0xFF506775, 0xFF517690, 0xFF253847,
            0xEBFBFDFE, 0x44334A5B, 0xE8FBFDFE, 0x888BAABE, 0x24517690, 0x408BAABE
    );
    private static final ThemePalette THEME_WARM_CREAM = new ThemePalette(
            0xFF716448, 0xFF38372D, 0xFF625F4F, 0xFF716448, 0xFF38372D,
            0xEBFDFBF5, 0x4449432F, 0xE8FDFBF5, 0x88A89D7E, 0x24716448, 0x40A89D7E
    );

    private static String normalizeThemeId(@Nullable String raw) {
        if ("night-blue".equals(raw) || "dark-blue".equals(raw)) return "night-blue";
        if ("ink-green".equals(raw) || "dark-green".equals(raw)) return "ink-green";
        if ("light-pink".equals(raw)) return "light-pink";
        if ("mist-blue".equals(raw) || "light-blue".equals(raw)) return "mist-blue";
        if ("warm-cream".equals(raw) || "light-ivory".equals(raw)) return "warm-cream";
        return DEFAULT_THEME;
    }

    private static ThemePalette paletteForTheme(@Nullable String themeId) {
        String normalized = normalizeThemeId(themeId);
        switch (normalized) {
            case "night-blue": return THEME_NIGHT_BLUE;
            case "ink-green": return THEME_INK_GREEN;
            case "light-pink": return THEME_LIGHT_PINK;
            case "mist-blue": return THEME_MIST_BLUE;
            case "warm-cream": return THEME_WARM_CREAM;
            default: return THEME_DARK_PINK;
        }
    }

    private static final String ACTION_START = "app.onkyou.mobile.floating.START";
    private static final String ACTION_STOP = "app.onkyou.mobile.floating.STOP";
    private static final String ACTION_SET_LOCKED = "app.onkyou.mobile.floating.SET_LOCKED";
    private static final String ACTION_TOGGLE_LOCK = "app.onkyou.mobile.floating.TOGGLE_LOCK";
    private static final String ACTION_RELOAD_SUBTITLE = "app.onkyou.mobile.floating.RELOAD_SUBTITLE";
    private static final String EXTRA_LOCKED = "locked";

    private static final String CHANNEL_ID = "onkyou_floating_lyrics";
    private static final int NOTIFICATION_ID = 4102;
    private static final long TICK_INTERVAL_MS = 85L;
    private static final long TOOLBAR_AUTO_HIDE_MS = 6000L;

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    static final String LIVE_ASR_SUBTITLE_ID = "__onkyou_live_asr__";
    private static final int MAX_LIVE_OVERRIDE_CUES = 20_000;
    private static volatile FloatingLyricsService runningInstance;
    private static volatile StateListener stateListener;
    private static final Object OVERRIDE_LOCK = new Object();
    private static String overrideWorkId;
    private static String overrideTrackId;
    private static String overrideSubtitleId;
    private static boolean overrideIsLive;
    private static List<Cue> overrideLiveCues = Collections.emptyList();

    static void setStateListener(@Nullable StateListener listener) {
        stateListener = listener;
    }

    static boolean isRunning() {
        FloatingLyricsService instance = runningInstance;
        return instance != null && !instance.destroyed;
    }

    static boolean isEnabled(Context context) {
        return prefs(context).getBoolean(KEY_ENABLED, false);
    }

    static boolean isLocked(Context context) {
        return prefs(context).getBoolean(KEY_LOCKED, false);
    }

    static String getCompactContext(Context context) {
        String value = prefs(context).getString(KEY_COMPACT_CONTEXT, "next");
        return "prev".equals(value) ? "prev" : "next";
    }

    static void setCompactContext(Context context, @Nullable String value) {
        String normalized = "prev".equals(value) ? "prev" : "next";
        prefs(context).edit().putString(KEY_COMPACT_CONTEXT, normalized).apply();
        FloatingLyricsService svc = runningInstance;
        if (svc != null) {
            MAIN_HANDLER.post(() -> svc.applyCompactContext(normalized));
        }
        notifyStateChanged();
    }

    static String getTheme(Context context) {
        return normalizeThemeId(prefs(context).getString(KEY_THEME, DEFAULT_THEME));
    }

    static void setTheme(Context context, @Nullable String value) {
        String normalized = normalizeThemeId(value);
        prefs(context).edit().putString(KEY_THEME, normalized).apply();
        FloatingLyricsService svc = runningInstance;
        if (svc != null) {
            MAIN_HANDLER.post(() -> svc.applyTheme(normalized));
        }
        notifyStateChanged();
    }

    static boolean canDrawOverlays(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context);
    }

    static boolean isIgnoringBatteryOptimizations(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        return pm == null || pm.isIgnoringBatteryOptimizations(context.getPackageName());
    }

    static void start(Context context, @Nullable Boolean lockedOverride) {
        Context app = context.getApplicationContext();
        SharedPreferences.Editor editor = prefs(app).edit().putBoolean(KEY_ENABLED, true);
        if (lockedOverride != null) {
            editor.putBoolean(KEY_LOCKED, lockedOverride);
        }
        editor.apply();
        Intent intent = new Intent(app, FloatingLyricsService.class).setAction(ACTION_START);
        if (lockedOverride != null) {
            intent.putExtra(EXTRA_LOCKED, lockedOverride.booleanValue());
        }
        try {
            ContextCompat.startForegroundService(app, intent);
        } catch (IllegalStateException | SecurityException ignored) {
            prefs(app).edit().putBoolean(KEY_ENABLED, false).apply();
        }
        notifyStateChanged();
    }

    static void setLocked(Context context, boolean locked) {
        Context app = context.getApplicationContext();
        prefs(app).edit().putBoolean(KEY_LOCKED, locked).apply();
        FloatingLyricsService svc = runningInstance;
        if (svc != null) {
            MAIN_HANDLER.post(() -> svc.applyLockedState(locked, true));
        } else if (isEnabled(app) && canDrawOverlays(app)) {
            start(app, locked);
            return;
        }
        notifyStateChanged();
    }

    static void stop(Context context) {
        Context app = context.getApplicationContext();
        prefs(app).edit()
                .putBoolean(KEY_ENABLED, false)
                .putBoolean(KEY_LOCKED, false)
                .apply();
        app.stopService(new Intent(app, FloatingLyricsService.class));
        notifyStateChanged();
    }

    static void setSubtitleOverride(Context context, String workId, String trackId, @Nullable String subtitleId) {
        setSubtitleOverride(context, workId, trackId, subtitleId, null);
    }

    static void setSubtitleOverride(
            Context context,
            String workId,
            String trackId,
            @Nullable String subtitleId,
            @Nullable JSONArray liveCuesJson
    ) {
        boolean isLive = LIVE_ASR_SUBTITLE_ID.equals(subtitleId);
        List<Cue> parsedLive = isLive ? parseLiveCuesArray(liveCuesJson) : Collections.emptyList();
        synchronized (OVERRIDE_LOCK) {
            overrideWorkId = workId;
            overrideTrackId = trackId;
            overrideSubtitleId = subtitleId;
            overrideIsLive = isLive;
            overrideLiveCues = parsedLive;
        }
        FloatingLyricsService svc = runningInstance;
        if (svc != null) {
            MAIN_HANDLER.post(() -> svc.handleExternalSubtitleOverride(workId, trackId));
        }
    }

    static void clearLiveSubtitleOverride() {
        String prevWorkId;
        String prevTrackId;
        boolean hadLive;
        synchronized (OVERRIDE_LOCK) {
            hadLive = overrideIsLive;
            prevWorkId = overrideWorkId;
            prevTrackId = overrideTrackId;
            if (hadLive) {
                overrideWorkId = null;
                overrideTrackId = null;
                overrideSubtitleId = null;
                overrideIsLive = false;
                overrideLiveCues = Collections.emptyList();
            }
        }
        if (hadLive) {
            FloatingLyricsService svc = runningInstance;
            if (svc != null && prevWorkId != null && prevTrackId != null) {
                MAIN_HANDLER.post(() -> svc.handleExternalSubtitleOverride(prevWorkId, prevTrackId));
            }
        }
    }

    private static List<Cue> parseLiveCuesArray(@Nullable JSONArray arr) {
        if (arr == null || arr.length() == 0) {
            return Collections.emptyList();
        }
        int limit = Math.min(arr.length(), MAX_LIVE_OVERRIDE_CUES);
        List<Cue> list = new ArrayList<>(limit);
        for (int i = 0; i < limit; i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            long startMs = Math.max(0L, obj.optLong("startMs", 0L));
            long endMs = obj.isNull("endMs") ? -1L : obj.optLong("endMs", -1L);
            String text = obj.optString("text", "").trim();
            if (text.isEmpty()) continue;
            String translated = obj.optString("translatedText", "").trim();
            if (!translated.isEmpty() && !translated.equals(text)) {
                text = text + "\n" + translated;
            }
            list.add(new Cue(startMs, endMs, text));
        }
        return list.isEmpty() ? Collections.emptyList() : Collections.unmodifiableList(list);
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static void notifyStateChanged() {
        StateListener listener = stateListener;
        if (listener == null) return;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            listener.onFloatingLyricsStateChanged();
        } else {
            MAIN_HANDLER.post(listener::onFloatingLyricsStateChanged);
        }
    }

    private static final class Cue {
        final long startMs;
        final long endMs;
        final String primary;
        final String secondary;

        Cue(long startMs, long endMs, String text) {
            this.startMs = startMs;
            this.endMs = endMs;
            String[] lines = text == null ? new String[0] : text.split("\n");
            String first = "";
            StringBuilder rest = new StringBuilder();
            for (String line : lines) {
                String trimmed = line.trim();
                if (trimmed.isEmpty()) continue;
                if (first.isEmpty()) {
                    first = trimmed;
                } else {
                    if (rest.length() > 0) rest.append('\n');
                    rest.append(trimmed);
                }
            }
            this.primary = first;
            this.secondary = rest.toString();
        }

        String previewLine() {
            if (secondary.isEmpty()) return primary;
            return primary + " " + secondary.replace('\n', ' ');
        }
    }

    private static final class ParsedSubtitle {
        final boolean timed;
        final List<Cue> cues;

        ParsedSubtitle(boolean timed, List<Cue> cues) {
            this.timed = timed;
            this.cues = cues;
        }
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService loaderIo = Executors.newSingleThreadExecutor();
    private final AtomicLong subtitleLoadEpoch = new AtomicLong(0L);
    private final Map<String, ParsedSubtitle> subtitleCache = Collections.synchronizedMap(
            new LinkedHashMap<String, ParsedSubtitle>(8, 0.75f, true) {
                @Override protected boolean removeEldestEntry(Map.Entry<String, ParsedSubtitle> eldest) {
                    return size() > 8;
                }
            });

    private WindowManager windowManager;
    private WindowManager.LayoutParams windowParams;
    private LinearLayout rootView;
    private GradientDrawable panelBackground;
    private HorizontalScrollView controlsContainer;
    private ImageButton playPauseBtn;
    private ImageButton prevCueBtn;
    private ImageButton nextCueBtn;
    private ImageButton contextBtn;
    private VectorIconDrawable playPauseIcon;
    private VectorIconDrawable contextIcon;
    private final List<VectorIconDrawable> normalToolIcons = new ArrayList<>();
    private final List<GradientDrawable> toolButtonBgs = new ArrayList<>();
    private final List<View> barDividers = new ArrayList<>();
    private StrokedLyricsTextView prevCueView;
    private StrokedLyricsTextView primaryView;
    private StrokedLyricsTextView translationView;
    private StrokedLyricsTextView nextCueView;

    private ListenableFuture<MediaController> controllerFuture;
    private MediaController mediaController;

    private final Object lanLock = new Object();
    private LanClient cachedLanClient;
    private String cachedLanKey;
    private volatile boolean destroyed;

    private boolean locked;
    private boolean toolbarExpanded = true;
    private int fontSizeSp = 20;
    private String themeId = DEFAULT_THEME;
    private String compactContext = "next";

    private String currentWorkId;
    private String currentEntryId;
    private String currentTrackTitle = "";
    private String currentSource = "local";
    private boolean currentTimed = false;
    private List<Cue> currentCues = Collections.emptyList();
    private String lastNotifBody = "";
    private String lastPrevCueText = null;
    private String lastPrimaryText = null;
    private String lastTranslationText = null;
    private String lastNextCueText = null;

    private final Runnable lyricsTick = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            refreshLyricsDisplay();
            if (!destroyed && mediaController != null && mediaController.isPlaying()) {
                handler.postDelayed(this, TICK_INTERVAL_MS);
            }
        }
    };

    private final Runnable autoHideToolbar = new Runnable() {
        @Override public void run() {
            if (!destroyed && !locked && toolbarExpanded) {
                setToolbarExpanded(false);
            }
        }
    };

    private final Player.Listener playerListener = new Player.Listener() {
        @Override public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
            syncCurrentMediaItem();
        }

        @Override public void onIsPlayingChanged(boolean isPlaying) {
            updatePlayPauseButton();
            restartLyricsLoop();
        }

        @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
            refreshLyricsDisplay();
        }

        @Override public void onPlaybackStateChanged(int playbackState) {
            updatePlayPauseButton();
            refreshLyricsDisplay();
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        runningInstance = this;
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        createNotificationChannel();

        SharedPreferences p = prefs(this);
        locked = p.getBoolean(KEY_LOCKED, false);
        fontSizeSp = Math.max(14, Math.min(32, p.getInt(KEY_FONT_SIZE, 20)));
        themeId = normalizeThemeId(p.getString(KEY_THEME, DEFAULT_THEME));
        compactContext = "prev".equals(p.getString(KEY_COMPACT_CONTEXT, "next")) ? "prev" : "next";

        if (!ensureForegroundNotification()) {
            return;
        }

        if (!canDrawOverlays(this)) {
            destroyed = true;
            prefs(this).edit().putBoolean(KEY_ENABLED, false).apply();
            notifyStateChanged();
            stopSelf();
            return;
        }

        buildOverlayView();
        attachOverlayView();
        connectMediaController();
    }

    @Override public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (!ensureForegroundNotification()) {
            return START_NOT_STICKY;
        }
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            prefs(this).edit().putBoolean(KEY_ENABLED, false).putBoolean(KEY_LOCKED, false).apply();
            notifyStateChanged();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!canDrawOverlays(this) || !isEnabled(this)) {
            prefs(this).edit().putBoolean(KEY_ENABLED, false).apply();
            notifyStateChanged();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE_LOCK.equals(action)) {
            boolean nextLocked = !locked;
            prefs(this).edit().putBoolean(KEY_LOCKED, nextLocked).apply();
            if (!nextLocked) toolbarExpanded = true;
            applyLockedState(nextLocked, true);
            notifyStateChanged();
        } else if (ACTION_SET_LOCKED.equals(action) && intent != null && intent.hasExtra(EXTRA_LOCKED)) {
            boolean nextLocked = intent.getBooleanExtra(EXTRA_LOCKED, false);
            prefs(this).edit().putBoolean(KEY_LOCKED, nextLocked).apply();
            if (!nextLocked) toolbarExpanded = true;
            applyLockedState(nextLocked, true);
            notifyStateChanged();
        } else if (ACTION_START.equals(action)) {
            if (intent != null && intent.hasExtra(EXTRA_LOCKED)) {
                boolean nextLocked = intent.getBooleanExtra(EXTRA_LOCKED, false);
                prefs(this).edit().putBoolean(KEY_LOCKED, nextLocked).apply();
                applyLockedState(nextLocked, false);
            } else {
                applyLockedState(prefs(this).getBoolean(KEY_LOCKED, false), false);
            }
            if (!locked) {
                setToolbarExpanded(true);
            }
            syncCurrentMediaItem();
            notifyStateChanged();
        } else if (ACTION_RELOAD_SUBTITLE.equals(action)) {
            subtitleCache.clear();
            syncCurrentMediaItem();
        }
        return START_STICKY;
    }

    @Override public void onTaskRemoved(@Nullable Intent rootIntent) {
        if (isEnabled(this)) {
            return;
        }
        stopSelf();
    }

    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (destroyed || windowManager == null || windowParams == null || rootView == null || !rootView.isAttachedToWindow()) {
            return;
        }
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int newWidth = Math.max(dp(180), Math.min(dm.widthPixels - dp(24), dp(460)));
        windowParams.width = newWidth;
        clampWindowPosition(dm.widthPixels, dm.heightPixels, newWidth);
        try {
            windowManager.updateViewLayout(rootView, windowParams);
        } catch (Exception ignored) {}
    }

    @Override public void onDestroy() {
        destroyed = true;
        if (runningInstance == this) runningInstance = null;
        subtitleLoadEpoch.incrementAndGet();
        handler.removeCallbacksAndMessages(null);
        if (mediaController != null) {
            mediaController.removeListener(playerListener);
            mediaController = null;
        }
        if (controllerFuture != null) {
            MediaController.releaseFuture(controllerFuture);
            controllerFuture = null;
        }
        if (rootView != null && windowManager != null) {
            try {
                windowManager.removeView(rootView);
            } catch (Exception ignored) {}
            rootView = null;
        }
        prevCueView = null;
        primaryView = null;
        translationView = null;
        nextCueView = null;
        contextBtn = null;
        contextIcon = null;
        normalToolIcons.clear();
        toolButtonBgs.clear();
        barDividers.clear();
        synchronized (lanLock) {
            if (cachedLanClient != null) cachedLanClient.close();
            cachedLanClient = null;
            cachedLanKey = null;
        }
        loaderIo.shutdownNow();
        notifyStateChanged();
        super.onDestroy();
    }

    @Nullable @Override public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "桌面悬浮歌词",
                NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("保持桌面悬浮歌词在跨应用与后台播放期间持续显示");
        channel.setShowBadge(false);
        channel.setSound(null, null);
        channel.enableVibration(false);
        nm.createNotificationChannel(channel);
    }

    private boolean ensureForegroundNotification() {
        if (destroyed) return false;
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (IllegalStateException | SecurityException ignored) {
            destroyed = true;
            prefs(this).edit().putBoolean(KEY_ENABLED, false).apply();
            notifyStateChanged();
            stopSelf();
            return false;
        }
    }

    private void updateNotification() {
        if (destroyed) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        nm.notify(NOTIFICATION_ID, buildNotification());
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(
                this, 100, openIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Intent lockIntent = new Intent(this, FloatingLyricsService.class).setAction(ACTION_TOGGLE_LOCK);
        PendingIntent lockPi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(this, 101, lockIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)
                : PendingIntent.getService(this, 101, lockIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Intent closeIntent = new Intent(this, FloatingLyricsService.class).setAction(ACTION_STOP);
        PendingIntent closePi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(this, 102, closeIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)
                : PendingIntent.getService(this, 102, closeIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        String title = locked ? "音境 · 桌面歌词已锁定" : "音境 · 桌面歌词运行中";
        String body = !lastNotifBody.isEmpty()
                ? lastNotifBody
                : (currentTrackTitle.isEmpty() ? "等待播放音轨" : currentTrackTitle);
        String lockLabel = locked ? "解锁歌词" : "锁定歌词";

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_floating_lyrics_notif)
                .setContentTitle(title)
                .setContentText(body)
                .setOngoing(true)
                .setSilent(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(contentPi)
                .addAction(0, lockLabel, lockPi)
                .addAction(0, "关闭歌词", closePi)
                .build();
    }

    private void buildOverlayView() {
        rootView = new LinearLayout(this);
        rootView.setOrientation(LinearLayout.VERTICAL);
        rootView.setGravity(Gravity.CENTER_HORIZONTAL);
        rootView.setPadding(dp(12), dp(8), dp(12), dp(10));

        panelBackground = new GradientDrawable();
        panelBackground.setCornerRadius(dp(16));
        rootView.setBackground(panelBackground);

        controlsContainer = new HorizontalScrollView(this);
        controlsContainer.setHorizontalScrollBarEnabled(false);
        controlsContainer.setOverScrollMode(View.OVER_SCROLL_NEVER);
        LinearLayout.LayoutParams controlsLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        controlsLp.bottomMargin = dp(6);
        rootView.addView(controlsContainer, controlsLp);

        LinearLayout controlsRow = new LinearLayout(this);
        controlsRow.setOrientation(LinearLayout.HORIZONTAL);
        controlsRow.setGravity(Gravity.CENTER_VERTICAL | Gravity.CENTER_HORIZONTAL);
        controlsContainer.addView(controlsRow, new HorizontalScrollView.LayoutParams(
                HorizontalScrollView.LayoutParams.WRAP_CONTENT,
                HorizontalScrollView.LayoutParams.WRAP_CONTENT
        ));

        normalToolIcons.clear();
        toolButtonBgs.clear();
        barDividers.clear();
        ThemePalette initPalette = paletteForTheme(themeId);

        controlsRow.addView(makeToolButton(VectorIconDrawable.ICON_PREV_TRACK, "上一首", v -> {
            if (mediaController != null) mediaController.seekToPreviousMediaItem();
            scheduleToolbarAutoHide();
        }));

        playPauseIcon = new VectorIconDrawable(this, VectorIconDrawable.ICON_PLAY, initPalette.accent);
        playPauseBtn = makeToolButton(playPauseIcon, "播放", v -> {
            if (mediaController != null) {
                if (mediaController.isPlaying()) {
                    mediaController.pause();
                } else {
                    if (mediaController.getPlaybackState() == Player.STATE_IDLE) {
                        mediaController.prepare();
                    }
                    mediaController.play();
                }
            }
            scheduleToolbarAutoHide();
        });
        controlsRow.addView(playPauseBtn);

        controlsRow.addView(makeToolButton(VectorIconDrawable.ICON_NEXT_TRACK, "下一首", v -> {
            if (mediaController != null) mediaController.seekToNextMediaItem();
            scheduleToolbarAutoHide();
        }));

        controlsRow.addView(makeBarDivider());

        prevCueBtn = makeToolButton(VectorIconDrawable.ICON_PREV_CUE, "后退到上一句", v -> {
            stepCue(-1);
            scheduleToolbarAutoHide();
        });
        controlsRow.addView(prevCueBtn);

        nextCueBtn = makeToolButton(VectorIconDrawable.ICON_NEXT_CUE, "前进到下一句", v -> {
            stepCue(1);
            scheduleToolbarAutoHide();
        });
        controlsRow.addView(nextCueBtn);

        boolean prevModeInit = "prev".equals(compactContext);
        contextIcon = new VectorIconDrawable(
                this,
                prevModeInit ? VectorIconDrawable.ICON_CONTEXT_PREV : VectorIconDrawable.ICON_CONTEXT_NEXT,
                prevModeInit ? initPalette.accent : initPalette.iconNormal
        );
        contextBtn = makeToolButton(
                contextIcon,
                prevModeInit ? "切换为当前句与下一句" : "切换为上一句与当前句",
                v -> {
                    String nextMode = "prev".equals(compactContext) ? "next" : "prev";
                    setCompactContext(this, nextMode);
                    scheduleToolbarAutoHide();
                }
        );
        controlsRow.addView(contextBtn);

        controlsRow.addView(makeBarDivider());

        controlsRow.addView(makeToolButton(VectorIconDrawable.ICON_FONT_MINUS, "减小字号", v -> {
            adjustFontSize(-2);
            scheduleToolbarAutoHide();
        }));
        controlsRow.addView(makeToolButton(VectorIconDrawable.ICON_FONT_PLUS, "增大字号", v -> {
            adjustFontSize(2);
            scheduleToolbarAutoHide();
        }));
        controlsRow.addView(makeToolButton(VectorIconDrawable.ICON_LOCK, "锁定桌面歌词", v -> {
            prefs(this).edit().putBoolean(KEY_LOCKED, true).apply();
            applyLockedState(true, true);
            notifyStateChanged();
        }));

        LinearLayout lyricsBox = new LinearLayout(this);
        lyricsBox.setOrientation(LinearLayout.VERTICAL);
        lyricsBox.setGravity(Gravity.CENTER_HORIZONTAL);
        lyricsBox.setPadding(dp(4), dp(2), dp(4), dp(2));
        rootView.addView(lyricsBox, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        prevCueView = new StrokedLyricsTextView(this);
        prevCueView.setGravity(Gravity.CENTER_HORIZONTAL);
        prevCueView.setMaxLines(1);
        prevCueView.setEllipsize(TextUtils.TruncateAt.END);
        prevCueView.setAlpha(0.76f);
        LinearLayout.LayoutParams prevLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        prevLp.bottomMargin = dp(3);
        lyricsBox.addView(prevCueView, prevLp);
        prevCueView.setVisibility(View.GONE);

        primaryView = new StrokedLyricsTextView(this);
        primaryView.setGravity(Gravity.CENTER_HORIZONTAL);
        primaryView.setTypeface(Typeface.DEFAULT_BOLD);
        primaryView.setMaxLines(3);
        primaryView.setEllipsize(TextUtils.TruncateAt.END);
        primaryView.setLineSpacing(dp(2), 1.12f);
        lyricsBox.addView(primaryView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        translationView = new StrokedLyricsTextView(this);
        translationView.setGravity(Gravity.CENTER_HORIZONTAL);
        translationView.setMaxLines(2);
        translationView.setEllipsize(TextUtils.TruncateAt.END);
        translationView.setLineSpacing(dp(1), 1.1f);
        LinearLayout.LayoutParams transLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        transLp.topMargin = dp(2);
        lyricsBox.addView(translationView, transLp);

        nextCueView = new StrokedLyricsTextView(this);
        nextCueView.setGravity(Gravity.CENTER_HORIZONTAL);
        nextCueView.setMaxLines(1);
        nextCueView.setEllipsize(TextUtils.TruncateAt.END);
        nextCueView.setAlpha(0.76f);
        LinearLayout.LayoutParams nextLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        nextLp.topMargin = dp(5);
        lyricsBox.addView(nextCueView, nextLp);

        applyVisualStyle();
        setupDragAndTapTouch();
    }

    private ImageButton makeToolButton(int iconType, String description, View.OnClickListener listener) {
        ThemePalette palette = paletteForTheme(themeId);
        VectorIconDrawable icon = new VectorIconDrawable(this, iconType, palette.iconNormal);
        normalToolIcons.add(icon);
        return makeToolButton(icon, description, listener);
    }

    private ImageButton makeToolButton(VectorIconDrawable drawable, String description, View.OnClickListener listener) {
        ThemePalette palette = paletteForTheme(themeId);
        ImageButton btn = new ImageButton(this);
        btn.setContentDescription(description);
        btn.setScaleType(ImageView.ScaleType.CENTER);
        btn.setImageDrawable(drawable);
        btn.setPadding(0, 0, 0, 0);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(palette.btnBg);
        toolButtonBgs.add(bg);
        btn.setBackground(bg);
        btn.setOnClickListener(listener);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(30), dp(30));
        lp.leftMargin = dp(2);
        lp.rightMargin = dp(2);
        btn.setLayoutParams(lp);
        return btn;
    }

    private View makeBarDivider() {
        ThemePalette palette = paletteForTheme(themeId);
        View divider = new View(this);
        divider.setBackgroundColor(palette.divider);
        barDividers.add(divider);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(1), dp(15));
        lp.leftMargin = dp(4);
        lp.rightMargin = dp(4);
        divider.setLayoutParams(lp);
        return divider;
    }

    private void attachOverlayView() {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int winWidth = Math.max(dp(180), Math.min(dm.widthPixels - dp(24), dp(460)));
        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
        if (locked) {
            flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        }
        windowParams = new WindowManager.LayoutParams(
                winWidth,
                WindowManager.LayoutParams.WRAP_CONTENT,
                windowType,
                flags,
                PixelFormat.TRANSLUCENT
        );
        windowParams.gravity = Gravity.TOP | Gravity.START;

        SharedPreferences p = prefs(this);
        int savedX = p.getInt(KEY_POS_X, Integer.MIN_VALUE);
        int savedY = p.getInt(KEY_POS_Y, Integer.MIN_VALUE);
        if (savedX == Integer.MIN_VALUE || savedY == Integer.MIN_VALUE) {
            windowParams.x = Math.max(0, (dm.widthPixels - winWidth) / 2);
            windowParams.y = getStatusBarHeight() + dp(56);
        } else {
            windowParams.x = savedX;
            windowParams.y = savedY;
        }
        clampWindowPosition(dm.widthPixels, dm.heightPixels);

        applyLockedState(locked, false);

        try {
            windowManager.addView(rootView, windowParams);
        } catch (Exception failure) {
            destroyed = true;
            prefs(this).edit().putBoolean(KEY_ENABLED, false).apply();
            notifyStateChanged();
            stopSelf();
        }
    }

    private void setupDragAndTapTouch() {
        final int touchSlop = ViewConfiguration.get(this).getScaledTouchSlop();
        rootView.setOnTouchListener(new View.OnTouchListener() {
            private float downRawX;
            private float downRawY;
            private int startX;
            private int startY;
            private boolean dragging;

            @Override public boolean onTouch(View v, MotionEvent event) {
                if (locked || windowParams == null || windowManager == null) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downRawX = event.getRawX();
                        downRawY = event.getRawY();
                        startX = windowParams.x;
                        startY = windowParams.y;
                        dragging = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        float dx = event.getRawX() - downRawX;
                        float dy = event.getRawY() - downRawY;
                        if (!dragging && Math.hypot(dx, dy) > touchSlop) {
                            dragging = true;
                        }
                        if (dragging) {
                            DisplayMetrics dm = getResources().getDisplayMetrics();
                            windowParams.x = Math.round(startX + dx);
                            windowParams.y = Math.round(startY + dy);
                            clampWindowPosition(dm.widthPixels, dm.heightPixels);
                            try {
                                windowManager.updateViewLayout(rootView, windowParams);
                            } catch (Exception ignored) {}
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        if (dragging) {
                            prefs(FloatingLyricsService.this).edit()
                                    .putInt(KEY_POS_X, windowParams.x)
                                    .putInt(KEY_POS_Y, windowParams.y)
                                    .apply();
                        } else if (event.getActionMasked() == MotionEvent.ACTION_UP) {
                            setToolbarExpanded(!toolbarExpanded);
                        }
                        dragging = false;
                        return true;
                    default:
                        return false;
                }
            }
        });
    }

    private void clampWindowPosition(int screenWidth, int screenHeight) {
        int viewW = rootView != null && rootView.getWidth() > 0 ? rootView.getWidth() : (windowParams != null ? windowParams.width : 0);
        clampWindowPosition(screenWidth, screenHeight, viewW);
    }

    private void clampWindowPosition(int screenWidth, int screenHeight, int viewWidth) {
        if (windowParams == null) return;
        int viewW = viewWidth > 0 ? viewWidth : windowParams.width;
        int viewH = rootView != null && rootView.getHeight() > 0 ? rootView.getHeight() : dp(120);
        int maxX = Math.max(0, screenWidth - viewW);
        int minY = dp(12);
        int maxY = Math.max(minY, screenHeight - viewH - dp(16));
        windowParams.x = Math.max(0, Math.min(maxX, windowParams.x));
        windowParams.y = Math.max(minY, Math.min(maxY, windowParams.y));
    }

    private int getStatusBarHeight() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : dp(28);
    }

    private void applyLockedState(boolean nextLocked, boolean showLockHint) {
        if (destroyed) return;
        this.locked = nextLocked;
        if (panelBackground != null) {
            if (nextLocked) {
                panelBackground.setColor(Color.TRANSPARENT);
                panelBackground.setStroke(0, Color.TRANSPARENT);
            } else {
                ThemePalette palette = paletteForTheme(themeId);
                panelBackground.setColor(palette.panelBg);
                panelBackground.setStroke(dp(1), palette.panelBorder);
            }
        }
        if (controlsContainer != null) {
            if (nextLocked) {
                handler.removeCallbacks(autoHideToolbar);
                controlsContainer.setVisibility(View.GONE);
            } else {
                controlsContainer.setVisibility(toolbarExpanded ? View.VISIBLE : View.GONE);
                if (toolbarExpanded) scheduleToolbarAutoHide();
            }
        }
        if (windowParams != null && windowManager != null && rootView != null) {
            int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
            if (nextLocked) {
                flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
            }
            windowParams.flags = flags;
            if (rootView.isAttachedToWindow()) {
                try {
                    windowManager.updateViewLayout(rootView, windowParams);
                } catch (Exception ignored) {}
            }
        }
        updateNotification();
        if (showLockHint && nextLocked) {
            Toast.makeText(this, "桌面歌词已锁定，可在通知栏或音境内解锁", Toast.LENGTH_SHORT).show();
        }
    }

    private void setToolbarExpanded(boolean expanded) {
        this.toolbarExpanded = expanded;
        if (controlsContainer != null && !locked) {
            controlsContainer.setVisibility(expanded ? View.VISIBLE : View.GONE);
        }
        if (expanded && !locked) {
            scheduleToolbarAutoHide();
        } else {
            handler.removeCallbacks(autoHideToolbar);
        }
    }

    private void scheduleToolbarAutoHide() {
        handler.removeCallbacks(autoHideToolbar);
        if (!locked && toolbarExpanded) {
            handler.postDelayed(autoHideToolbar, TOOLBAR_AUTO_HIDE_MS);
        }
    }

    private void adjustFontSize(int deltaSp) {
        fontSizeSp = Math.max(14, Math.min(32, fontSizeSp + deltaSp));
        prefs(this).edit().putInt(KEY_FONT_SIZE, fontSizeSp).apply();
        applyVisualStyle();
    }

    private void applyTheme(String nextThemeId) {
        if (destroyed) return;
        this.themeId = normalizeThemeId(nextThemeId);
        applyVisualStyle();
    }

    private void applyCompactContext(String mode) {
        compactContext = "prev".equals(mode) ? "prev" : "next";
        boolean isPrev = "prev".equals(compactContext);
        ThemePalette palette = paletteForTheme(themeId);
        if (contextIcon != null) {
            contextIcon.setIconType(isPrev ? VectorIconDrawable.ICON_CONTEXT_PREV : VectorIconDrawable.ICON_CONTEXT_NEXT);
            contextIcon.setColor(isPrev ? palette.accent : palette.iconNormal);
        }
        if (contextBtn != null) {
            contextBtn.setContentDescription(isPrev ? "切换为当前句与下一句" : "切换为上一句与当前句");
            contextBtn.invalidate();
        }
        refreshLyricsDisplay();
    }

    private void applyVisualStyle() {
        ThemePalette palette = paletteForTheme(themeId);
        float strokeWidth = dpF(3.0f);

        if (panelBackground != null && !locked) {
            panelBackground.setColor(palette.panelBg);
            panelBackground.setStroke(dp(1), palette.panelBorder);
        }
        for (VectorIconDrawable icon : normalToolIcons) {
            icon.setColor(palette.iconNormal);
        }
        for (GradientDrawable bg : toolButtonBgs) {
            bg.setColor(palette.btnBg);
        }
        for (View divider : barDividers) {
            divider.setBackgroundColor(palette.divider);
        }
        if (prevCueView != null) {
            prevCueView.setTextSize(Math.max(11f, fontSizeSp * 0.80f));
            prevCueView.setStrokeStyle(strokeWidth * 0.88f, palette.stroke, palette.context, palette.shadow);
        }
        if (primaryView != null) {
            primaryView.setTextSize(fontSizeSp);
            primaryView.setStrokeStyle(strokeWidth, palette.stroke, palette.primary, palette.shadow);
        }
        if (translationView != null) {
            translationView.setTextSize(Math.max(11f, fontSizeSp * 0.78f));
            translationView.setStrokeStyle(strokeWidth * 0.88f, palette.stroke, palette.secondary, palette.shadow);
        }
        if (nextCueView != null) {
            nextCueView.setTextSize(Math.max(11f, fontSizeSp * 0.80f));
            nextCueView.setStrokeStyle(strokeWidth * 0.88f, palette.stroke, palette.context, palette.shadow);
        }
        if (playPauseIcon != null) {
            playPauseIcon.setColor(palette.accent);
            if (playPauseBtn != null) playPauseBtn.invalidate();
        }
        if (contextIcon != null) {
            contextIcon.setColor("prev".equals(compactContext) ? palette.accent : palette.iconNormal);
            if (contextBtn != null) contextBtn.invalidate();
        }
        if (controlsContainer != null) {
            controlsContainer.invalidate();
        }
        if (rootView != null) {
            rootView.invalidate();
        }
    }

    private void connectMediaController() {
        SessionToken token = new SessionToken(this, new ComponentName(this, PlaybackService.class));
        ListenableFuture<MediaController> future = new MediaController.Builder(this, token).buildAsync();
        controllerFuture = future;
        future.addListener(() -> {
            if (destroyed || controllerFuture != future) return;
            try {
                mediaController = future.get();
                mediaController.addListener(playerListener);
                updatePlayPauseButton();
                syncCurrentMediaItem();
                restartLyricsLoop();
            } catch (Exception ignored) {
                controllerFuture = null;
                refreshLyricsDisplay();
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void updatePlayPauseButton() {
        if (playPauseIcon == null || playPauseBtn == null) return;
        boolean playing = mediaController != null && mediaController.isPlaying();
        playPauseIcon.setIconType(playing ? VectorIconDrawable.ICON_PAUSE : VectorIconDrawable.ICON_PLAY);
        playPauseBtn.setContentDescription(playing ? "暂停" : "播放");
        playPauseBtn.invalidate();
    }

    private void restartLyricsLoop() {
        if (destroyed) return;
        handler.removeCallbacks(lyricsTick);
        refreshLyricsDisplay();
        if (mediaController != null && mediaController.isPlaying()) {
            handler.postDelayed(lyricsTick, TICK_INTERVAL_MS);
        }
    }

    private void handleExternalSubtitleOverride(String workId, String trackId) {
        if (destroyed || workId == null || trackId == null) return;
        if (workId.equals(currentWorkId) && trackId.equals(currentEntryId)) {
            loadSubtitlesForTrack(workId, trackId, currentSource);
        }
    }

    private void syncCurrentMediaItem() {
        if (destroyed) return;
        if (mediaController == null) {
            currentWorkId = null;
            currentEntryId = null;
            currentTrackTitle = "";
            currentTimed = false;
            currentCues = Collections.emptyList();
            refreshLyricsDisplay();
            return;
        }
        MediaItem item = mediaController.getCurrentMediaItem();
        if (item == null || item.mediaId.isEmpty()) {
            if (currentWorkId != null) subtitleLoadEpoch.incrementAndGet();
            currentWorkId = null;
            currentEntryId = null;
            currentTrackTitle = "";
            currentTimed = false;
            currentCues = Collections.emptyList();
            refreshLyricsDisplay();
            return;
        }
        VideoSource video = VideoSource.fromMediaId(item.mediaId);
        String nextWorkId;
        String nextEntryId;
        String source;
        if (video != null) {
            nextWorkId = video.workId;
            nextEntryId = video.entryId;
            source = video.source;
        } else {
            String[] parts = item.mediaId.split(":", 2);
            nextWorkId = parts.length == 2 ? parts[0] : "";
            nextEntryId = parts.length == 2 ? parts[1] : "";
            source = getSharedPreferences(PlaybackService.PREFS_NAME, MODE_PRIVATE).getString("playSource", "local");
        }
        String title = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
        boolean trackChanged = !nextWorkId.equals(currentWorkId) || !nextEntryId.equals(currentEntryId) || !source.equals(currentSource);
        currentWorkId = nextWorkId;
        currentEntryId = nextEntryId;
        currentTrackTitle = title;
        currentSource = source;
        if (trackChanged) {
            currentTimed = false;
            currentCues = Collections.emptyList();
            refreshLyricsDisplay();
            if (!nextWorkId.isEmpty() && !nextEntryId.isEmpty()) {
                loadSubtitlesForTrack(nextWorkId, nextEntryId, source);
            }
        } else {
            refreshLyricsDisplay();
        }
    }

    private void loadSubtitlesForTrack(String workId, String entryId, String source) {
        final long epoch = subtitleLoadEpoch.incrementAndGet();
        final String selectedOverride;
        final boolean useLiveOverride;
        final List<Cue> liveOverrideCues;
        synchronized (OVERRIDE_LOCK) {
            if (workId.equals(overrideWorkId) && entryId.equals(overrideTrackId)) {
                selectedOverride = overrideSubtitleId;
                useLiveOverride = overrideIsLive && LIVE_ASR_SUBTITLE_ID.equals(overrideSubtitleId);
                liveOverrideCues = useLiveOverride ? overrideLiveCues : Collections.emptyList();
            } else {
                selectedOverride = null;
                useLiveOverride = false;
                liveOverrideCues = Collections.emptyList();
            }
        }
        if (useLiveOverride) {
            currentTimed = !liveOverrideCues.isEmpty();
            currentCues = liveOverrideCues;
            refreshLyricsDisplay();
            return;
        }
        String cacheKey = source + ":" + workId + ":" + entryId + ":" + (selectedOverride == null ? "auto" : selectedOverride);
        ParsedSubtitle cached = subtitleCache.get(cacheKey);
        if (cached != null) {
            currentTimed = cached.timed;
            currentCues = cached.cues;
            refreshLyricsDisplay();
            return;
        }

        loaderIo.execute(() -> {
            if (destroyed || epoch != subtitleLoadEpoch.get()) return;
            ParsedSubtitle loaded = new ParsedSubtitle(false, Collections.emptyList());
            try {
                if ("local".equals(source)) {
                    LocalLibraryStore store = LocalLibraryStore.getInstance(this);
                    JSONObject listRes = store.getTrackSubtitles(workId, entryId);
                    if (destroyed || epoch != subtitleLoadEpoch.get()) return;
                    String chosenId = chooseSubtitleId(listRes.optJSONArray("subtitles"), selectedOverride);
                    if (chosenId != null) {
                        JSONObject subJson = store.getSubtitle(workId, chosenId);
                        loaded = parseJsonSubtitle(subJson);
                    }
                } else {
                    JSONObject listRes = fetchLanJson("/v1/works/" + workId + "/tracks/" + entryId + "/subtitles");
                    if (destroyed || epoch != subtitleLoadEpoch.get()) return;
                    if (listRes != null) {
                        String chosenId = chooseSubtitleId(listRes.optJSONArray("subtitles"), selectedOverride);
                        if (chosenId != null) {
                            JSONObject subJson = fetchLanJson("/v1/works/" + workId + "/subtitles/" + chosenId);
                            if (destroyed || epoch != subtitleLoadEpoch.get()) return;
                            if (subJson != null) {
                                loaded = parseJsonSubtitle(subJson);
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
                loaded = new ParsedSubtitle(false, Collections.emptyList());
            }
            if (destroyed || epoch != subtitleLoadEpoch.get()) return;
            if (!loaded.cues.isEmpty()) {
                subtitleCache.put(cacheKey, loaded);
            }
            final ParsedSubtitle result = loaded;
            handler.post(() -> {
                if (destroyed || epoch != subtitleLoadEpoch.get()) return;
                if (!workId.equals(currentWorkId) || !entryId.equals(currentEntryId) || !source.equals(currentSource)) return;
                currentTimed = result.timed;
                currentCues = result.cues;
                refreshLyricsDisplay();
            });
        });
    }

    @Nullable
    private String chooseSubtitleId(@Nullable JSONArray list, @Nullable String overrideId) {
        if (list == null || list.length() == 0) return null;
        if (overrideId != null && !overrideId.isEmpty()) {
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item != null && overrideId.equals(item.optString("id", ""))) {
                    return overrideId;
                }
            }
        }
        for (int i = 0; i < list.length(); i++) {
            JSONObject item = list.optJSONObject(i);
            if (item != null && item.optBoolean("matched", false)) {
                String id = item.optString("id", "");
                if (!id.isEmpty()) return id;
            }
        }
        return null;
    }

    private LanClient getOrCreateLanClient(JSONObject pairing) throws Exception {
        String key = pairing.optString("host", "") + ":" + pairing.optInt("port", 0) + ":"
                + pairing.optString("fingerprint", "") + ":" + pairing.optString("token", "");
        synchronized (lanLock) {
            if (cachedLanClient == null || !key.equals(cachedLanKey)) {
                LanClient prev = cachedLanClient;
                cachedLanClient = new LanClient(pairing);
                cachedLanKey = key;
                if (prev != null) prev.close();
            }
            return cachedLanClient;
        }
    }

    private static String readBoundedResponseString(Response response, long maxBytes) throws IOException {
        if (response.body() == null) return null;
        if (response.body().contentLength() > maxBytes) return null;
        byte[] raw = response.peekBody(maxBytes + 1).bytes();
        if (raw.length > maxBytes) return null;
        return new String(raw, java.nio.charset.StandardCharsets.UTF_8);
    }

    @Nullable
    private JSONObject fetchLanJson(String path) {
        if (destroyed || Thread.currentThread().isInterrupted()) return null;
        PairingStore store = new PairingStore(this);
        JSONObject pairing = store.load();
        if (pairing == null) return null;
        LanClient client = null;
        try {
            client = getOrCreateLanClient(pairing);
            try (Response response = client.get(path)) {
                String body = readBoundedResponseString(response, 2 * 1024 * 1024L);
                return body == null ? null : new JSONObject(body);
            }
        } catch (LanClient.HttpStatusException statusFailure) {
            return null;
        } catch (IOException networkFailure) {
            if (destroyed || Thread.currentThread().isInterrupted()) return null;
            try {
                String fingerprint = pairing.optString("fingerprint", "");
                LanClient.DiscoveryResult found = LanClient.discover(fingerprint);
                if (found == null || destroyed || Thread.currentThread().isInterrupted()) return null;
                JSONObject updated = new JSONObject(pairing.toString());
                updated.put("host", found.host).put("port", found.port);
                LanClient probe = new LanClient(updated);
                boolean adopted = false;
                try (Response retry = probe.get(path)) {
                    if (!retry.isSuccessful()) return null;
                    String body = readBoundedResponseString(retry, 2 * 1024 * 1024L);
                    if (body == null) return null;
                    LanClient stale = null;
                    JSONObject currentPairing = store.load();
                    if (currentPairing != null && fingerprint.equals(currentPairing.optString("fingerprint", ""))) {
                        JSONObject merged = new JSONObject(currentPairing.toString());
                        merged.put("host", found.host).put("port", found.port);
                        store.save(merged);
                        synchronized (lanLock) {
                            stale = cachedLanClient;
                            cachedLanClient = probe;
                            cachedLanKey = merged.optString("host", "") + ":" + merged.optInt("port", 0) + ":"
                                    + fingerprint + ":" + merged.optString("token", "");
                            adopted = true;
                        }
                    }
                    if (stale != null && stale != probe) stale.close();
                    return new JSONObject(body);
                } finally {
                    if (!adopted) probe.close();
                }
            } catch (Exception ignored) {
                return null;
            }
        } catch (Exception ignored) {
            return null;
        }
    }

    private static ParsedSubtitle parseJsonSubtitle(JSONObject json) {
        boolean timed = json.optBoolean("timed", false);
        JSONArray arr = json.optJSONArray("cues");
        if (arr == null || arr.length() == 0) {
            return new ParsedSubtitle(false, Collections.emptyList());
        }
        List<Cue> list = new ArrayList<>(arr.length());
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            long startMs = obj.optLong("startMs", 0L);
            long endMs = obj.isNull("endMs") ? -1L : obj.optLong("endMs", -1L);
            String text = obj.optString("text", "").trim();
            if (!text.isEmpty()) {
                list.add(new Cue(startMs, endMs, text));
            }
        }
        return new ParsedSubtitle(timed && !list.isEmpty(), list);
    }

    private int findFocusCueIndex(long positionMs) {
        if (!currentTimed || currentCues.isEmpty()) return -1;
        int active = -1;
        int latestStarted = -1;
        for (int i = currentCues.size() - 1; i >= 0; i--) {
            Cue cue = currentCues.get(i);
            if (cue.startMs >= 0 && cue.startMs <= positionMs + 80L) {
                if (latestStarted < 0) latestStarted = i;
                if (cue.endMs < 0 || positionMs <= cue.endMs + 150L) {
                    active = i;
                    break;
                }
            }
        }
        return active >= 0 ? active : (latestStarted >= 0 ? latestStarted : 0);
    }

    private void stepCue(int delta) {
        if (mediaController == null || !currentTimed || currentCues.isEmpty()) return;
        long posMs = Math.max(0L, mediaController.getCurrentPosition());
        int target;
        if (delta > 0 && posMs < currentCues.get(0).startMs) {
            target = 0;
        } else {
            int focus = findFocusCueIndex(posMs);
            target = focus < 0
                    ? 0
                    : Math.max(0, Math.min(currentCues.size() - 1, focus + delta));
        }
        Cue cue = currentCues.get(target);
        if (cue.startMs >= 0) {
            mediaController.seekTo(cue.startMs);
            refreshLyricsDisplay();
        }
    }

    private void applyOverlayTexts(@Nullable String prevLine, String primary, @Nullable String secondary, @Nullable String nextLine) {
        String safePrev = prevLine == null ? "" : prevLine;
        if (!safePrev.equals(lastPrevCueText)) {
            lastPrevCueText = safePrev;
            if (safePrev.isEmpty()) {
                if (prevCueView.getVisibility() != View.GONE) prevCueView.setVisibility(View.GONE);
            } else {
                prevCueView.setText(safePrev);
                if (prevCueView.getVisibility() != View.VISIBLE) prevCueView.setVisibility(View.VISIBLE);
            }
        }
        String safePrimary = primary == null ? "" : primary;
        if (!safePrimary.equals(lastPrimaryText)) {
            lastPrimaryText = safePrimary;
            primaryView.setText(safePrimary);
        }
        String safeSecondary = secondary == null ? "" : secondary;
        if (!safeSecondary.equals(lastTranslationText)) {
            lastTranslationText = safeSecondary;
            if (safeSecondary.isEmpty()) {
                if (translationView.getVisibility() != View.GONE) translationView.setVisibility(View.GONE);
            } else {
                translationView.setText(safeSecondary);
                if (translationView.getVisibility() != View.VISIBLE) translationView.setVisibility(View.VISIBLE);
            }
        }
        String safeNext = nextLine == null ? "" : nextLine;
        if (!safeNext.equals(lastNextCueText)) {
            lastNextCueText = safeNext;
            if (safeNext.isEmpty()) {
                if (nextCueView.getVisibility() != View.GONE) nextCueView.setVisibility(View.GONE);
            } else {
                nextCueView.setText(safeNext);
                if (nextCueView.getVisibility() != View.VISIBLE) nextCueView.setVisibility(View.VISIBLE);
            }
        }
    }

    private void refreshLyricsDisplay() {
        if (destroyed || prevCueView == null || primaryView == null || translationView == null || nextCueView == null) return;
        boolean canStep = mediaController != null && currentTimed && !currentCues.isEmpty();
        long posMs = mediaController == null ? 0L : Math.max(0L, mediaController.getCurrentPosition());

        if (currentCues.isEmpty()) {
            String fallback = currentTrackTitle.isEmpty() ? "音境 · OnKyou" : currentTrackTitle;
            applyOverlayTexts(null, fallback, null, null);
            updateCueStepButtons(false, 0);
            maybeUpdateNotifBody(fallback);
            return;
        }

        if (!currentTimed) {
            Cue first = currentCues.get(0);
            String title = first.primary.isEmpty() ? (currentTrackTitle.isEmpty() ? "音境 · OnKyou" : currentTrackTitle) : first.primary;
            applyOverlayTexts(null, title, first.secondary, null);
            updateCueStepButtons(false, 0);
            maybeUpdateNotifBody(first.primary);
            return;
        }

        int focus = Math.max(0, findFocusCueIndex(posMs));
        Cue cur = currentCues.get(focus);
        boolean showPrev = "prev".equals(compactContext);
        String prevLine = showPrev && focus > 0 ? currentCues.get(focus - 1).previewLine() : null;
        String nextLine = !showPrev && focus + 1 < currentCues.size() ? currentCues.get(focus + 1).previewLine() : null;
        applyOverlayTexts(prevLine, cur.primary, cur.secondary, nextLine);

        updateCueStepButtons(canStep, focus);
        maybeUpdateNotifBody(cur.primary);
    }

    private void updateCueStepButtons(boolean canStep, int focus) {
        if (prevCueBtn != null) {
            boolean enabled = canStep && (focus > 0 || (mediaController != null && mediaController.getCurrentPosition() > currentCues.get(0).startMs + 120L));
            prevCueBtn.setEnabled(enabled);
            prevCueBtn.setAlpha(enabled ? 1f : 0.35f);
        }
        if (nextCueBtn != null) {
            boolean enabled = canStep && focus < currentCues.size() - 1;
            nextCueBtn.setEnabled(enabled);
            nextCueBtn.setAlpha(enabled ? 1f : 0.35f);
        }
    }

    private void maybeUpdateNotifBody(String body) {
        if (destroyed || body == null || body.equals(lastNotifBody)) return;
        lastNotifBody = body;
        updateNotification();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private float dpF(float value) {
        return value * getResources().getDisplayMetrics().density;
    }

    private static final class StrokedLyricsTextView extends AppCompatTextView {
        private float strokeWidthPx;
        private int strokeColor = THEME_DARK_PINK.stroke;
        private int fillColor = THEME_DARK_PINK.primary;
        private int glowColor = THEME_DARK_PINK.shadow;
        private boolean suppressInvalidate;

        StrokedLyricsTextView(Context context) {
            super(context);
            setIncludeFontPadding(false);
        }

        void setStrokeStyle(float strokeWidthPx, int strokeColor, int fillColor, int glowColor) {
            this.strokeWidthPx = strokeWidthPx;
            this.strokeColor = strokeColor;
            this.fillColor = fillColor;
            this.glowColor = glowColor;
            setTextColor(fillColor);
            invalidate();
        }

        @Override public void invalidate() {
            if (!suppressInvalidate) super.invalidate();
        }

        @Override protected void onDraw(Canvas canvas) {
            TextPaint paint = getPaint();
            ColorStateList originalColors = getTextColors();
            Paint.Style oldStyle = paint.getStyle();
            float oldStroke = paint.getStrokeWidth();
            Paint.Join oldJoin = paint.getStrokeJoin();

            suppressInvalidate = true;
            try {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(strokeWidthPx);
                paint.setStrokeJoin(Paint.Join.ROUND);
                paint.setShadowLayer(0f, 0f, 0f, Color.TRANSPARENT);
                setTextColor(strokeColor);
                super.onDraw(canvas);

                paint.setStyle(Paint.Style.FILL);
                paint.setStrokeWidth(oldStroke);
                paint.setStrokeJoin(oldJoin);
                paint.setShadowLayer(strokeWidthPx * 1.4f, 0f, strokeWidthPx * 0.45f, glowColor);
                setTextColor(originalColors != null ? originalColors.getDefaultColor() : fillColor);
                super.onDraw(canvas);
            } finally {
                paint.setStyle(oldStyle);
                paint.setStrokeWidth(oldStroke);
                paint.setStrokeJoin(oldJoin);
                paint.setShadowLayer(getShadowRadius(), getShadowDx(), getShadowDy(), getShadowColor());
                if (originalColors != null) setTextColor(originalColors);
                suppressInvalidate = false;
            }
        }
    }

    private static final class VectorIconDrawable extends Drawable {
        static final int ICON_PREV_TRACK = 1;
        static final int ICON_PLAY = 2;
        static final int ICON_PAUSE = 3;
        static final int ICON_NEXT_TRACK = 4;
        static final int ICON_PREV_CUE = 5;
        static final int ICON_NEXT_CUE = 6;
        static final int ICON_FONT_MINUS = 7;
        static final int ICON_FONT_PLUS = 8;
        static final int ICON_LOCK = 9;
        static final int ICON_CONTEXT_NEXT = 10;
        static final int ICON_CONTEXT_PREV = 11;

        private final float density;
        private int iconType;
        private int color;
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final RectF rect = new RectF();

        VectorIconDrawable(Context context, int iconType, int color) {
            this.density = context.getResources().getDisplayMetrics().density;
            this.iconType = iconType;
            this.color = color;
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setStrokeCap(Paint.Cap.ROUND);
            strokePaint.setStrokeJoin(Paint.Join.ROUND);
            strokePaint.setStrokeWidth(1.65f * density);
            fillPaint.setStyle(Paint.Style.FILL);
        }

        void setIconType(int iconType) {
            this.iconType = iconType;
            invalidateSelf();
        }

        void setColor(int color) {
            this.color = color;
            invalidateSelf();
        }

        @Override public int getIntrinsicWidth() {
            return Math.round(16f * density);
        }

        @Override public int getIntrinsicHeight() {
            return Math.round(16f * density);
        }

        @Override public void draw(@NonNull Canvas canvas) {
            Rect b = getBounds();
            float size = Math.min(b.width(), b.height());
            if (size <= 0f) return;
            float ox = b.exactCenterX() - size / 2f;
            float oy = b.exactCenterY() - size / 2f;
            float s = size / 16f;

            strokePaint.setColor(color);
            fillPaint.setColor(color);
            path.reset();

            switch (iconType) {
                case ICON_PREV_TRACK:
                    canvas.drawLine(ox + 3.2f * s, oy + 3.5f * s, ox + 3.2f * s, oy + 12.5f * s, strokePaint);
                    path.moveTo(ox + 12.6f * s, oy + 3.6f * s);
                    path.lineTo(ox + 5.6f * s, oy + 8.0f * s);
                    path.lineTo(ox + 12.6f * s, oy + 12.4f * s);
                    path.close();
                    canvas.drawPath(path, fillPaint);
                    break;
                case ICON_PLAY:
                    path.moveTo(ox + 4.8f * s, oy + 3.2f * s);
                    path.lineTo(ox + 12.6f * s, oy + 8.0f * s);
                    path.lineTo(ox + 4.8f * s, oy + 12.8f * s);
                    path.close();
                    canvas.drawPath(path, fillPaint);
                    break;
                case ICON_PAUSE:
                    rect.set(ox + 4.0f * s, oy + 3.4f * s, ox + 6.4f * s, oy + 12.6f * s);
                    canvas.drawRoundRect(rect, 1.0f * s, 1.0f * s, fillPaint);
                    rect.set(ox + 9.6f * s, oy + 3.4f * s, ox + 12.0f * s, oy + 12.6f * s);
                    canvas.drawRoundRect(rect, 1.0f * s, 1.0f * s, fillPaint);
                    break;
                case ICON_NEXT_TRACK:
                    path.moveTo(ox + 3.4f * s, oy + 3.6f * s);
                    path.lineTo(ox + 10.4f * s, oy + 8.0f * s);
                    path.lineTo(ox + 3.4f * s, oy + 12.4f * s);
                    path.close();
                    canvas.drawPath(path, fillPaint);
                    canvas.drawLine(ox + 12.8f * s, oy + 3.5f * s, ox + 12.8f * s, oy + 12.5f * s, strokePaint);
                    break;
                case ICON_PREV_CUE:
                    canvas.drawLine(ox + 4.0f * s, oy + 3.8f * s, ox + 12.0f * s, oy + 3.8f * s, strokePaint);
                    path.moveTo(ox + 4.4f * s, oy + 11.4f * s);
                    path.lineTo(ox + 8.0f * s, oy + 7.6f * s);
                    path.lineTo(ox + 11.6f * s, oy + 11.4f * s);
                    canvas.drawPath(path, strokePaint);
                    break;
                case ICON_NEXT_CUE:
                    path.moveTo(ox + 4.4f * s, oy + 4.6f * s);
                    path.lineTo(ox + 8.0f * s, oy + 8.4f * s);
                    path.lineTo(ox + 11.6f * s, oy + 4.6f * s);
                    canvas.drawPath(path, strokePaint);
                    canvas.drawLine(ox + 4.0f * s, oy + 12.2f * s, ox + 12.0f * s, oy + 12.2f * s, strokePaint);
                    break;
                case ICON_FONT_MINUS:
                    canvas.drawLine(ox + 3.6f * s, oy + 8.0f * s, ox + 12.4f * s, oy + 8.0f * s, strokePaint);
                    break;
                case ICON_FONT_PLUS:
                    canvas.drawLine(ox + 3.6f * s, oy + 8.0f * s, ox + 12.4f * s, oy + 8.0f * s, strokePaint);
                    canvas.drawLine(ox + 8.0f * s, oy + 3.6f * s, ox + 8.0f * s, oy + 12.4f * s, strokePaint);
                    break;
                case ICON_LOCK:
                    rect.set(ox + 3.6f * s, oy + 7.2f * s, ox + 12.4f * s, oy + 13.0f * s);
                    canvas.drawRoundRect(rect, 1.5f * s, 1.5f * s, strokePaint);
                    rect.set(ox + 5.2f * s, oy + 2.8f * s, ox + 10.8f * s, oy + 10.2f * s);
                    canvas.drawArc(rect, 180f, 180f, false, strokePaint);
                    break;
                case ICON_CONTEXT_NEXT: {
                    float prevWidth = strokePaint.getStrokeWidth();
                    int prevAlpha = strokePaint.getAlpha();
                    strokePaint.setStrokeWidth(2.1f * density);
                    canvas.drawLine(ox + 2.5f * s, oy + 5.0f * s, ox + 13.5f * s, oy + 5.0f * s, strokePaint);
                    strokePaint.setStrokeWidth(1.3f * density);
                    strokePaint.setAlpha(Math.round(prevAlpha * 0.72f));
                    canvas.drawLine(ox + 5.6f * s, oy + 8.0f * s, ox + 10.4f * s, oy + 8.0f * s, strokePaint);
                    strokePaint.setAlpha(Math.round(prevAlpha * 0.48f));
                    canvas.drawLine(ox + 4.2f * s, oy + 11.4f * s, ox + 11.8f * s, oy + 11.4f * s, strokePaint);
                    strokePaint.setStrokeWidth(prevWidth);
                    strokePaint.setAlpha(prevAlpha);
                    break;
                }
                case ICON_CONTEXT_PREV: {
                    float prevWidth = strokePaint.getStrokeWidth();
                    int prevAlpha = strokePaint.getAlpha();
                    strokePaint.setStrokeWidth(1.3f * density);
                    strokePaint.setAlpha(Math.round(prevAlpha * 0.48f));
                    canvas.drawLine(ox + 4.2f * s, oy + 4.8f * s, ox + 11.8f * s, oy + 4.8f * s, strokePaint);
                    strokePaint.setStrokeWidth(2.1f * density);
                    strokePaint.setAlpha(prevAlpha);
                    canvas.drawLine(ox + 2.5f * s, oy + 9.2f * s, ox + 13.5f * s, oy + 9.2f * s, strokePaint);
                    strokePaint.setStrokeWidth(1.3f * density);
                    strokePaint.setAlpha(Math.round(prevAlpha * 0.72f));
                    canvas.drawLine(ox + 5.6f * s, oy + 12.2f * s, ox + 10.4f * s, oy + 12.2f * s, strokePaint);
                    strokePaint.setStrokeWidth(prevWidth);
                    strokePaint.setAlpha(prevAlpha);
                    break;
                }
                default:
                    break;
            }
        }

        @Override public void setAlpha(int alpha) {
            strokePaint.setAlpha(alpha);
            fillPaint.setAlpha(alpha);
        }

        @Override public void setColorFilter(@Nullable ColorFilter colorFilter) {
            strokePaint.setColorFilter(colorFilter);
            fillPaint.setColorFilter(colorFilter);
        }

        @Override public int getOpacity() {
            return PixelFormat.TRANSLUCENT;
        }
    }
}
