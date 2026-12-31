package com.companionintelligence.scan;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class WebViewProviderTest {
    @Test public void aWebViewFromChromeOpensTheUpdatePageAtChrome() {
        assertEquals("chrome", WebViewProvider.updatePageFragment("com.android.chrome"));
    }

    @Test public void android7NamesChromeWheneverItIsInstalled() {
        // Capacitor's check reads Chrome's version on Android 7 whenever Chrome is installed, turned on or off.
        assertEquals("com.android.chrome", WebViewProvider.android7Provider(true));
        // Without Chrome the check reads another WebView, and the page keeps naming Android System WebView.
        assertNull(WebViewProvider.android7Provider(false));
    }

    @Test public void everyOtherWebViewKeepsThePageAsItIs() {
        for (String provider : new String[] { null, "", "com.google.android.webview", "com.android.webview",
            "com.huawei.webview", "com.amazon.webview.chromium", "com.android.chrome.evil" }) {
            assertNull(provider, WebViewProvider.updatePageFragment(provider));
        }
    }
}
