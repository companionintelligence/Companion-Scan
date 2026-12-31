package com.companionintelligence.scan.quest

import android.Manifest

/**
 * Which camera permission to ask for, one at a time.
 *
 * Horizon OS answers a question for android.permission.CAMERA with two boxes, virtual cameras (ticked) and headset
 * cameras (not ticked), also when HEADSET_CAMERA is asked for in the same call. Allow then grants a virtual camera
 * only (seen on Horizon OS 210). So the headset camera is asked for alone. It was enough to open the passthrough
 * camera there. Meta's pages disagree on whether CAMERA is needed as well, so it is asked for only when the camera
 * was refused although the headset camera is allowed.
 */
internal object CameraAccess {
    /** Passthrough Camera API permission (Horizon OS v74+). */
    const val HEADSET_CAMERA = "horizonos.permission.HEADSET_CAMERA"

    /** The one permission to ask for now, or null when nothing is missing. */
    fun missing(openRefused: Boolean, granted: (String) -> Boolean): String? = when {
        !granted(HEADSET_CAMERA) -> HEADSET_CAMERA
        openRefused && !granted(Manifest.permission.CAMERA) -> Manifest.permission.CAMERA
        else -> null
    }
}
