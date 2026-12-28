package com.companionintelligence.scan;

import android.Manifest;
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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Capacitor's chrome client, with the WebView's camera, microphone and location questions put to Android one at a
 * time (WebPermissionQueue). Capacitor 8's own client gives every question one shared listener. A page that asks for
 * location and the camera at once (Places around you, src/ar/locar-viewer.ts) then had the location answer run the
 * camera's listener a second time. Its grant() threw "Either grant() or deny() has been already called." and the app
 * closed.
 *
 * The rest (file choosers, dialogs, the console) stays Capacitor's. Each question asks for what Capacitor's asked for:
 * the camera for video, the microphone for audio, fine and coarse location for a position. One already granted is
 * answered at once without waiting for a question on screen.
 */
public class ScanWebChromeClient extends BridgeWebChromeClient {
    private static final String[] LOCATION = { Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION };
    private static final String[] COARSE_LOCATION = { Manifest.permission.ACCESS_COARSE_LOCATION };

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
        List<String> asked = new ArrayList<>();
        List<String> resources = Arrays.asList(request.getResources());
        if (resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) asked.add(Manifest.permission.CAMERA);
        if (resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
            asked.add(Manifest.permission.MODIFY_AUDIO_SETTINGS);
            asked.add(Manifest.permission.RECORD_AUDIO);
        }
        String[] permissions = asked.toArray(new String[0]);
        if (permissions.length == 0 || PermissionHelper.hasPermissions(bridge.getContext(), permissions)) {
            request.grant(request.getResources());
            return;
        }
        queue.ask(request, permissions, (granted) -> {
            if (granted) request.grant(request.getResources());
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
        if (PermissionHelper.hasPermissions(bridge.getContext(), LOCATION)) {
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
            callback.invoke(origin, granted || approximateAllowed(), false);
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

    private boolean approximateAllowed() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && PermissionHelper.hasPermissions(bridge.getContext(), COARSE_LOCATION);
    }
}
