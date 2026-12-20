package com.companionintelligence.scan;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // A local plugin has to be registered before the bridge loads, so the web app can reach it.
        // ScanKeystore keeps the Companion Portal sign-in, sealed with a Keystore key (src/shared/portal-session.ts).
        registerPlugin(ScanKeystorePlugin.class);
        registerPlugin(ScanARPlugin.class);
        registerPlugin(ScanExportPlugin.class);
        registerPlugin(ScanDictationPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
