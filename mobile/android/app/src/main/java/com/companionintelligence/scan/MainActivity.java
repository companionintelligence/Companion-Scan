package com.companionintelligence.scan;

import android.os.Bundle;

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
        if (bridge != null) bridge.getWebView().setWebChromeClient(new ScanWebChromeClient(bridge));
    }
}
