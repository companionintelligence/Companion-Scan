package com.companionintelligence.scan;

import android.Manifest;
import android.net.Uri;
import android.os.Build;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.util.PermissionHelper;

/**
 * Capacitor's chrome client, with the WebView's camera, microphone and location questions put to Android one at a
 * time (WebPermissionQueue). Capacitor 8's own client gives every question one shared listener. A page that asks for
 * location and the camera at once (Places around you, src/ar/locar-viewer.ts) then had the location answer run the
 * camera's listener a second time. Its grant() threw "Either grant() or deny() has been already called." and the app
 * closed.
 *
 * The rest (file choosers, dialogs, the console) stays Capacitor's. Only the bundled app may ask for permissions:
 * the camera for video, the microphone for audio, fine and coarse location for a position. One already granted is
 * answered at once without waiting for a question on screen, and so is approximate location alone since Android 12.
 */
public class ScanWebChromeClient extends BridgeWebChromeClient {
    private static final String[] LOCATION = { Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION };
    private static final String[] COARSE_LOCATION = { Manifest.permission.ACCESS_COARSE_LOCATION };
    private static final String[] FINE_LOCATION = { Manifest.permission.ACCESS_FINE_LOCATION };

    private final Bridge bridge;
    private ActivityResultLauncher<String[]> launcher;
    private final WebPermissionQueue queue = new WebPermissionQueue((permissions) -> launcher.launch(permissions));
    /**
     * The location question the WebView has open and not yet answered, or null. The WebView puts one at a time and
     * takes it back with onGeolocationPermissionsHidePrompt, which names none.
     */
    private GeolocationPermissions.Callback locationAsked;
    /** The origin locationAsked was asked for, which its answer names. */
    private String locationOrigin;

    /** Made in MainActivity.onCreate, while results can still be registered for. */
    public ScanWebChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        launcher = bridge.registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), queue::answered);
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                pageStarted();
            }
        });
    }

    @Override
    public void onPermissionRequest(final PermissionRequest request) {
        Uri origin = request.getOrigin();
        WebPermissionPolicy.Capture capture = WebPermissionPolicy.capture(origin == null ? null : origin.toString(), request.getResources());
        if (capture == null) {
            request.deny();
            return;
        }
        if (PermissionHelper.hasPermissions(bridge.getContext(), capture.permissions())) {
            request.grant(capture.resources());
            return;
        }
        queue.ask(request, capture.permissions(), (granted) -> {
            if (granted) request.grant(capture.resources());
            else request.deny();
        });
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        queue.cancel(request);
        super.onPermissionRequestCanceled(request);
    }

    @Override
    public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
        if (!WebPermissionPolicy.appOrigin(origin)) {
            callback.invoke(origin, false, false);
            return;
        }
        // Approximate location alone is answered here too: asking Android again would show its switch to precise (#965).
        if (locationEnough()) {
            callback.invoke(origin, true, false);
            return;
        }
        // Set before ask(): Android can answer a dropped request from inside it.
        locationAsked = callback;
        locationOrigin = origin;
        queue.ask(callback, LOCATION, (granted) -> {
            // Cleared before invoke(), which can put the WebView's next location question here at once.
            if (locationAsked == callback) {
                locationAsked = null;
                locationOrigin = null;
            }
            // Since Android 12 the person may allow approximate location only: the page then gets that.
            callback.invoke(origin, granted || locationEnough(), false);
        });
    }

    /**
     * The WebView took its open location question back. A question still waiting is dropped, so Android never shows it.
     * If Android already shows it, its answer is dropped. WebView 124 doesn't call this when a new page starts:
     * pageStarted covers that.
     */
    @Override
    public void onGeolocationPermissionsHidePrompt() {
        if (locationAsked != null) queue.cancel(locationAsked);
        locationAsked = null;
        locationOrigin = null;
        super.onGeolocationPermissionsHidePrompt();
    }

    /**
     * A new page started in the WebView. The WebView keeps the old page's location question open and shows only the
     * first one it has open. So one still waiting here behind another question is answered no, without asking Android.
     * Dropped, it would hold back every later location question of this WebView. One Android shows now keeps its
     * answer.
     */
    private void pageStarted() {
        GeolocationPermissions.Callback callback = locationAsked;
        String origin = locationOrigin;
        if (callback == null || !queue.withdraw(callback)) return;
        // Cleared before invoke(), which can put the WebView's next location question here at once.
        locationAsked = null;
        locationOrigin = null;
        callback.invoke(origin, false, false);
    }

    /** Fine and coarse location, or approximate alone since Android 12 (WebPermissionPolicy.locationEnough). */
    private boolean locationEnough() {
        return WebPermissionPolicy.locationEnough(
            PermissionHelper.hasPermissions(bridge.getContext(), FINE_LOCATION),
            PermissionHelper.hasPermissions(bridge.getContext(), COARSE_LOCATION),
            Build.VERSION.SDK_INT);
    }
}
