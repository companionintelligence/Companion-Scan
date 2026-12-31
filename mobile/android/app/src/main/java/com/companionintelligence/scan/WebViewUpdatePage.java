package com.companionintelligence.scan;

/**
 * Which app the page for an old WebView (mobile/webview-update.html) sends the person to. On most phones with Android 7 to 9
 * the WebView is Chrome's own, so there only a newer Chrome helps, and the page names it when it is opened at #chrome.
 */
final class WebViewUpdatePage {

    static final String CHROME = "com.android.chrome";

    private WebViewUpdatePage() {}

    /**
     * The address to open in place of {@code errorUrl}, the page Capacitor opened because the WebView is older than the app
     * needs, or null when what it opened is right: a WebView that is new enough, or one that doesn't come from Chrome.
     */
    static String addressFor(String errorUrl, boolean newEnough, String webViewPackage) {
        return errorUrl != null && !newEnough && CHROME.equals(webViewPackage) ? errorUrl + "#chrome" : null;
    }
}
