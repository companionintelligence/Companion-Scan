package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.atan2

/**
 * Scene-thread edits in Spatial STAGE metres. The detector keeps its own tracks.
 * Only completed gestures change [edits], [originals] and [deleted]. A preview
 * replaces its source for rendering only. Reset even if a new walk reuses an epoch.
 */
internal class BoxEditor {
    private data class State(
        val boxes: List<SceneAnchor> = emptyList(),
        val originals: Map<Long, SceneAnchor> = emptyMap(),
        val deleted: Set<Long> = emptySet(),
        val selected: Long? = null,
    )

    private enum class Tool { CREATE, FIT, MOVE }
    private data class Grab(val distance: Double, val offset: Vec3, val direct: Boolean)
    private data class Sample(val point: Vec3, val surface: Long? = null, val normal: Vec3? = null)

    private val history = ArrayDeque<State>()
    private var state = State()
    private var epoch = -1
    private var nextId = FIRST_ID
    private var target: SceneAnchor? = null
    private var original: SceneAnchor? = null
    private var tool: Tool? = null
    private var first: Sample? = null
    private var grab: Grab? = null
    private var armed = false
    private var held = false
    private var dual = false
    private var basis = Quat.IDENTITY

    val edits get() = state.boxes
    val originals get() = state.originals
    val deleted get() = state.deleted
    val canUndo get() = history.isNotEmpty()
    val active get() = tool != null
    val selectedId get() = target?.id ?: state.selected
    val firstCorner get() = first?.point
    var cursor: Vec3? = null
        private set
    var preview: SceneAnchor? = null
        private set
    var prompt: String? = null
        private set

    fun reset(epoch: Int) {
        cancel()
        history.clear()
        state = State()
        this.epoch = epoch
        nextId = FIRST_ID
    }

    fun merged(detected: List<SceneAnchor>): List<SceneAnchor> {
        if (!active && edits.isEmpty() && deleted.isEmpty()) return detected
        // Put the gesture and manual boxes first in the renderer's limited slots.
        val front = preview ?: target?.takeUnless { tool == Tool.CREATE }
        return buildList {
            if (front != null) add(front)
            edits.filterTo(this) { it.id != front?.id }
            detected.filterTo(this) { it.id != front?.id && !suppressed(it) }
        }
    }

    /** A track can be reassigned after the headset looks away. Keep this
     * comparison local to the overlay. It never creates additional edits or
     * tombstones, and stops applying as soon as the original edit is undone. */
    private fun suppressed(candidate: SceneAnchor): Boolean {
        if (candidate.id in originals) return true
        for (source in originals.values) {
            if (candidate.label != source.label) continue
            // Never hide a small neighbor just because it shares a label.
            val radius = minOf(.08, minOf(source.halfSize.x, source.halfSize.z),
                minOf(candidate.halfSize.x, candidate.halfSize.z))
            val d = candidate.center - source.center
            if (radius > 0.0 && d.dot(d) <= radius * radius) return true
        }
        return false
    }

    fun create(label: String = "Object"): Boolean {
        if (!validLabel(label)) return false
        val box = SceneAnchor(nextId, cleanLabel(label), 1f, true, Vec3.ZERO, Quat.IDENTITY, Vec3(.15, .15, .15))
        if (!begin(Tool.CREATE, box)) return false
        nextId++
        return true
    }

    fun fit(target: SceneAnchor) = begin(Tool.FIT, target)
    fun move(target: SceneAnchor) = begin(Tool.MOVE, target)

    private fun begin(mode: Tool, source: SceneAnchor): Boolean {
        val box = editable(source) ?: return false
        cancel()
        target = box
        original = source.takeUnless { mode == Tool.CREATE }
        tool = mode
        basis = box.rotation
        prompt = if (mode == Tool.MOVE) "Hold to move. Release to place."
            else "Mark one corner, or hold both hands at opposite corners."
        return true
    }

    fun rename(target: SceneAnchor, label: String): Boolean {
        if (!active) prompt = null
        if (!validLabel(label)) return false
        val box = editable(target) ?: return false
        // A bearing-only guide has a provisional display depth. A name alone
        // must never turn that depth into a reviewed room box.
        if (!box.estimated) {
            prompt = "Use Move or Fit box to position this guide, then rename it."
            return false
        }
        val clean = cleanLabel(label)
        if (box.label == clean) return false
        return save(box.copy(label = clean), target)
    }

