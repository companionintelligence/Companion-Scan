package com.companionintelligence.scan;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.webkit.WebView;

/**
 * Which app gives this phone its WebView, so the page that asks for a newer one (mobile/webview-update.html) names the
 * app to update. On Android 7 to 9 the WebView comes from Chrome while Chrome is on, and updating Android System
 * WebView doesn't help there (#966).
 */
final class WebViewProvider {
    static final String CHROME = "com.android.chrome";

    private WebViewProvider() {}

    /** The update page's fragment for a WebView from this package, or null for the page as it is (Android System WebView). */
    static String updatePageFragment(String providerPackage) {
        return CHROME.equals(providerPackage) ? "chrome" : null;
    }

    /** The package this phone's WebView comes from, or null when Android doesn't say. */
    @SuppressLint("WebViewApiAvailability")
    static String current(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            return info == null ? null : info.packageName;
        }
        // Android 7 has no API for it. Developer options keep the choice in this setting, which stays set when that app is
        // turned off: Android then takes another, Chrome first while it is on.
        PackageManager pm = context.getPackageManager();
        String chosen = Settings.Global.getString(context.getContentResolver(), "webview_provider");
        return android7Provider(chosen, chosen != null && enabled(pm, chosen), enabled(pm, CHROME));
    }

    /** Android 7's WebView package: the one chosen in Developer options while it is on, else Chrome while it is on. */
    static String android7Provider(String chosen, boolean chosenEnabled, boolean chromeEnabled) {
        if (chosen != null && !chosen.isEmpty() && chosenEnabled) return chosen;
        return chromeEnabled ? CHROME : null;
    }

    private static boolean enabled(PackageManager pm, String packageName) {
        try {
            ApplicationInfo info = pm.getApplicationInfo(packageName, 0);
            return info.enabled;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
}
