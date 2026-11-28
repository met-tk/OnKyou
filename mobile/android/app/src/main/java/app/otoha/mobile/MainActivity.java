package app.otoha.mobile;

import com.getcapacitor.BridgeActivity;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;

public class MainActivity extends BridgeActivity {
    private int systemBarBackground = Color.rgb(29, 23, 32);

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OtohaMobilePlugin.class);
        super.onCreate(savedInstanceState);
        setSystemBarBackground(systemBarBackground);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (bridge != null) bridge.triggerWindowJSEvent("otoha:back");
                else moveTaskToBack(true);
            }
        });
    }

    public void setSystemBarBackground(int color) {
        systemBarBackground = color;
        Window window = getWindow();
        window.getDecorView().setBackgroundColor(color);
        if (Build.VERSION.SDK_INT < 35) {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(color);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        setSystemBarBackground(systemBarBackground);
    }
}
