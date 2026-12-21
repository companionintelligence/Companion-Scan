package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

private const val MIN_SPAN = .60

internal fun RoomPlane.containsSyncMark(floorId: Long, p: Vec3) =
    id == floorId && label == "Floor" &&
        intersection(corners, p + Vec3.Y, -Vec3.Y)?.let { abs(it - 1) < .03 } == true

/** One user-chosen landmark and heading in the same STAGE as the room.
 * A runtime plane id is only a local invalidation key. Never send it to Scan. */
internal data class SyncPoint(
    val epoch: Int,
    val floorId: Long,
    val position: Vec3,
    val forward: Vec3,
    // Keep the second mark in memory for review and revalidation only.
    val end: Vec3? = null,
) {
    fun valid(currentEpoch: Int, planes: List<RoomPlane>) =
        epoch == currentEpoch && forward.isFinite() && abs(forward.y) < .00001 &&
            abs(forward.length() - 1.0) < .00001 &&
            planes.any { it.containsSyncMark(floorId, position) && (end == null || it.containsSyncMark(floorId, end)) }

    fun document() = buildJsonObject {
        fun vector(p: Vec3) = buildJsonObject {
            val v = CoordinateConversions.mirrorZ(p)
            put("x", v.x)
            put("y", v.y)
            put("z", v.z)
        }
        put("label", "Sync point")
        put("epoch", epoch)
        put("position", vector(position))
        put("forward", vector(forward))
    }
}

/** Only pressed floor marks are shown on the top-down map. */
data class SyncMarks(val first: Vec3, val second: Vec3? = null)

/** A redo is provisional. Stop, losing focus or cancelling during a redo keeps
 * the last completed pair. No default or single-point heading is ever sent. */
internal class SyncTool {
    private var epoch: Int? = null
    private var reviewed: RoomWalk? = null
    private var floorIds = emptySet<Long>()
    private var base: Pair<Long, Vec3>? = null
    private var completed: SyncPoint? = null
    private var editing = false
    private var away = false
    private data class Preview(val ray: RigidPose, val floorId: Long, val position: Vec3, val atMs: Long)
    private var preview: Preview? = null
    val active get() = epoch != null
    val point get() = completed.takeUnless { away }
    val placing get() = editing && !away
    val marks get() = if (placing) base?.let { SyncMarks(it.second) }
        else point?.let { SyncMarks(it.position, it.end) }
    val step get() = if (!placing) 0 else if (base == null) 1 else 2
    val button get() = when {
        placing -> if (point != null) "Keep sync" else "Cancel"
        point != null -> "Edit sync"
        else -> "Sync point"
    }

    // Only the panel needs a changing number. Stable text on the floor avoids
    // re-uploading a label texture whenever the hand moves.
    var distanceCm: Int? = null
        private set
    val ready get() = placing && distanceCm?.let { base == null || it >= (MIN_SPAN * 100).toInt() } == true
    val prompt get() = when {
        !placing -> null
        base == null -> "1 of 2 · Aim at your first floor mark."
        !ready -> "2 of 2 · Aim at least 60 cm from mark 1."
        else -> "2 of 2 · Aim at your second floor mark."
    }
    val status get() = when {
        !placing -> null
        distanceCm == null -> "Aim at clear floor"
        base == null -> "Ready to place mark 1"
        !ready -> "$distanceCm cm · Move farther"
        else -> "$distanceCm cm · Ready for 2"
    }

    fun clear() {
        epoch = null
        reviewed = null
        base = null
        completed = null
        editing = false
        away = false
        forgetAim()
        floorIds = emptySet()
    }

    /** Keep the reviewed marks private during a trip to another room. An empty
     * frame on pause cannot establish re-entry or invalidate an in-room pair. */
    fun observe(current: Int, planes: List<RoomPlane>, sameRoom: Boolean) {
        if (!active) return
        if (current != epoch) return clear()
        if (planes.isEmpty()) {
            forgetAim()
            return
        }
        away = !sameRoom
        if (away) forgetAim() else check(current, planes)
    }

    fun check(current: Int, planes: List<RoomPlane>) {
        if (!active) return
        val first = base
        if (epoch != current || floors(planes) != floorIds || completed?.valid(current, planes) == false) return clear()
        if (first != null && planes.none { it.containsSyncMark(first.first, first.second) }) {
            if (completed == null) return clear()
            restart()
        }
    }

    private fun floors(planes: List<RoomPlane>) = planes.filter { it.label == "Floor" }.map { it.id }.toSet()

    fun toggle(current: Int, planes: List<RoomPlane>, walk: RoomWalk? = null) {
        if (walk?.mismatch(current, planes) != null) return
        if (active) {
            check(current, planes)
            if (!active || away) return
            if (editing && completed == null) return clear()
        } else {
            floorIds = floors(planes)
            if (floorIds.isEmpty()) return
            epoch = current
            reviewed = walk
        }
        editing = !editing
        restart()
    }

    fun restart() {
        base = null
        forgetAim()
    }

    fun forgetAim() {
        preview = null
        distanceCm = null
    }

    fun hit(ray: RigidPose, planes: List<RoomPlane>): Pair<Long, Vec3>? {
        if (!placing) return null
        val direction = ray.rotation.rotate(Vec3.Z)
        if (direction.y > -.12) return null
        val (plane, distance) = planes.mapNotNull { p ->
            intersection(p.corners, ray.position, direction)?.let { p to it }
        }.minByOrNull { it.second } ?: return null
        if (plane.label != "Floor" || plane.id !in floorIds || distance !in .12..8.0 ||
            (base != null && plane.id != base?.first)) return null
        val p = ray.position + direction * distance
        // The runtime may enlarge or shift its floor without changing the id.
        // Don't show a ready ring where the frozen upload would reject a mark.
        if (reviewed?.acceptsMark(plane.id, p) == false) return null
        return plane.id to p
    }