    fun delete(target: SceneAnchor): Boolean {
        editable(target) ?: return false
        return save(null, target)
    }

    fun undo(): Boolean {
        if (!canUndo) return false
        cancel()
        state = history.removeLast()
        return true
    }

    fun cancel(): Boolean {
        val wasActive = active
        tool = null
        target = null
        original = null
        prompt = null
        clearGrip()
        return wasActive
    }

    private fun clearGrip() {
        first = null
        grab = null
        preview = null
        cursor = null
        dual = false
        held = false
        armed = false
    }

    private fun editable(source: SceneAnchor): SceneAnchor? {
        if (epoch < 0 || source.id !in 1L until MAX_ID || source.id in deleted) return null
        edits.firstOrNull { it.id == source.id }?.let { return it }
        if (edits.size + deleted.size >= MAX_EDITS) {
            prompt = "Room edit limit reached. Undo a change to make space."
            return null
        }
        if (!source.rotation.isFinite() || source.rotation.norm() !in .5..1.5) return null
        val forward = source.rotation.normalized().rotate(Vec3.Z)
        val yaw = Quat.fromAxisAngle(Vec3.Y, atan2(forward.x, forward.z))
        return source.copy(rotation = yaw).takeIf { validBox(it) }
    }

    private fun save(result: SceneAnchor?, source: SceneAnchor? = original): Boolean {
        val id = (result ?: source ?: return false).id
        if (result != null && !validBox(result)) return false
        // Preserve the first observation verbatim. Neither a later tracker
        // update nor our upright presentation should replace its provenance.
        val sources = if (source != null && id !in originals && edits.none { it.id == id })
            originals + (id to source) else originals
        if (history.size == MAX_EDITS) history.removeFirst()
        history.addLast(state)
        state = State(
            boxes = listOfNotNull(result) + edits.filterNot { it.id == id },
            originals = sources,
            deleted = if (id in sources && result == null) deleted + id else deleted,
            selected = result?.id,
        )
        cancel()
        return true
    }

    /**
     * Supply a null ray when input is lost or the tool is over the panel. Require
     * a released sample to arm. A stationary panel press can never place a box.
     * [point] is an optional tracked tip/contact, never a screen coordinate.
     * Returns true once when the gesture commits.
     */
    fun update(
        epoch: Int, ray: RigidPose?, down: Boolean, planes: List<RoomPlane>,
        secondRay: RigidPose? = null, secondDown: Boolean = false,
        point: Vec3? = null, secondPoint: Vec3? = null,
    ): Boolean {
        if (epoch != this.epoch) {
            reset(epoch)
            return false
        }
        val box = target ?: return false
        if (ray == null || !validRay(ray) || (point != null && !validPoint(point)) ||
            ((dual || secondDown) && (secondRay == null || !validRay(secondRay) || (secondPoint != null && !validPoint(secondPoint))))) {
            if (held || dual || grab != null || first != null) {
                prompt = if (tool == Tool.MOVE) "Move cancelled. Release and grab again."
                    else "Release and mark the first corner again."
            }
            clearGrip()
            return false
        }
        if (!armed) {
            if (down || secondDown) return false
            armed = true
        }
        if (tool == Tool.CREATE && first == null && !dual) basis = Quat.fromAxisAngle(Vec3.Y, roomYaw(planes))
        val pressed = down && !held
        held = down
        if (tool == Tool.MOVE) return moveTick(box, ray, down, pressed, planes, point)
        if (dual || (down && secondDown)) {
            if (!down || !secondDown) return release()
            dual = true
            val a = Sample(point ?: ray.position)
            val b = Sample(secondPoint ?: secondRay?.position ?: return false)
            first = a
            cursor = b.point
            preview = fromCorners(box, a, b, ray.position, planes)
            prompt = if (preview == null) "Spread both hands to opposite corners." else "Release to fit."
            return false
        }

        val sample = point?.let { Sample(it) } ?: sampleRay(ray, box, planes)
        cursor = sample?.point
        val a = first
        preview = if (a != null && sample != null) fromCorners(box, a, sample, ray.position, planes) else null
        if (!pressed) return false
        if (sample == null) {
            prompt = "Aim at a visible corner."
        } else if (a == null) {
            first = sample
            prompt = if (tool == Tool.CREATE && (sample.normal != null || sample.surface != null))
                "Mark the opposite corner. Depth on one surface is approximate." else "Mark the opposite corner."
        } else {
            val result = preview
            if (result != null) return save(result)
            prompt = "Aim farther across the object."
        }
        return false
    }

