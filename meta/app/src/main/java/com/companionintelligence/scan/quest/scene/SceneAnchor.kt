package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.PI
import kotlin.math.round

/** The longest horizontal wall edge is a better heading than a clipped floor polygon.
 * Use a floor edge if there are no walls, or STAGE axes without a mapped room. */
internal fun roomYaw(planes: List<RoomPlane>): Double {
    var best: Vec3? = null
    var bestLength2 = 0.0
    var hasWall = false
    for (plane in planes) {
        val wall = plane.label == "Wall"
        if (!wall && (hasWall || plane.label != "Floor")) continue
        val p = plane.corners
        if (p.size !in 3..129 || p.any { !it.isFinite() || it.length() >= 1_000.0 }) continue
        for (i in p.indices) {
            val d = p[(i + 1) % p.size] - p[i]
            val length2 = d.x * d.x + d.z * d.z
            if (length2 < .5 * .5 || d.y * d.y > .01 * length2) continue
            if ((wall && !hasWall) || length2 > bestLength2) {
                best = d
                bestLength2 = length2
                hasWall = wall
            }
        }
    }
    return best?.let { atan2(it.x, it.z) } ?: 0.0
}

/**
 * A local, capture-only marker in Spatial STAGE. A repeated bearing starts as a display guide.
 * Parallax or a coherent measured foreground face can resolve a centre estimate. The rear extent is always
 * illustrative. Neither the centre nor the extents are survey measurements or uploaded tags.
 */
@ConsistentCopyVisibility
data class SceneAnchor internal constructor(
    val id: Long,
    val label: String,
    val confidence: Float,
    val estimated: Boolean,
    val center: Vec3,
    val rotation: Quat,
    val halfSize: Vec3,
) {
    /** The wrist and the Scan summary must agree on which tags need another view. */
    internal val uncertain: Boolean get() = !estimated || confidence !in .65f..1f

    /** The initial sightline only chooses which room axis gets the wider face.
     * Keep the triangulated centre and all extents, never rotate about the viewer. */
    internal fun aligned(yaw: Double): SceneAnchor {
        val z = rotation.rotate(Vec3.Z)
        val quarter = PI / 2
        val nearest = yaw + quarter * round((atan2(z.x, z.z) - yaw) / quarter)
        return copy(rotation = Quat.fromAxisAngle(Vec3.Y, nearest))
    }

    /** Test all six faces in the same local axes as the rendered cuboid, even from the side. */
    internal fun intersect(origin: Vec3, direction: Vec3): Double? {
        if (!origin.isFinite() || !direction.isFinite() || direction.length() < 1e-8) return null
        val inverse = rotation.inverse()
        val o = inverse.rotate(origin - center)
        val d = inverse.rotate(direction)
        var entry = Double.NEGATIVE_INFINITY
        var exit = Double.POSITIVE_INFINITY
        fun slab(x: Double, dx: Double, half: Double): Boolean {
            if (abs(dx) < 1e-8) return abs(x) <= half
            val a = (-half - x) / dx
            val b = (half - x) / dx
            entry = maxOf(entry, minOf(a, b))
            exit = minOf(exit, maxOf(a, b))
            return entry <= exit && exit > .01
        }
        if (!slab(o.x, d.x, halfSize.x) || !slab(o.y, d.y, halfSize.y) || !slab(o.z, d.z, halfSize.z)) return null
        return (if (entry > .01) entry else exit).takeIf { it.isFinite() }
    }

    /** A single continuous stroke follows the twelve edges, with no diagonals across the faces. */
    internal fun wireframe(): List<Vec3> {
        val x = rotation.rotate(Vec3.X) * halfSize.x
        val y = rotation.rotate(Vec3.Y) * halfSize.y
        val z = rotation.rotate(Vec3.Z) * halfSize.z
        val corners = arrayOf(
            center - x + y - z, center + x + y - z, center + x - y - z, center - x - y - z,
            center - x + y + z, center + x + y + z, center + x - y + z, center - x - y + z,
        )
        return EDGES.map { corners[it] }
    }

    private companion object {
        val EDGES = intArrayOf(0, 1, 5, 4, 0, 3, 7, 6, 2, 1, 5, 6, 2, 3, 7, 4, 0)
    }
}

/** The first bearing stays fixed while successive frames provide a wider baseline. */
internal data class Bearing(val origin: Vec3, val ray: Vec3) {
    /** Closest points of two rays. Reject near-parallel, divergent, far or skew pairs. */
    private fun triangulate(other: Bearing): Vec3? {
        val delta = other.origin - origin
        val dot = ray.dot(other.ray)
        val sin2 = 1.0 - dot * dot
        if (delta.length() < .10 || sin2 < .0036) return null
        val a = delta.dot(ray)
        val b = delta.dot(other.ray)
        val first = (a - b * dot) / sin2
        val second = (a * dot - b) / sin2
        if (first !in .28..8.0 || second !in .28..8.0) return null
        val p = origin + ray * first
        val q = other.origin + other.ray * second
        if ((p - q).length() > minOf(.09, .03 * minOf(first, second))) return null
        return (p + q) * .5
    }

    fun resolve(node: SceneNode, camera: RigidPose, prior: SceneAnchor?, front: Double? = null): SceneAnchor? {
        // Hold the last good estimate when parallax disappears or a detector jumps.
        val forward = camera.rotation.rotate(Vec3.Z)
        val parallax = triangulate(Bearing(camera.position, node.centerRay))
        // Estimate a shallow volume behind a coherent measured face. A distant
        // triangulation must never stretch the entire box through the obstacle.
        val range = front ?: parallax?.let { (it - camera.position).dot(forward) } ?: 1.5
        val corners = node.projectToPlane(camera, range)
        if (corners.size != 4) return prior
        val width = (corners[0] - corners[1]).length() * .5
        val height = (corners[0] - corners[3]).length() * .5
        if (width !in .005..5.0 || height !in .005..5.0) return prior
        val inset = (.65 * minOf(width, height)).coerceAtMost(.4)
        val estimate = if (front == null) parallax else {
            // Triangulated bearings can converge on the *front* of a planar
            // object too. Do not subtract half a box again after moving the head.
            camera.position + node.centerRay * ((front + inset) / node.centerRay.dot(forward))
        }
        if (prior?.estimated == true && (estimate == null ||
                (estimate - prior.center).length() > maxOf(.20, prior.halfSize.length()))) {
            // A newly measured obstruction supersedes a now-occluded estimate.
            if (front != null && (prior.center - camera.position).dot(forward) - prior.halfSize.z > front + .12) return null
            return prior
        }
        val target = estimate ?: (corners[0] + corners[2]) * .5
        val size = Vec3(width, height, inset)
        val smooth = prior != null && prior.estimated == (estimate != null)
        // Keep the initial orientation. Even a large head turn must never swivel a box.
        val center = when {
            prior == null || !smooth -> target
            estimate == null && (camera.position - origin).length() > .05 -> prior.center
            else -> prior.center + (target - prior.center) * .16
        }
        return SceneAnchor(
            node.id, node.label, node.confidence, estimate != null, center,
            // Fixed object bearing, not camera forward. Near vertical has no reliable azimuth.
            prior?.rotation ?: if (ray.x * ray.x + ray.z * ray.z < .0001) Quat.IDENTITY
                else Quat.fromAxisAngle(Vec3.Y, atan2(ray.x, ray.z)),
            if (prior != null && smooth) prior.halfSize + (size - prior.halfSize) * .16 else size,
        )
    }
}
