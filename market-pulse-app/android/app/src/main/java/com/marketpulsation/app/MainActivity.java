package com.marketpulsation.app;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // Closes the top dialog in www/index.html. Returns true if there was one.
    private static final String CLOSE_TOP_DIALOG = "!!(window.mpBack && window.mpBack())";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // The app is always dark, so the clock and battery icons are always light
        SystemBarStyle bars = SystemBarStyle.dark(Color.TRANSPARENT);
        EdgeToEdge.enable(this, bars, bars);

        // Back closes an open dialog first. With nothing open it goes to the home screen, and
        // the app stays in memory so an open trade is still there on return.
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView webView = getBridge() == null ? null : getBridge().getWebView();
                    if (webView == null) {
                        moveTaskToBack(true);
                        return;
                    }
                    webView.evaluateJavascript(CLOSE_TOP_DIALOG, (closed) -> {
                        if (!"true".equals(closed)) moveTaskToBack(true);
                    });
                }
            }
        );
    }
}
