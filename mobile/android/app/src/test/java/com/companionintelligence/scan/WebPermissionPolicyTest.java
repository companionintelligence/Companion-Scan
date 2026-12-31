package com.companionintelligence.scan;

import static android.Manifest.permission.CAMERA;
import static android.Manifest.permission.RECORD_AUDIO;
import static android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE;
import static android.webkit.PermissionRequest.RESOURCE_VIDEO_CAPTURE;
import static org.junit.Assert.*;

import java.util.Map;
import org.junit.Test;

public class WebPermissionPolicyTest {
    private static final String APP = "https://localhost";
    private static final String UNKNOWN = "android.webkit.resource.FUTURE_RESOURCE";

    @Test public void onlyTheBundledOriginCanAskForCaptureOrLocation() {
        for (String origin : new String[] { APP, APP + "/", APP + ":443", APP + ":443/" }) {
            assertTrue(WebPermissionPolicy.appOrigin(origin));
        }
        for (String origin : new String[] { null, "", "null", "http://localhost", APP + ":8080",
            APP + ".example.org", APP + "@example.org", "https://example.org", "file:///" }) {
            assertFalse(WebPermissionPolicy.appOrigin(origin));
            assertNull(WebPermissionPolicy.capture(origin, new String[] { RESOURCE_VIDEO_CAPTURE }));
        }
    }

    @Test public void emptyAndUnknownRequestsAreDeniedWithoutAnAndroidPrompt() {
        assertNull(WebPermissionPolicy.capture(APP, null));
        assertNull(WebPermissionPolicy.capture(APP, new String[0]));
        assertNull(WebPermissionPolicy.capture(APP, new String[] { UNKNOWN, "android.webkit.resource.PROTECTED_MEDIA_ID" }));
    }

    @Test public void eachResourceOnlyAsksForItsOwnAndroidPermission() {
        var video = WebPermissionPolicy.capture(APP, new String[] { RESOURCE_VIDEO_CAPTURE, UNKNOWN });
        assertArrayEquals(new String[] { CAMERA }, video.permissions());
        assertArrayEquals(new String[] { RESOURCE_VIDEO_CAPTURE }, video.resources());
        var audio = WebPermissionPolicy.capture(APP, new String[] { UNKNOWN, RESOURCE_AUDIO_CAPTURE });
        assertArrayEquals(new String[] { RECORD_AUDIO }, audio.permissions());
        assertArrayEquals(new String[] { RESOURCE_AUDIO_CAPTURE }, audio.resources());
    }

    @Test public void aQueuedRequestNeedsBothApprovalsAndNeverGrantsAnExtraResource() {
        String[] request = { RESOURCE_AUDIO_CAPTURE, UNKNOWN, RESOURCE_VIDEO_CAPTURE, RESOURCE_VIDEO_CAPTURE };
        var capture = WebPermissionPolicy.capture(APP, request);
        request[0] = UNKNOWN;
        assertArrayEquals(new String[] { RESOURCE_VIDEO_CAPTURE, RESOURCE_AUDIO_CAPTURE }, capture.resources());
        assertFalse(WebPermissionQueue.allGranted(capture.permissions(), Map.of(CAMERA, true)));
        assertFalse(WebPermissionQueue.allGranted(capture.permissions(), Map.of(CAMERA, true, RECORD_AUDIO, false)));
        assertTrue(WebPermissionQueue.allGranted(capture.permissions(), Map.of(CAMERA, true, RECORD_AUDIO, true)));
    }

    @Test public void approximateLocationAloneIsEnoughFromAndroid12() {
        assertTrue(WebPermissionPolicy.locationEnough(true, true, 30));
        assertTrue(WebPermissionPolicy.locationEnough(true, true, 37));
        // Approximate only: enough from API 31, where Android lets the person choose it. Asking again shows "switch to precise".
        assertTrue(WebPermissionPolicy.locationEnough(false, true, 31));
        assertTrue(WebPermissionPolicy.locationEnough(false, true, 37));
        assertFalse(WebPermissionPolicy.locationEnough(false, true, 30));
        assertFalse(WebPermissionPolicy.locationEnough(false, false, 37));
        assertFalse(WebPermissionPolicy.locationEnough(true, false, 37));
    }
}
