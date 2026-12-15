package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs

/** Mapped boundary in the current Spatial STAGE. A negative local handle never aliases a camera track. */
data class RoomPlane(val id: Long, val label: String, val corners: List<Vec3>, val extentOnly: Boolean = false)

/** Ray against a possibly concave 3D polygon, including paths whose last vertex repeats the first. */
internal fun intersection(vertices: List<Vec3>, origin: Vec3, direction: Vec3): Double? {
    if (vertices.size !in 3..129 || !origin.isFinite() || !direction.isFinite() || vertices.any { !it.isFinite() }) return null
    val base = vertices.first()
    var normal = Vec3.ZERO
    var previous = vertices.last() - base
    for (p in vertices) {
        val v = p - base
        normal += previous.cross(v)
        previous = v
    }
    val denominator = normal.dot(direction)
    if (abs(denominator) < 1e-8) return null
    val distance = normal.dot(base - origin) / denominator
    if (distance <= 0.01 || !distance.isFinite()) return null
    val hit = origin + direction * distance
    val u = if (abs(normal.x) > abs(normal.z)) Vec3.Z else Vec3.X
    val v = normal.cross(u)
    var inside = false
    var a = vertices.last() - hit
    for (p in vertices) {
        val b = p - hit
        val ay = a.dot(v)
        val by = b.dot(v)
        if ((ay > 0) != (by > 0) && a.dot(u) + (b - a).dot(u) * ay / (ay - by) > 0) inside = !inside
        a = b
    }
    return distance.takeIf { inside }
}