    private fun release(): Boolean {
        val result = preview
        if (result != null) return save(result)
        clearGrip()
        prompt = "Couldn’t place the box. Release and try again."
        return false
    }

    private fun moveTick(
        box: SceneAnchor, ray: RigidPose, down: Boolean, pressed: Boolean, planes: List<RoomPlane>, point: Vec3?,
    ): Boolean {
        if (!down && grab != null) return release()
        fun visible(at: Vec3) = (ray.position - at).length() <= .02 || !planes.blocks(ray.position, at)
        val direction = ray.rotation.normalized().rotate(Vec3.Z)
        val distance = grab?.distance ?: (box.center - ray.position).dot(direction)
        val hit = point ?: (ray.position + direction * distance).takeIf { distance > .01 }
        cursor = hit
        if (pressed) {
            if (hit == null || !visible(box.center)) {
                prompt = "Point at the visible box and hold to move."
                return false
            }
            grab = Grab(distance, box.center - hit, point != null)
        }
        val grip = grab ?: return false
        // Anchor the grab offset. Neither the centre nor the heading snaps to the ray.
        val moved = if (hit != null && grip.direct == (point != null))
            box.copy(center = hit + grip.offset, estimated = true).withinHeight(planes) else null
        preview = moved?.takeIf { validBox(it) && visible(it.center) }
        prompt = if (preview != null) "Release to place." else "Move inside the room."
        return false
    }

    /** A fitted box uses opposite depths of its selected local face. A new box
     * uses a measured surface first. No surface means an approximate working
     * plane, kept fixed after the first press even as the pointer moves. */
    private fun sampleRay(ray: RigidPose, box: SceneAnchor, planes: List<RoomPlane>): Sample? {
        val origin = ray.position
        val direction = ray.rotation.normalized().rotate(Vec3.Z)
        val start = first
        if (tool == Tool.CREATE && (start == null || start.surface != null)) {
            var nearest: RoomPlane? = null
            var distance = Double.POSITIVE_INFINITY
            for (plane in planes) {
                val d = intersection(plane.corners, origin, direction) ?: continue
                if (d < distance) {
                    nearest = plane
                    distance = d
                }
            }
            if (nearest != null) {
                val hit = origin + direction * distance
                if (!validPoint(hit)) return null
                return Sample(hit, nearest.id)
            }
            if (start != null) return null
        }
        val normal = start?.normal ?: dominant(direction)
        val face = when {
            tool == Tool.FIT -> {
                val local = basis.inverse().rotate(normal)
                val extent = abs(local.dot(box.halfSize))
                box.center + normal * if (start == null) -extent else extent
            }
            start != null -> start.point
            else -> origin + direction * 1.5
        }
        val dot = normal.dot(direction)
        if (abs(dot) < .05) return null
        val t = normal.dot(face - origin) / dot
        if (t <= .01 || !t.isFinite()) return null
        val hit = origin + direction * t
        if (!validPoint(hit) || planes.blocks(origin, hit)) return null
        return Sample(hit, normal = normal)
    }

    private fun dominant(direction: Vec3): Vec3 {
        val d = basis.inverse().rotate(direction)
        val axis = if (abs(d.y) >= maxOf(abs(d.x), abs(d.z))) Vec3.Y else if (abs(d.x) > abs(d.z)) Vec3.X else Vec3.Z
        return basis.rotate(if (d.dot(axis) >= 0) axis else -axis)
    }

