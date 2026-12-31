package com.companionintelligence.scan;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // A local plugin has to be registered before the bridge loads, so the web app can reach it.
        // ScanKeystore keeps the sign-ins, sealed with a Keystore key (src/shared/portal-session.ts, shell-session-store.ts).
        registerPlugin(ScanKeystorePlugin.class);
        registerPlugin(ScanDeliveryPlugin.class);
        registerPlugin(ScanARPlugin.class);
        registerPlugin(ScanLocalPlugin.class);
        registerPlugin(ScanExportPlugin.class);
        registerPlugin(ScanDictationPlugin.class);
        super.onCreate(savedInstanceState);
        // The WebView's permission questions one at a time (ScanWebChromeClient): Capacitor's own client crashes the app
        // when a page asks for location and the camera together. No bridge means the phone has no WebView to ask.
        if (bridge == null) return;
        bridge.getWebView().setWebChromeClient(new ScanWebChromeClient(bridge));
        String update = WebViewUpdatePage.addressFor(bridge.getErrorUrl(), bridge.isMinimumWebViewInstalled(), webViewPackage());
        if (update != null) bridge.getWebView().loadUrl(update);
        // Back is the web app's (Capacitor's App plugin, src/ui/fp/back-stack.ts). The page for an old WebView is not the web
        // app and has nothing to go back to, so there Back closes the app. Opened again, it looks at the WebView anew.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (WebViewUpdatePage.isShown(bridge.getWebView().getUrl(), bridge.getErrorUrl())) {
                    finish();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    /** The app this phone's WebView comes from, as far as Capacitor's version check goes by it. Null when that isn't known. */
    private String webViewPackage() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo provider = WebView.getCurrentWebViewPackage();
            return provider == null ? null : provider.packageName;
        }
        // Android 7 has no such question. Capacitor goes by Chrome's version there wherever Chrome is installed, so only a
        // newer Chrome opens the app.
        try {
            return getPackageManager().getPackageInfo(WebViewUpdatePage.CHROME, 0).packageName;
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }
}
