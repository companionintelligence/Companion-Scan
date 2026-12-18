package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs

/** Suppress room actions during a panel interaction. Require release after hand loss,
 * a page change or re-arming the sync tool. Never consume SDK input from the panel. */
internal class PressEdge {
    private var armed = false

    fun press(available: Boolean, down: Boolean): Boolean {
        val trigger = available && down && armed
        armed = available && !down
        return trigger
    }
}

/** Distance along the normalized ray to a front- or back-facing quad in STAGE. */
internal fun RigidPose.hitQuad(position: Vec3, quad: RigidPose, width: Double, height: Double): Double? {
    val inv = quad.rotation.inverse()
    val o = inv.rotate(this.position - position)
    val d = inv.rotate(rotation.rotate(Vec3.Z))
    if (abs(d.z) < 1e-6) return null
    val t = -o.z / d.z
    if (t <= .01 || !t.isFinite()) return null
    val p = o + d * t
    return t.takeIf { abs(p.x) <= width / 2 && abs(p.y) <= height / 2 }
}

internal fun RigidPose.nearPanel(panel: RigidPose?, width: Double, height: Double): Boolean {
    if (panel == null) return true
    val local = panel.rotation.inverse().rotate(position - panel.position)
    return (abs(local.z) < .13 && abs(local.x) < width / 2 + .08 && abs(local.y) < height / 2 + .08) ||
        hitQuad(panel.position, panel, width + .08, height + .08) != null
}

private fun List<RoomPlane>.surfaceDistance(ray: RigidPose): Double {
    val direction = ray.rotation.rotate(Vec3.Z)
    return asSequence().filter { it.label in occluders }
        .mapNotNull { intersection(it.corners, ray.position, direction) }
        .minOrNull() ?: Double.POSITIVE_INFINITY
}

private val occluders = setOf("Wall", "Floor", "Ceiling", "Door")

/** Only measured room structures may occlude a ray. Ignore detector rectangles. */
internal fun List<RoomPlane>.blocks(eye: Vec3, point: Vec3): Boolean {
    val v = point - eye
    val n = v.length()
    if (n <= .02) return true
    val dir = v * (1 / n)
    return any { plane ->
        plane.label in occluders && (intersection(plane.corners, eye, dir) ?: Double.POSITIVE_INFINITY) < n - .04
    }
}

/** The upright tag and its collider share the same centre, scale and azimuth. */
internal fun pickMark(
    ray: RigidPose,
    viewer: RigidPose,
    marks: List<OverlayMark>,
    planes: List<RoomPlane>,
): OverlayMark? {
    val maxDistance = planes.surfaceDistance(ray) + .04
    val direction = ray.rotation.rotate(Vec3.Z)
    val tabs = marks.mapNotNull { m ->
        if (m.id <= 0) return@mapNotNull null
        val scale = m.scale(viewer.position)
        val tab = RigidPose(m.caption, m.captionRotation(viewer.position))
        ray.hitQuad(m.caption, tab, TAG_HIT_WIDTH * scale, TAG_HIT_HEIGHT * scale)?.takeIf { it <= maxDistance }?.let { m to it }
    }
    tabs.minByOrNull { it.second }?.let { return it.first }
    return marks.asSequence().filter { it.solid }
        .mapNotNull { m -> m.intersect(ray.position, direction)?.takeIf { it <= maxDistance }?.let { m to it } }
        .minByOrNull { it.second }?.first
}

/** Crop below a measured floor and above a measured ceiling, including the actual
 * ray collider. A shelf item keeps its measured elevation. */
internal fun SceneAnchor.bounded(planes: List<RoomPlane>): SceneAnchor? {
    var lower = center.y - halfSize.y
    var upper = center.y + halfSize.y
    for (plane in planes) {
        if (plane.label != "Floor" && plane.label != "Ceiling") continue
        val floor = plane.label == "Floor"
        val up = if (floor) Vec3.Y else -Vec3.Y
        val start = center + up * (halfSize.y + .4)
        val t = intersection(plane.corners, start, -up) ?: continue
        if (floor) lower = maxOf(lower, start.y - t)
        else upper = minOf(upper, start.y + t)
    }
    if (upper - lower < .01) return null
    return copy(center = center.copy(y = (lower + upper) * .5), halfSize = halfSize.copy(y = (upper - lower) * .5))
}
