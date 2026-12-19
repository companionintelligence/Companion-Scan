package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs

/** A foreground surface is the front of a possible object, never its centre or a class prediction. */
internal data class SurfaceSample(val front: Double? = null, val contradicted: Boolean = false)

/** One tracking interval. Planes are replaced as a unit by RoomMapper. The mesh is optional. */
internal class RoomEvidence(val epoch: Int, val planes: List<RoomPlane>, val mesh: RoomMesh?) {
    private val floor = planes.singleOrNull { it.label == "Floor" && !it.extentOnly }
    private val shell = planes.filter { it.label in shellLabels }
    private val walls = shell.filter { it.label == "Wall" || it.label == "Door" }
    private val storage = planes.filter { it.label in storageLabels }
    private val yaw = roomYaw(planes)
    val footprint = planes.filter { it.label == "Floor" || it.label == "Wall" }.map { it.id }.toSet()

    /** Require a majority in the inner part of the detection, ignoring isolated triangles,
     * openings and distant background. Compare ranges along the optical axis even off-centre. */
    fun sample(node: SceneNode, camera: RigidPose): SurfaceSample {
        if (mesh == null) return SurfaceSample()
        val origin = camera.position
        val forward = camera.rotation.rotate(Vec3.Z)
        val ranges = ArrayList<Double>(5)
        var bare = 0
        var cabinet = 0
        for (i in -1..3) {
            val ray = if (i < 0) node.centerRay else {
                val v = node.centerRay * .6 + node.cornerRays[i] * .4
                v * (1 / v.length())
            }
            val range = mesh.hit(origin, ray)
            val boundary = shell.minOfOrNull { intersection(it.corners, origin, ray) ?: Double.POSITIVE_INFINITY }
                ?: Double.POSITIVE_INFINITY
            if (node.label == "chair" && storage.any {
                val t = intersection(it.corners, origin, ray)
                t != null && t <= boundary + .04 && range != null && abs(range - t) <= .09
            }) cabinet++
            if (range == null || range < .2) continue
            if (range >= boundary - .06) bare++ else ranges.add(range * ray.dot(forward))
        }
        if (cabinet >= 3 || (bare >= 3 && node.label in freeStanding)) return SurfaceSample(contradicted = true)
        if (ranges.size < 3) return SurfaceSample()
        ranges.sort()
        val front = ranges[ranges.size / 2]
        if (ranges.count { abs(it - front) <= maxOf(.08, front * .06) } < 3) return SurfaceSample()
        if (node.label == "chair" && continuousPanel(node, camera, front, mesh)) {
            return SurfaceSample(contradicted = true)
        }
        return SurfaceSample(front)
    }

    /** A seat should have some silhouette. Check whether a solid background panel
     * continues uninterrupted across the proposed left, right and upper edges.
     * Inverse optical range is linear across a planar face, even at an angle. */
    private fun continuousPanel(node: SceneNode, camera: RigidPose, front: Double, mesh: RoomMesh): Boolean {
        val origin = camera.position
        val forward = camera.rotation.rotate(Vec3.Z)
        val corners = node.projectToPlane(camera, 1.0)
        if (corners.size != 4) return false
        val center = (corners[0] + corners[2]) * .5 - origin
        fun range(v: Vec3): Double? {
            val d = v * (1 / v.length())
            return mesh.hit(origin, d)?.times(d.dot(forward))
        }
        val middle = range(center) ?: return false
        if (abs(middle - front) > .08) return false
        fun continues(side: Vec3): Boolean {
            val inner = range(center + side * .65) ?: return false
            val outer = range(center + side * 1.3) ?: return false
            val predicted = 2 / inner - 1 / middle
            return predicted > 0 && abs(outer - 1 / predicted) < .06
        }
        val side = (corners[1] - corners[0]) * .5
        val up = (corners[0] - corners[3]) * .5
        if (!continues(side) || !continues(-side)) return false
        // Low counters end below the upper probe. Require a much wider uninterrupted
        // face on both sides in that case, so a finite seat can keep its label.
        return continues(up) || (continues(side * 1.65) && continues(-side * 1.65))
    }

    /** Only auto-generated estimates enter here. Keep the collider, list and overlay on the same fit. */
    fun fit(source: SceneAnchor, eye: Vec3, measuredFace: Boolean = false): SceneAnchor? {
        if (shell.blocks(eye, source.center)) return null
        val box = source.aligned(yaw).bounded(shell) ?: return null
        val center = box.center
        val below = floor?.let { intersection(it.corners, center, -Vec3.Y) }
        // A partial floor is not a wall. Only an independent foreground surface may
        // support a box beyond its perimeter. Never extend the floor or snap to it there.
        if (floor != null && below == null && !measuredFace) return null
        val floorGap = below ?: floor?.corners?.firstOrNull()?.let { center.y - it.y }
        if (box.estimated && floorGap != null && box.label in freeStanding && floorGap - box.halfSize.y !in -0.25..0.25) return null
        if (box.label == "chair" && !measuredFace && storage.isNotEmpty()) {
            val offset = center - eye
            val distance = offset.length()
            val direction = offset * (1 / distance)
            if (storage.any {
                val t = intersection(it.corners, eye, direction)
                t != null && t <= distance + .06
            }) return null
        }

        val x = box.rotation.rotate(Vec3.X)
        val z = box.rotation.rotate(Vec3.Z)
        // Clip each side separately. A short return wall must not act like an infinite plane.
        fun span(axis: Vec3, size: Double): Double {
            var extent = size
            for (wall in walls) {
                val t = intersection(wall.corners, center, axis) ?: continue
                extent = minOf(extent, t - .005)
            }
            return extent
        }
        val l = span(-x, box.halfSize.x)
        val r = span(x, box.halfSize.x)
        val b = span(-z, box.halfSize.z)
        val f = span(z, box.halfSize.z)
        val clipped = box.copy(
            center = center + x * ((r - l) / 2) + z * ((f - b) / 2),
            halfSize = Vec3((r + l) / 2, box.halfSize.y, (f + b) / 2),
        )
        // Check diagonals and side midpoints against the real contour, including concave rooms.
        if (floor != null || walls.isNotEmpty()) {
            for (u in listOf(-l, 0.0, r)) for (v in listOf(-b, 0.0, f)) {
                if (u == 0.0 && v == 0.0) continue
                val p = center + x * u + z * v
                if ((p - center).length() > .02 && walls.blocks(center, p)) return null
                if (!measuredFace && floor != null && intersection(floor.corners, p, -Vec3.Y) == null) return null
            }
        }
        return clipped
    }

    private companion object {
        val shellLabels = setOf("Floor", "Ceiling", "Wall", "Door")
        val storageLabels = setOf("Storage", "Cabinet", "Storage furniture")
        val freeStanding = setOf("chair", "couch", "bed", "toilet", "refrigerator", "dining table")
    }
}

/** Loose rejection limits, in metres. Never resize an implausible label into a plausible one. */
internal fun SceneAnchor.plausible(): Boolean {
    val w = 2 * maxOf(halfSize.x, halfSize.z)
    val h = 2 * halfSize.y
    return when (label) {
        "chair" -> w <= 1.4 && h <= 1.55 && (!estimated || (w >= .18 && h >= .25))
        "cup", "wine glass" -> w <= .45 && h <= .45
        "bottle", "bowl", "fork", "spoon", "knife", "remote", "phone", "cell phone" -> w <= .65 && h <= .65
        "microwave", "toaster" -> w <= 1.2 && h <= .9
        "refrigerator" -> w <= 1.8 && h <= 2.6
        else -> w <= 3.6 && h <= 2.6
    }
}
