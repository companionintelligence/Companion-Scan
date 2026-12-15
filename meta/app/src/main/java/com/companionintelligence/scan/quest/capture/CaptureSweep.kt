package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Eight level viewing directions and a lateral baseline. These are capture cues, never measured wall coverage. */
data class CaptureSweep(
    val epoch: Int = 0,
    private val origin: Vec3? = null,
    private val heading: Double = 0.0,
    private val mask: Int = 0,
    val translated: Boolean = false,
) {
    val directions: Int get() = mask.countOneBits()

    fun including(camera: RigidPose, frameEpoch: Int): CaptureSweep {
        if (frameEpoch < epoch) return this
        val prior = if (frameEpoch == epoch) this else CaptureSweep(epoch = frameEpoch)
        if (!camera.isFinite() || camera.rotation.norm() !in 0.5..1.5) return prior
        val ray = camera.rotation.normalized().rotate(Vec3.Z)
        if (abs(ray.y) > .5) return prior
        val angle = atan2(ray.x, ray.z)
        val start = prior.origin ?: return prior.copy(origin = camera.position, heading = angle, mask = 1)
        val sector = ((angle - prior.heading) * 4.0 / Math.PI).roundToInt() and 7
        val delta = camera.position - start
        return prior.copy(
            mask = prior.mask or (1 shl sector),
            translated = prior.translated || hypot(delta.x, delta.z) >= .30,
        )
    }

    fun guide(): String = when {
        directions == 0 -> "Turn slowly to include every wall. Keep part of the last view in sight."
        directions < 8 -> "Level views $directions/8. Turn slowly toward the next wall. Overlap each view."
        !translated -> "If clear, step sideways for a second angle. Keep the same object in view."
        else -> "All eight directions sampled. Revisit gaps and pause at the starting corner."
    }
}
