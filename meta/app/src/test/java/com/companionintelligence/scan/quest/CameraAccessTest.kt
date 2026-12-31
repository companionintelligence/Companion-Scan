package com.companionintelligence.scan.quest

import android.Manifest
import com.companionintelligence.scan.quest.CameraAccess.HEADSET_CAMERA
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CameraAccessTest {
    private fun missing(vararg granted: String, openRefused: Boolean = false) =
        CameraAccess.missing(openRefused) { it in granted }

    @Test fun theFirstQuestionIsForTheHeadsetCameraAlone() {
        assertEquals(HEADSET_CAMERA, missing())
        assertEquals(HEADSET_CAMERA, missing(openRefused = true))
    }

    @Test fun aVirtualCameraAloneStillNeedsTheHeadsetCamera() =
        assertEquals(HEADSET_CAMERA, missing(Manifest.permission.CAMERA))

    @Test fun theHeadsetCameraIsEnoughUnlessTheCameraRefusesToOpen() {
        assertNull(missing(HEADSET_CAMERA))
        assertEquals(Manifest.permission.CAMERA, missing(HEADSET_CAMERA, openRefused = true))
        assertNull(missing(HEADSET_CAMERA, Manifest.permission.CAMERA, openRefused = true))
    }
}
