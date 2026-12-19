package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import kotlin.math.abs

/**
 * Local ray queries on a frozen, reviewed Scan mesh. Partition a private triangle order,
 * never the export buffer. Construction and traversal run on the vision worker.
 */
internal class MeshRays(private val vertices: FloatArray, private val indices: IntArray) {
    private val order = IntArray(indices.size / 3) { 3 * it }
    private fun coordinate(face: Int, corner: Int, axis: Int) =
        vertices[3 * indices[face + corner] + axis].toDouble()

    private inner class Node(val start: Int, val end: Int, level: Int) {
        val low = DoubleArray(3) { Double.POSITIVE_INFINITY }
        val high = DoubleArray(3) { Double.NEGATIVE_INFINITY }
        var left: Node? = null
        var right: Node? = null

        init {
            for (i in start until end) for (k in 0..2) for (axis in 0..2) {
                val value = coordinate(order[i], k, axis)
                low[axis] = minOf(low[axis], value)
                high[axis] = maxOf(high[axis], value)
            }
            if (end - start > 12 && level < 20) {
                val axis = (0..2).maxBy { high[it] - low[it] }
                val split = (low[axis] + high[axis]) * 1.5
                var mid = start
                for (i in start until end) {
                    val f = order[i]
                    if (coordinate(f, 0, axis) + coordinate(f, 1, axis) + coordinate(f, 2, axis) < split) {
                        order[i] = order[mid]
                        order[mid++] = f
                    }
                }
                if (mid in start + 1 until end) {
                    left = Node(start, mid, level + 1)
                    right = Node(mid, end, level + 1)
                }
            }
        }

        fun nearest(o: Vec3, d: Vec3, limit: Double): Double {
            var near = .01
            var far = limit
            for (axis in 0..2) {
                val x = when (axis) { 0 -> o.x; 1 -> o.y; else -> o.z }
                val dx = when (axis) { 0 -> d.x; 1 -> d.y; else -> d.z }
                if (abs(dx) < 1e-9) {
                    if (x < low[axis] || x > high[axis]) return limit
                } else {
                    val a = (low[axis] - x) / dx
                    val b = (high[axis] - x) / dx
                    near = maxOf(near, minOf(a, b))
                    far = minOf(far, maxOf(a, b))
                    if (near > far) return limit
                }
            }
            val first = left
            if (first != null) return right!!.nearest(o, d, first.nearest(o, d, limit))
            var best = limit
            for (i in start until end) {
                val f = order[i]
                val a = point(indices[f])
                val u = point(indices[f + 1]) - a
                val v = point(indices[f + 2]) - a
                val p = d.cross(v)
                val det = u.dot(p)
                if (abs(det) < 1e-10) continue
                val offset = o - a
                val s = offset.dot(p) / det
                if (s !in 0.0..1.0) continue
                val q = offset.cross(u)
                val t = d.dot(q) / det
                if (t < 0.0 || s + t > 1.0) continue
                val distance = v.dot(q) / det
                if (distance > .01 && distance < best) best = distance
            }
            return best
        }
    }

    private fun point(i: Int) = Vec3(
        vertices[3 * i].toDouble(), vertices[3 * i + 1].toDouble(), vertices[3 * i + 2].toDouble(),
    )

    private val root = Node(0, order.size, 0)
    fun hit(origin: Vec3, unit: Vec3) = root.nearest(origin, unit, 8.0).takeIf { it < 8.0 }
}