    private fun fromCorners(box: SceneAnchor, a: Sample, b: Sample, eye: Vec3, planes: List<RoomPlane>): SceneAnchor? {
        val inv = basis.inverse()
        val delta = inv.rotate(b.point - a.point)
        var center = (a.point + b.point) * .5
        var size = Vec3(abs(delta.x), abs(delta.y), abs(delta.z))
        // Two marks on one measured plane (or the same free-space plane)
        // determine only two dimensions. Extrude the missing axis toward the
        // wearer and keep the result explicitly approximate.
        if ((a.surface != null && a.surface == b.surface) || (a.normal != null && b.normal != null && tool == Tool.CREATE)) {
            val axis = when {
                size.x < MIN_SIDE -> Vec3.X
                size.y < MIN_SIDE -> Vec3.Y
                size.z < MIN_SIDE -> Vec3.Z
                else -> null
            }
            if (axis != null) {
                val measured = size + axis * MAX_SIDE
                val width = minOf(measured.x, measured.y, measured.z)
                val depth = (width * .5).coerceIn(.08, .6)
                val normal = basis.rotate(axis)
                center += normal * if ((eye - center).dot(normal) >= 0) depth * .5 else -depth * .5
                size += axis * depth
            }
        }
        val result = box.copy(center = center, halfSize = size * .5, rotation = basis, estimated = true)
        return result.takeIf { validBox(it) }?.bounded(planes)?.takeIf { validBox(it) }
    }

    /** Preserve all three extents during a move, including at the floor. */
    private fun SceneAnchor.withinHeight(planes: List<RoomPlane>): SceneAnchor? {
        var low = -100.0
        var high = 100.0
        for (p in planes) {
            when (p.label) {
                "Floor" -> intersection(p.corners, center.copy(y = 101.0), -Vec3.Y)?.let { low = maxOf(low, 101.0 - it + halfSize.y) }
                "Ceiling" -> intersection(p.corners, center.copy(y = -101.0), Vec3.Y)?.let { high = minOf(high, it - 101.0 - halfSize.y) }
            }
        }
        return if (low > high) null else copy(center = center.copy(y = center.y.coerceIn(low, high)))
    }

    private fun validPoint(p: Vec3) = p.isFinite() && maxOf(abs(p.x), abs(p.y), abs(p.z)) <= 100.0

    private fun validRay(ray: RigidPose) = validPoint(ray.position) && ray.rotation.isFinite() && ray.rotation.norm() in .5..1.5

    private fun validBox(box: SceneAnchor): Boolean {
        if (!validLabel(box.label) || !box.center.isFinite() || !box.confidence.isFinite() || box.confidence !in 0f..1f) return false
        val h = box.halfSize
        if (h.x !in .01..10.0 || h.y !in .01..10.0 || h.z !in .01..10.0) return false
        val x = box.rotation.rotate(Vec3.X)
        val z = box.rotation.rotate(Vec3.Z)
        return validPoint(Vec3(
            abs(box.center.x) + abs(x.x) * h.x + abs(z.x) * h.z,
            abs(box.center.y) + h.y,
            abs(box.center.z) + abs(x.z) * h.x + abs(z.z) * h.z,
        ))
    }

    private fun cleanLabel(text: String) = text.trim { it.isWhitespace() || it == '\uFEFF' }

    /** Match questRoomBoxes in server/quest_room.ts before accepting any edit.
     * codePointAt consumes valid surrogate pairs as one supplementary character. */
    private fun validLabel(text: String): Boolean {
        if (text.length > 96 || cleanLabel(text).isEmpty()) return false
        var count = 0
        var i = 0
        while (i < text.length) {
            val c = text.codePointAt(i)
            if (++count > 48 || Character.isISOControl(c) || c in 0xD800..0xDFFF ||
                c == 0x061C || c in 0x200E..0x200F || c in 0x2028..0x202E || c in 0x2066..0x2069) return false
            i += Character.charCount(c)
        }
        return true
    }

    internal companion object {
        /** Ids of boxes made by hand start here, above any detected object's. */
        const val FIRST_ID = 1_000_000_000L
        private const val MAX_ID = 9_007_199_254_740_991L
        private const val MAX_EDITS = 32
        private const val MIN_SIDE = .02
        private const val MAX_SIDE = 20.0
    }
}
