package com.companionintelligence.scan;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Which of its two ways the page for an old WebView opens. The page itself is in tests/mock-webview-update.spec.ts. */
public class WebViewUpdatePageTest {

    private static final String PAGE = "https://localhost/webview-update.html";

    @Test
    public void aPhoneWhoseWebViewComesFromChromeIsSentToChrome() {
        assertEquals(PAGE + "#chrome", WebViewUpdatePage.addressFor(PAGE, false, "com.android.chrome"));
    }

    @Test
    public void anyOtherWebViewKeepsTheWordsForAndroidSystemWebView() {
        assertNull(WebViewUpdatePage.addressFor(PAGE, false, "com.google.android.webview"));
        assertNull(WebViewUpdatePage.addressFor(PAGE, false, "com.android.webview"));
        assertNull("a phone that names none", WebViewUpdatePage.addressFor(PAGE, false, null));
    }

    @Test
    public void aNewEnoughWebViewIsLeftOnTheApp() {
        assertNull(WebViewUpdatePage.addressFor(PAGE, true, "com.android.chrome"));
        assertNull("a build with no such page", WebViewUpdatePage.addressFor(null, false, "com.android.chrome"));
    }

    @Test
    public void backClosesTheAppOnThisPageOnly() {
        assertTrue(WebViewUpdatePage.isShown(PAGE, PAGE));
        assertTrue(WebViewUpdatePage.isShown(PAGE + "#chrome", PAGE));
        assertFalse(WebViewUpdatePage.isShown("https://localhost/", PAGE));
        assertFalse(WebViewUpdatePage.isShown("https://localhost/viewer.html#room", PAGE));
        assertFalse("nothing loaded yet", WebViewUpdatePage.isShown(null, PAGE));
        assertFalse("a build with no such page", WebViewUpdatePage.isShown("https://localhost/", null));
    }
}
