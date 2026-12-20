package app.onkyou.mobile;

import com.getcapacitor.BridgeActivity;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.ColorUtils;
import androidx.core.view.WindowInsetsControllerCompat;

public class MainActivity extends BridgeActivity {
    private int systemBarBackground = Color.rgb(29, 23, 32);

    @Override
    public void onCreate(Bundle savedInstanceState) {
        setTheme(R.style.AppTheme_NoActionBar);
        EdgeToEdge.enable(this);
        registerPlugin(OnKyouMobilePlugin.class);
        super.onCreate(savedInstanceState);
        setSystemBarBackground(systemBarBackground);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView() != null) bridge.triggerWindowJSEvent("onkyou:back");
                else moveTaskToBack(true);
            }
        });
    }

    public void setSystemBarBackground(int color) {
        systemBarBackground = color;
        Window window = getWindow();
        window.setBackgroundDrawable(new ColorDrawable(color));
        window.getDecorView().setBackgroundColor(color);
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(color);
            if (bridge.getWebView().getParent() instanceof View) {
                ((View) bridge.getWebView().getParent()).setBackgroundColor(color);
            }
        }
        boolean isLight = ColorUtils.calculateLuminance(color) > 0.5;
        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(isLight);
        controller.setAppearanceLightNavigationBars(isLight);
        if (Build.VERSION.SDK_INT < 35) {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(color);
            window.setNavigationBarColor(color);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        setSystemBarBackground(systemBarBackground);
    }
}
