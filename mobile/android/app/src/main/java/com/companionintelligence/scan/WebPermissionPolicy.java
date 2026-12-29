package com.companionintelligence.scan;

import android.Manifest;
import android.webkit.PermissionRequest;
import java.util.Arrays;
import java.util.List;

/** Only the bundled Capacitor app may ask for the phone's camera, microphone or location. */
final class WebPermissionPolicy {
    private WebPermissionPolicy() {}

    // mobile/capacitor.config.ts serves the bundled app at the default HTTPS localhost origin.
    // WebView can include the root slash. Never trust a host prefix or a different port.
    static boolean appOrigin(String origin) {
        return "https://localhost".equals(origin) || "https://localhost/".equals(origin) ||
            "https://localhost:443".equals(origin) || "https://localhost:443/".equals(origin);
    }

    record Capture(String[] permissions, String[] resources) {}

    /** Snapshot just the requested resources we can authorize. Never pass WebView's raw list to grant(). */
    static Capture capture(String origin, String[] requested) {
        if (!appOrigin(origin) || requested == null) return null;
        List<String> resources = Arrays.asList(requested);
        boolean camera = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        boolean microphone = resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
        if (!camera && !microphone) return null;
        if (camera && microphone) {
            return new Capture(
                new String[] { Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO },
                new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE, PermissionRequest.RESOURCE_AUDIO_CAPTURE }
            );
        }
        return camera
            ? new Capture(new String[] { Manifest.permission.CAMERA }, new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE })
            : new Capture(new String[] { Manifest.permission.RECORD_AUDIO }, new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
    }
}
