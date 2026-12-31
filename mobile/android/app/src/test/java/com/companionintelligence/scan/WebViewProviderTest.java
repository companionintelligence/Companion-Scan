package com.companionintelligence.scan;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class WebViewProviderTest {
    @Test public void aWebViewFromChromeOpensTheUpdatePageAtChrome() {
        assertEquals("chrome", WebViewProvider.updatePageFragment("com.android.chrome"));
    }

    @Test public void android7TakesItsChoiceWhileItIsOnAndElseChrome() {
        assertEquals("com.android.chrome", WebViewProvider.android7Provider("com.android.chrome", true, true));
        assertEquals("com.google.android.webview", WebViewProvider.android7Provider("com.google.android.webview", true, true));
        // Chrome chosen and then turned off: the setting still names it, and Android runs Android System WebView.
        assertNull(WebViewProvider.android7Provider("com.android.chrome", false, false));
        // Nothing chosen, or a choice that is off: Chrome while it is on.
        assertEquals("com.android.chrome", WebViewProvider.android7Provider(null, false, true));
        assertEquals("com.android.chrome", WebViewProvider.android7Provider("", false, true));
        assertEquals("com.android.chrome", WebViewProvider.android7Provider("com.google.android.webview", false, true));
        assertNull(WebViewProvider.android7Provider(null, false, false));
    }

    @Test public void everyOtherWebViewKeepsThePageAsItIs() {
        for (String provider : new String[] { null, "", "com.google.android.webview", "com.android.webview",
            "com.huawei.webview", "com.amazon.webview.chromium", "com.android.chrome.evil" }) {
            assertNull(provider, WebViewProvider.updatePageFragment(provider));
        }
    }
}
