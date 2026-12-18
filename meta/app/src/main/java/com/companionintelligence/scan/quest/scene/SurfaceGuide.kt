package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.hypot

internal data class SurfaceGuide(val code: String, val position: Vec3)

private enum class Surface(val code: String, val rgb: Int) {
    FLOOR("F", 0x5AE4BE), CEILING("C", 0xBCABFF), WALL("Wa", 0x72C6FF),
    DOOR("D", 0xFFB17B), WINDOW("Wn", 0x61DEED), OTHER("P", 0xC1D6E5),
}

private fun surface(label: String): Surface {
    val name = label.trim().replace('_', ' ')
    return when {
        name.equals("Wall", true) || name.equals("Wall face", true) || name.equals("Inner wall face", true) -> Surface.WALL
        name.equals("Floor", true) -> Surface.FLOOR
        name.equals("Ceiling", true) -> Surface.CEILING
        name.equals("Door", true) || name.equals("Door frame", true) -> Surface.DOOR
        name.equals("Window", true) || name.equals("Window frame", true) -> Surface.WINDOW
        else -> Surface.OTHER
    }
}

internal fun surfaceRgb(label: String): Int = surface(label).rgb

/** N is a local room axis (+Z by default), never a compass reading. No camera pose is used. */
internal fun surfaceGuide(
    plane: RoomPlane, planes: List<RoomPlane>, north: Vec3 = Vec3.Z,
): SurfaceGuide? {
    val points = plane.corners
    if (points.size !in 3..129) return null
    var a = points.last()
    var nx = 0.0
    var ny = 0.0
    var nz = 0.0
    for (b in points) {
        if (!b.isFinite() || b.dot(b) >= 1_000_000.0) return null
        nx += (a.y - b.y) * (a.z + b.z)
        ny += (a.z - b.z) * (a.x + b.x)
        nz += (a.x - b.x) * (a.y + b.y)
        a = b
    }
    val normal = Vec3(nx, ny, nz)
    val area2 = normal.length()
    if (area2 < 1e-8) return null
    val unit = normal * (1.0 / area2)
    val position = interiorPoint(points, unit) ?: return null
    val kind = surface(plane.label)
    val code = if (kind == Surface.WALL) {
        wallCode(position, unit, planes, north) ?: kind.code
    } else kind.code
    return SurfaceGuide(code, position)
}

/** A vertex average can put a tag in the missing corner of an L. Cut across the
 * contour near its middle and use the widest inside interval. The two axes are
 * fixed across winding changes so ties in a U-shaped room stay on the same arm. */
private fun interiorPoint(points: List<Vec3>, normal: Vec3): Vec3? {
    val across = (if (abs(normal.y) > .75) Vec3.Z else Vec3.Y).cross(normal)
    val axis = across * (1.0 / across.length())
    val v = normal.cross(axis)
    val primary = if (abs(axis.x) >= abs(axis.z)) axis.x else axis.z
    val u = if (primary < 0) -axis else axis
    val offset = points.first().dot(normal)
    var low = Double.POSITIVE_INFINITY
    var high = Double.NEGATIVE_INFINITY
    for (p in points) {
        if (abs(p.dot(normal) - offset) > .01) return null
        val t = p.dot(v)
        low = minOf(low, t)
        high = maxOf(high, t)
    }
    if (high - low < .0001) return null
    val mid = (low + high) * .5
    // Avoid placing the line on a step or a vertex of a concave outline.
    var onVertex = false
    for (p in points) {
        val t = p.dot(v)
        if (abs(t - mid) < .00001) onVertex = true
        else if (t < mid) low = maxOf(low, t) else high = minOf(high, t)
    }
    val line = when {
        !onVertex -> mid
        mid - low >= high - mid -> (mid + low) * .5
        else -> (mid + high) * .5
    }
    val cuts = DoubleArray(points.size)
    var count = 0
    var a = points.last()
    var ay = a.dot(v) - line
    for (b in points) {
        val by = b.dot(v) - line
        if ((ay > 0) != (by > 0)) {
            val ax = a.dot(u)
            cuts[count++] = ax + (b.dot(u) - ax) * ay / (ay - by)
        }
        a = b
        ay = by
    }
    if (count < 2 || count % 2 != 0) return null
    cuts.sort(0, count)
    var best = 0
    for (i in 2 until count step 2) {
        if (cuts[i + 1] - cuts[i] > cuts[best + 1] - cuts[best] + 1e-7) best = i
    }
    if (cuts[best + 1] - cuts[best] < .0001) return null
    return u * ((cuts[best] + cuts[best + 1]) * .5) + v * line + normal * offset
}

private fun wallCode(point: Vec3, normal: Vec3, planes: List<RoomPlane>, north: Vec3): String? {
    val length = hypot(normal.x, normal.z)
    val heading = hypot(north.x, north.z)
    if (length < .5 || !north.isFinite() || !heading.isFinite() || heading < 1e-6) return null
    val axis = Vec3(normal.x / length, 0.0, normal.z / length)
    val at = point.dot(axis)
    var low = at
    var high = at
    var plus = false
    var minus = false
    for (plane in planes) {
        val kind = surface(plane.label)
        if (kind != Surface.WALL && kind != Surface.FLOOR && kind != Surface.CEILING) continue
        val corners = plane.corners
        if (corners.size !in 3..129 || corners.any { !it.isFinite() || it.dot(it) >= 1_000_000.0 }) continue
        for (p in corners) {
            val d = p.dot(axis)
            low = minOf(low, d)
            high = maxOf(high, d)
        }
        // Local probes distinguish the two sides of a recessed wall even when
        // the centre of the room falls outside the measured footprint.
        if (kind == Surface.FLOOR && !plane.extentOnly) {
            plus = plus || containsXZ(corners, point + axis * .08)
            minus = minus || containsXZ(corners, point - axis * .08)
        }
    }
    val outward = when {
        plus != minus -> if (plus) -axis else axis
        at > (low + high) * .5 + .01 -> axis
        at < (low + high) * .5 - .01 -> -axis
        else -> return null
    }
    val n = outward.x * north.x + outward.z * north.z
    val e = outward.x * north.z - outward.z * north.x
    return if (abs(n) >= abs(e)) {
        if (n >= 0) "N" else "S"
    } else {
        if (e >= 0) "E" else "W"
    }
}

private fun containsXZ(points: List<Vec3>, p: Vec3): Boolean {
    var inside = false
    var a = points.last()
    for (b in points) {
        if ((a.z > p.z) != (b.z > p.z) && a.x + (b.x - a.x) * (p.z - a.z) / (b.z - a.z) > p.x) {
            inside = !inside
        }
        a = b
    }
    return inside
}
