package com.primestream.app;

import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private volatile boolean immersiveActive = false;
    private int lastTopDp = -1;
    private int lastRightDp = -1;
    private int lastBottomDp = -1;
    private int lastLeftDp = -1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ImmersiveModePlugin.class);
        registerPlugin(LocalStreamProxyPlugin.class);
        EdgeToEdge.enable(
            this,
            SystemBarStyle.dark(Color.TRANSPARENT),
            SystemBarStyle.dark(Color.TRANSPARENT)
        );
        super.onCreate(savedInstanceState);

        getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor("#0b1118")));
        configureDisplayCutoutAndEdgeToEdge();
        applySystemBarsVisibility(false);
        installInsetsCssBridge();
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(Color.parseColor("#0b1118"));
            bridge.getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);
            if (bridge.getWebView().getParent() instanceof View) {
                View parent = (View) bridge.getWebView().getParent();
                parent.setBackgroundColor(Color.parseColor("#0b1118"));
                parent.setPadding(0, 0, 0, 0);
            }
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersiveActive) {
            applySystemBarsVisibility(true);
        }
    }

    public void applyPlayerImmersive(boolean enabled, boolean landscape, Runnable onDone) {
        runOnUiThread(() -> {
            immersiveActive = enabled;
            configureDisplayCutoutAndEdgeToEdge();
            if (enabled) {
                setRequestedOrientation(
                    landscape ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                );
                View decor = getWindow().getDecorView();
                decor.setPadding(0, 0, 0, 0);
                injectSafeAreaVars(0, 0, 0, 0);
                applySystemBarsVisibility(true);
            } else {
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                applySystemBarsVisibility(false);
                ViewCompat.requestApplyInsets(getWindow().getDecorView());
            }
            if (onDone != null) {
                onDone.run();
            }
        });
    }

    private void configureDisplayCutoutAndEdgeToEdge() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }
    }

    private void applySystemBarsVisibility(boolean hide) {
        Window window = getWindow();
        View decor = window.getDecorView();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller == null) return;
        controller.setAppearanceLightStatusBars(false);
        controller.setAppearanceLightNavigationBars(false);
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (hide) {
            decor.setPadding(0, 0, 0, 0);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    private void installInsetsCssBridge() {
        View decor = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            if (v.getPaddingTop() != 0 || v.getPaddingBottom() != 0 || v.getPaddingLeft() != 0 || v.getPaddingRight() != 0) {
                v.setPadding(0, 0, 0, 0);
            }
            View content = findViewById(android.R.id.content);
            if (content != null && (content.getPaddingTop() != 0 || content.getPaddingBottom() != 0 || content.getPaddingLeft() != 0 || content.getPaddingRight() != 0)) {
                content.setPadding(0, 0, 0, 0);
            }
            if (bridge != null && bridge.getWebView() != null && bridge.getWebView().getParent() instanceof View) {
                View p = (View) bridge.getWebView().getParent();
                if (p.getPaddingTop() != 0 || p.getPaddingBottom() != 0 || p.getPaddingLeft() != 0 || p.getPaddingRight() != 0) {
                    p.setPadding(0, 0, 0, 0);
                }
            }
            if (immersiveActive) {
                injectSafeAreaVars(0, 0, 0, 0);
                return insets;
            }
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            int topDp = Math.round(bars.top / density);
            int rightDp = Math.round(bars.right / density);
            int bottomDp = Math.round(bars.bottom / density);
            int leftDp = Math.round(bars.left / density);
            injectSafeAreaVars(topDp, rightDp, bottomDp, leftDp);
            return insets;
        });
    }

    private void injectSafeAreaVars(int top, int right, int bottom, int left) {
        if (top == lastTopDp && right == lastRightDp && bottom == lastBottomDp && left == lastLeftDp) {
            return;
        }
        lastTopDp = top;
        lastRightDp = right;
        lastBottomDp = bottom;
        lastLeftDp = left;
        if (bridge == null || bridge.getWebView() == null) return;
        WebView webView = bridge.getWebView();
        String js = String.format(
            Locale.US,
            "try{var r=document.documentElement.style;r.setProperty('--android-safe-top','%dpx');r.setProperty('--android-safe-right','%dpx');r.setProperty('--android-safe-bottom','%dpx');r.setProperty('--android-safe-left','%dpx');}catch(e){}",
            top,
            right,
            bottom,
            left
        );
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
