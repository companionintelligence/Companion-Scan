package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.sin

/**
 * Directions of recorded views, used only to guide the wearer. Pitch alone cannot verify the
 * visible surfaces, the eventual upload or a room measurement. Forget directions after a recenter.
 */
data class CaptureAngles(val down: Boolean = false, val up: Boolean = false, val epoch: Int = 0) {
    fun including(cameraInScene: RigidPose, frameEpoch: Int): CaptureAngles {
        if (frameEpoch < epoch) return this
        val previous = if (frameEpoch == epoch) this else CaptureAngles(epoch = frameEpoch)
        // The Spatial SDK camera looks along +Z. Only its vertical component matters for pitch.
        val y = cameraInScene.rotation.rotate(Vec3.Z).y
        return when {
            y <= -TILT -> previous.copy(down = true)
            y >= TILT -> previous.copy(up = true)
            else -> previous
        }
    }

    private companion object {
        // Require a deliberate tilt past ordinary head bobbing.
        val TILT = sin(Math.toRadians(35.0))
    }
}
