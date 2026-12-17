package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * Only observe accepted camera poses. View direction cannot establish that a surface was
 * measured or that two images depict the same object. The wearer can always finish.
 * Spatial SDK convention (+Z forward). Mirror OpenXR poses before calling including().
 */
data class CaptureSweep(
    val epoch: Int = 0,
    private val origin: Vec3? = null,
    private val heading: Double = 0.0,
    private val mask: Int = 0,
    val translated: Boolean = false,
    private val lastSector: Int = 0,
    private val floorOrigin: Vec3? = null,
    private val ceilingOrigin: Vec3? = null,
    val secondDown: Boolean = false,
    val secondUp: Boolean = false,
    private val waist: Boolean = false,
) {
    val directions: Int get() = mask.countOneBits()
    val angles: CaptureAngles get() = CaptureAngles(floorOrigin != null, ceilingOrigin != null, epoch)

    fun including(camera: RigidPose, frameEpoch: Int): CaptureSweep {
        if (frameEpoch < epoch) return this
        val prior = if (frameEpoch == epoch) this else CaptureSweep(epoch = frameEpoch)
        if (!camera.isFinite() || camera.rotation.norm() !in 0.5..1.5) return prior
        val ray = camera.rotation.normalized().rotate(Vec3.Z)
        val at = camera.position
        fun moved(from: Vec3?) = from != null && hypot(at.x - from.x, at.z - from.z) >= .30
        // Revisiting a seam from the same spot or just turning in place is insufficient.
        if (ray.y <= -CaptureAngles.TILT) return prior.copy(
            floorOrigin = prior.floorOrigin ?: at,
            secondDown = prior.secondDown || moved(prior.floorOrigin),
        )
        if (ray.y >= CaptureAngles.TILT) return prior.copy(
            ceilingOrigin = prior.ceilingOrigin ?: at,
            secondUp = prior.secondUp || moved(prior.ceilingOrigin),
        )
        if (abs(ray.y) > .5) return prior
        val angle = atan2(ray.x, ray.z)
        val reference = if (prior.origin == null) angle else prior.heading
        val sector = ((angle - reference) * 4.0 / Math.PI).roundToInt() and 7
        return prior.copy(
            origin = prior.origin ?: at,
            heading = reference,
            lastSector = sector,
            mask = prior.mask or (1 shl sector),
            translated = prior.translated || moved(prior.origin),
            // A shallow downward view complements the steep floor views. No height assumption.
            waist = prior.waist || ray.y <= -.20,
        )
    }

    private fun turn(): String {
        // Heading increases toward the wearer's right. Use the last accepted level
        // view, never an untracked live pose. Prefer continuing right on equal gaps.
        for (distance in 1..4) {
            if (mask and (1 shl ((lastSector + distance) and 7)) == 0) return "right"
            if (mask and (1 shl ((lastSector - distance) and 7)) == 0) return "left"
        }
        return "slowly"
    }

    fun guide(): String = when {
        directions == 0 -> "Turn slowly to include every wall. Keep part of the last view in sight."
        directions < 8 -> "Level views $directions/8. Turn ${turn()} slowly. Overlap each view."
        !translated -> "If clear, step sideways for a second angle. Keep the same object in view."
        else -> "Revisit gaps and pause at the starting corner."
    }

    fun nextView(tilts: CaptureAngles = angles): String = when {
        !tilts.down && !tilts.up -> "Look down at the floor, then up at the ceiling. Pause at each angle."
        !tilts.down -> "Look down and pause where the floor meets the wall."
        !tilts.up -> "Look up and pause where the ceiling meets the wall."
        directions < 8 || !translated -> guide()
        !secondDown -> "From another spot, look down across table tops to the floor."
        !secondUp -> "From another spot, trace the high wall edges up to the ceiling."
        !waist -> "Tilt down slightly. Follow waist-high edges around furniture."
        else -> guide()
    }
}
