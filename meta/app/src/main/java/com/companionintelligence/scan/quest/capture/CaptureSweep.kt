package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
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
    val arc: ViewArc? = null,
    private val recent: List<RigidPose> = emptyList(),
    private val sideView: Boolean = false,
    private val latestMs: Double? = null,
) {
    val directions: Int get() = mask.countOneBits()
    val angles: CaptureAngles get() = CaptureAngles(floorOrigin != null, ceilingOrigin != null, epoch)

    fun including(
        camera: RigidPose,
        frameEpoch: Int,
        timeMs: Double? = null,
        lens: PinholeIntrinsics? = null,
    ): CaptureSweep {
        if (frameEpoch < epoch) return this
        val base = if (frameEpoch == epoch) this else CaptureSweep(epoch = frameEpoch)
        if (timeMs != null && (!timeMs.isFinite() || timeMs < 0 || (base.latestMs != null && timeMs <= base.latestMs))) return base
        if (!camera.isFinite() || camera.rotation.norm() !in 0.5..1.5) return base.copy(arc = base.arc?.interrupted())
        val ray = camera.rotation.normalized().rotate(Vec3.Z)
        val at = camera.position
        val arc = if (timeMs != null && lens != null) {
            (base.arc ?: ViewArc()).including(camera, ray, timeMs, lens)
        } else base.arc?.interrupted()
        val prior = base.copy(arc = arc, latestMs = timeMs ?: base.latestMs)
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
        val lateral = prior.sideView || prior.recent.any { sideways(it, at, ray) }
        return prior.copy(
            sideView = lateral,
            recent = if (lateral) emptyList() else prior.recent.takeLast(15) + camera,
            origin = prior.origin ?: at,
            heading = reference,
            lastSector = sector,
            mask = prior.mask or (1 shl sector),
            translated = prior.translated || moved(prior.origin),
            // A shallow downward view complements the steep floor views. No height assumption.
            waist = prior.waist || ray.y <= -.20,
        )
    }

    // Same local baseline as RoomPhotoViews and Aura. A move toward the wall counts as
    // translation, but only a step across two comparable views can retire the sideways cue.
    private fun sideways(first: RigidPose, at: Vec3, ray: Vec3): Boolean {
        val a = first.rotation.normalized().rotate(Vec3.Z)
        if (a.dot(ray) < cos(Math.toRadians(20.0))) return false
        val d = at - first.position
        if (d.length() > 1) return false
        val x = a.x + ray.x
        val z = a.z + ray.z
        val lateral = abs(d.x * z - d.z * x)
        return lateral >= .30 * hypot(x, z) && lateral >= abs(d.x * x + d.z * z)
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
        !sideView && translated -> "Keep one spot in view. If clear, take a small step sideways."
        !sideView -> "If clear, step sideways for a second angle. Keep the same object in view."
        else -> "Revisit gaps and pause at the starting corner."
    }

    fun nextView(tilts: CaptureAngles = angles): String = when {
        !tilts.down && !tilts.up -> "Look down at the floor, then up at the ceiling. Pause at each angle."
        !tilts.down -> "Look down and pause where the floor meets the wall."
        !tilts.up -> "Look up and pause where the ceiling meets the wall."
        directions < 8 || !sideView -> guide()
        !secondDown -> "From another spot, look down across table tops to the floor."
        !secondUp -> "From another spot, trace the high wall edges up to the ceiling."
        !waist -> "Tilt down slightly. Follow waist-high edges around furniture."
        arc != null && !arc.complete -> arc.hint
        else -> guide()
    }
}

/**
 * A short run of overlapping, distinct views. Test both parallax and convergence so a
 * stationary pan or a sideways walk along a wall never passes for circling an object.
 * This is an advisory camera-path check, independent of detection and reconstruction.
 * Keep the limits aligned with src/capture/view-arc.ts and the Unity RoomGuide.
 */
