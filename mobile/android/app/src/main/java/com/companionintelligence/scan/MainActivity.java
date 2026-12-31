package com.companionintelligence.scan;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // A local plugin has to be registered before the bridge loads, so the web app can reach it.
        // ScanKeystore keeps the Companion Portal sign-in, sealed with a Keystore key (src/shared/portal-session.ts).
        registerPlugin(ScanKeystorePlugin.class);
        registerPlugin(ScanDeliveryPlugin.class);
        registerPlugin(ScanARPlugin.class);
        registerPlugin(ScanLocalPlugin.class);
        registerPlugin(ScanExportPlugin.class);
        registerPlugin(ScanDictationPlugin.class);
        super.onCreate(savedInstanceState);
        // The WebView's permission questions one at a time (ScanWebChromeClient): Capacitor's own client crashes the app
        // when a page asks for location and the camera together. No bridge means the phone has no WebView to ask.
        if (bridge != null) bridge.getWebView().setWebChromeClient(new ScanWebChromeClient(bridge));
        // A WebView too old for the app gets Capacitor's update page. When only a newer Chrome gets past the check (Android
        // 7 to 9), the page opens at #chrome so it names Chrome and links to it. Updating Android System WebView doesn't
        // help there (#966).
        if (bridge != null && !bridge.isMinimumWebViewInstalled() && bridge.getErrorUrl() != null) {
            String fragment = WebViewProvider.updatePageFragment(WebViewProvider.current(this));
            if (fragment != null) bridge.getWebView().loadUrl(bridge.getErrorUrl() + "#" + fragment);
        }
    }
}
