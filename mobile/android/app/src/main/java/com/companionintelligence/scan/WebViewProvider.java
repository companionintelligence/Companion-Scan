package com.companionintelligence.scan;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.WebView;

/**
 * Which app a newer WebView has to come from, so the page that asks for one (mobile/webview-update.html) names the app
 * to update. On Android 8 and 9 the WebView comes from Chrome while Chrome is on. On Android 7 Capacitor's version
 * check reads Chrome whenever Chrome is installed. Updating Android System WebView doesn't help in either case (#966).
 */
final class WebViewProvider {
    static final String CHROME = "com.android.chrome";

    private WebViewProvider() {}

    /** The update page's fragment for a WebView from this package, or null for the page as it is (Android System WebView). */
    static String updatePageFragment(String providerPackage) {
        return CHROME.equals(providerPackage) ? "chrome" : null;
    }

    /** The package Capacitor's version check measured on this phone, or null when it isn't one the page names. */
    @SuppressLint("WebViewApiAvailability")
    static String current(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            return info == null ? null : info.packageName;
        }
        // Android 7 has no API for it. Capacitor's check (Bridge.isMinimumWebViewInstalled) reads Chrome's version there
        // whenever Chrome is installed, on or off, and whichever app Developer options chose. Only a newer Chrome gets
        // past it, so the page names Chrome. Google Play's page for a Chrome that is turned off offers to turn it on.
        return android7Provider(installed(context.getPackageManager(), CHROME));
    }

    /** Android 7's package to name: Chrome while it is installed, since that is what Capacitor's check measures. */
    static String android7Provider(boolean chromeInstalled) {
        return chromeInstalled ? CHROME : null;
    }

    private static boolean installed(PackageManager pm, String packageName) {
        try {
            pm.getApplicationInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
}