    private fun target(ray: RigidPose, planes: List<RoomPlane>): Pair<Long, Vec3>? {
        val hit = hit(ray, planes)
        distanceCm = hit?.let {
            val first = base ?: return@let 0
            // Round down so the displayed minimum never promises an invalid press.
            val span = (it.second - first.second).copy(y = 0.0).length()
            (span * 100 + 1e-7).toInt()
        }
        return hit
    }

    enum class Press { NO_RING, TRACKING_CHANGED, EXPIRED, BLOCKED, MOVED, FLOOR_CHANGED, PLACED }

    // Closing thumb and index can rotate the hand by a few degrees. Allow
    // a small angular slip at range only for a hand pinch. Never move the
    // saved point off the visible ring or accept a stale or obscured floor.
    fun selectShown(ray: RigidPose, current: Int, planes: List<RoomPlane>, nowMs: Long,
                    handPress: Boolean = false): Press {
        val shown = preview ?: return Press.NO_RING
        preview = null
        check(current, planes)
        if (!ready) return Press.TRACKING_CHANGED
        val maxAge = if (handPress) 180L else 120L
        if (nowMs - shown.atMs !in 0L..maxAge) return Press.EXPIRED
        val live = hit(ray, planes) ?: return Press.BLOCKED
        val tolerance = if (handPress) {
            if ((shown.ray.position - ray.position).length() > .09 ||
                shown.ray.rotation.rotate(Vec3.Z).dot(ray.rotation.rotate(Vec3.Z)) < .9945) return Press.MOVED
            ((shown.position - shown.ray.position).length() * .065).coerceIn(.12, .18)
        } else RADIUS
        if (live.first != shown.floorId || (live.second - shown.position).length() > tolerance) return Press.MOVED
        val rechecked = target(shown.ray, planes) ?: return Press.BLOCKED
        if (!ready || rechecked.first != shown.floorId || (rechecked.second - shown.position).length() > .01)
            return Press.FLOOR_CHANGED
        place(rechecked, current)
        return Press.PLACED
    }

    fun select(ray: RigidPose, current: Int, planes: List<RoomPlane>) {
        preview = null
        check(current, planes)
        if (!placing) return
        val hit = target(ray, planes) ?: return
        place(hit, current)
    }

    private fun place(hit: Pair<Long, Vec3>, current: Int) {
        val first = base
        if (first == null) {
            base = hit
            distanceCm = 0
        } else if (ready) {
            val v = (hit.second - first.second).copy(y = 0.0)
            completed = SyncPoint(current, first.first, first.second, v * (1.0 / v.length()), hit.second)
            editing = false
            restart()
        }
    }

    /** Draw the tracked pointer to the measured hit. No synthetic beam from the eyes. */
    fun cursor(ray: RigidPose?, planes: List<RoomPlane>, nowMs: Long = 0L, drawRay: Boolean = false): OverlayMark? {
        forgetAim()
        if (ray == null) return null
        val hit = target(ray, planes) ?: return null
        val p = hit.second + LIFT
        val first = base?.second?.plus(LIFT)
        val label = when {
            first == null -> "1 · Ready"
            ready -> "2 · Ready"
            else -> "2 · Farther"
        }
        // At the first mark keep a single ring and label until the user moves away.
        if (first != null && (p - first).length() < .18) return null
        if (ready) preview = Preview(ray, hit.first, hit.second, nowMs)
        val guide = buildList {
            if (first != null) add(first)
            addAll(ring(p))
            if (drawRay) add(ray.position + ray.rotation.rotate(Vec3.Z) * .055)
        }
        return OverlayMark(Long.MIN_VALUE + 1, label, guide, p + Vec3.Y * .14, false,
            accent = if (ready) 0x4FD1B5 else 0xFFC65C)
    }

    fun mark(): OverlayMark? {
        if (away) return null
        val pending = base?.second
        val saved = point
        val p = (if (editing) pending else saved?.position)?.plus(LIFT) ?: return null
        val path = ring(p).toMutableList()
        if (!editing && saved != null) {
            val z = saved.forward
            val x = Vec3.Y.cross(z)
            val tip = saved.end?.plus(LIFT) ?: p + z * MIN_SPAN
            path += listOf(tip, tip - z * .12 + x * .07, tip, tip - z * .12 - x * .07)
            path += ring(tip)
        }
        return OverlayMark(Long.MIN_VALUE, if (editing) "1 · Set" else "Sync set", path, p + Vec3.Y * .17,
            false, accent = 0x58EDB5)
    }

    private fun ring(p: Vec3) = RING.map { p + it }

    companion object {
        private const val RADIUS = .085
        private val LIFT = Vec3.Y * .018
        private val RING = listOf(Vec3.ZERO) + (0..16).map { i ->
            val angle = Math.PI * i / 8
            Vec3(cos(angle) * RADIUS, 0.0, sin(angle) * RADIUS)
        } + listOf(-Vec3.X * RADIUS, Vec3.ZERO, Vec3.Z * RADIUS, -Vec3.Z * RADIUS, Vec3.ZERO)
    }
}