class ViewArc private constructor(
    private val samples: List<View>,
    val complete: Boolean,
    private val retry: Boolean,
    private val correction: Correction? = null,
) {
    constructor() : this(emptyList(), false, false)
    private enum class Correction(val cue: String) {
        SLOWER("Slow down. Pause briefly at each angle."),
        WIDER("If clear, move farther sideways. Keep it centered."),
        CENTER("Keep the same spot centered as you move around it."),
        SPACING("If clear, take smaller steps around it. Keep it centered."),
    }
    private data class View(val camera: RigidPose, val ray: Vec3, val ms: Double, val lens: PinholeIntrinsics) {
        val at: Vec3 get() = camera.position

        // A center within the 14° cone can still miss a cropped or zoomed
        // image. Project in the same +Z camera convention as SceneGraph.
        fun includes(target: Vec3): Boolean {
            val look = target - at
            val local = camera.rotation.inverse().rotate(look)
            if (local.z <= 0 || local.z < cos(Math.toRadians(14.0)) * look.length()) return false
            val u = lens.cx + lens.fx * local.x / local.z
            val v = lens.cy - lens.fy * local.y / local.z
            return u in 0.0..lens.width.toDouble() && v in 0.0..lens.height.toDouble()
        }
    }

    val count: Int get() = if (complete) 8 else samples.size.coerceAtMost(7)
    val hint: String get() = when {
        retry -> "View lost. Center the object and start a slow arc again."
        correction != null -> correction.cue
        count == 7 -> "Arc 7/8. Move farther around it if clear. Keep it centered."
        else -> "Arc $count/8. If clear, move slowly around one object. Keep it centered."
    }

    private fun PinholeIntrinsics.matches(other: PinholeIntrinsics) =
        width == other.width && height == other.height &&
            abs(other.fx / fx - 1) <= .03 && abs(other.fy / fy - 1) <= .03 &&
            abs(cx - other.cx) <= .03 * width && abs(cy - other.cy) <= .03 * height

    fun interrupted(): ViewArc =
        if (complete || samples.isEmpty()) this else ViewArc(emptyList(), false, retry || samples.size >= 3)

    fun including(camera: RigidPose, ray: Vec3, ms: Double, lens: PinholeIntrinsics?): ViewArc {
        if (complete) return this
        if (lens == null || !ms.isFinite() || ms < 0 || abs(ray.y) > .78 ||
            lens.width <= 0 || lens.height <= 0 || !lens.fx.isFinite() || !lens.fy.isFinite() ||
            lens.fx <= 0 || lens.fy <= 0 || lens.cx !in 0.0..lens.width.toDouble() ||
            lens.cy !in 0.0..lens.height.toDouble()) return interrupted()
        val previous = samples.lastOrNull()
        var base = this
        if (previous != null) {
            val gap = ms - previous.ms
            val delta = (camera.position - previous.at).length()
            if (gap <= 0 || gap > 2500 || !samples.first().lens.matches(lens) ||
                ray.dot(previous.ray) < cos(Math.toRadians(20.0)) || delta > .65) {
                base = interrupted()
            } else if (gap < 180 || delta <= .015) return this
        }
        val views = base.samples.takeLast(15) + View(camera, ray, ms, lens)
        // Any suffix may pass. Coach the most recent eight if none does.
        var cue: Correction? = null
        for (i in 0..(views.size - 8)) {
            cue = correctionFor(views.subList(i, views.size))
            if (cue == null) return ViewArc(views, true, false)
        }
        return ViewArc(views, false, base.retry && views.size < 3, cue)
    }

    private fun correctionFor(views: List<View>): Correction? {
        val first = views.first()
        val last = views.last()
        if (last.ms - first.ms < 1500) return Correction.SLOWER
        val a = first.ray
        val b = last.ray
        val d = last.at - first.at
        if (abs(d.x * a.z - d.z * a.x) < .30 * hypot(a.x, a.z)) return Correction.WIDER
        val det = a.x * b.z - a.z * b.x
        if (abs(det) < sin(Math.toRadians(8.0)) * hypot(a.x, a.z) * hypot(b.x, b.z)) return Correction.CENTER
        val t = (d.x * b.z - d.z * b.x) / det
        if (t !in .25..12.0) return Correction.CENTER
        val target = first.at + a * t
        // Mirror the normalized spacing checks in view-arc.ts and Aura.
        var progress = 0.0
        var credited = 0.0
        var distinct = 1
        for (view in views) {
            val offset = view.at - first.at
            val along = (offset.x * d.x + offset.z * d.z) / (d.x * d.x + d.z * d.z)
            if (!along.isFinite() || along < progress - .12 || along > progress + .30) return Correction.SPACING
            if (along >= credited + .05) {
                credited = along
                distinct++
            }
            progress = maxOf(progress, along)
            if (!view.includes(target)) return Correction.CENTER
        }
        return if (distinct >= 8) null else Correction.SPACING
    }
}
