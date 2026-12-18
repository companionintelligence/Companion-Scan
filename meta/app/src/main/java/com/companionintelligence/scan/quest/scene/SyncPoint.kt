package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.abs

/** One user-chosen landmark and heading in the same STAGE as the room.
 * A runtime plane id is only a local invalidation key. Never send it to Scan. */
internal data class SyncPoint(
    val epoch: Int,
    val floorId: Long,
    val position: Vec3,
    val forward: Vec3,
) {
    fun valid(currentEpoch: Int, planes: List<RoomPlane>) =
        epoch == currentEpoch && forward.isFinite() && abs(forward.y) < .00001 &&
            abs(forward.length() - 1.0) < .00001 &&
            planes.any { it.id == floorId && it.label == "Floor" &&
                intersection(it.corners, position + Vec3.Y, -Vec3.Y)?.let { d -> abs(d - 1) < .03 } == true }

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

/** One button arms the tool. Require separate, released presses away from the control
 * panel for the two samples. The second point sets heading only, never scale. */
internal class SyncTool {
    private var epoch: Int? = null
    private var floorIds = emptySet<Long>()
    private var base: Pair<Long, Vec3>? = null
    var point: SyncPoint? = null
        private set
    val placing get() = epoch != null && point == null
    var prompt: String? = null
        private set
    val button get() = if (placing) "Cancel" else if (point != null) "Clear sync" else "Sync point"

    fun clear() {
        epoch = null
        base = null
        point = null
        prompt = null
        floorIds = emptySet()
    }

    fun check(current: Int, planes: List<RoomPlane>) {
        if (epoch != null && (epoch != current || floors(planes) != floorIds || point?.valid(current, planes) == false)) clear()
    }

    private fun floors(planes: List<RoomPlane>) = planes.filter { it.label == "Floor" }.map { it.id }.toSet()

    fun toggle(current: Int, planes: List<RoomPlane>) {
        if (epoch != null) return clear()
        floorIds = floors(planes)
        if (floorIds.isEmpty()) return
        epoch = current
        prompt = "Point at a repeatable floor mark and pinch, or look and press A."
    }

    fun hit(ray: RigidPose, planes: List<RoomPlane>): Pair<Long, Vec3>? {
        val direction = ray.rotation.rotate(Vec3.Z)
        if (direction.y > -.12) return null
        val (plane, distance) = planes.mapNotNull { p ->
            intersection(p.corners, ray.position, direction)?.let { p to it }
        }.minByOrNull { it.second } ?: return null
        if (plane.id !in floorIds || distance !in .12..8.0 || (base != null && plane.id != base?.first)) return null
        return plane.id to ray.position + direction * distance
    }

    fun select(ray: RigidPose, current: Int, planes: List<RoomPlane>) {
        check(current, planes)
        if (!placing) return
        val hit = hit(ray, planes)
        val first = base
        if (hit == null) {
            prompt = if (first == null) "Aim inside the mapped floor and pinch." else "Aim farther along the same floor and pinch."
        } else if (first == null) {
            base = hit
            prompt = "Pinch a second floor spot at least 60 cm along the same wall."
        } else {
            val v = (hit.second - first.second).copy(y = 0.0)
            if (v.length() < .6) {
                prompt = "Choose a spot at least 60 cm from the sync point."
                return
            }
            point = SyncPoint(current, first.first, first.second, v * (1.0 / v.length()))
            prompt = null
        }
    }

    fun mark(): OverlayMark? {
        val p = base?.second?.plus(Vec3.Y * .016) ?: return null
        val z = point?.forward ?: Vec3.Z
        val x = Vec3.Y.cross(z)
        val ring = listOf(x, z, -x, -z, x).map { p + it * .08 }
        val tip = p + z * .47
        val arrow = if (point == null) emptyList() else listOf(p, tip, tip - z * .1 + x * .06, tip, tip - z * .1 - x * .06)
        return OverlayMark(Long.MIN_VALUE, "Sync point", ring + arrow, p + Vec3.Y * .15, false)
    }
}
