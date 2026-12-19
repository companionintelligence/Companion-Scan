package com.companionintelligence.scan.quest.scene

import android.graphics.Color
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.runtime.MaterialSidedness
import com.meta.spatial.runtime.Scene
import com.meta.spatial.runtime.SceneMaterial
import com.meta.spatial.runtime.SceneMesh
import com.meta.spatial.runtime.SceneObject
import com.meta.spatial.runtime.SceneTexture
import com.meta.spatial.runtime.TriangleMesh
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

private const val MAX_SURFACES = 16
// Keep the entire batch under 32768 vertices and 65536 indices, even in large rooms.
private const val MAX_SAMPLES = 340
private const val RADIUS = .013 // 22.5 mm across the flats, 26 mm across the tips
private const val SIN_60 = .8660254037844386
private val ringU = doubleArrayOf(1.0, .5, -.5, -1.0, -.5, .5)
private val ringV = doubleArrayOf(0.0, SIN_60, SIN_60, 0.0, -SIN_60, -SIN_60)
private val triangles = intArrayOf(0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5)
private val palette = intArrayOf(
    surfaceRgb("Floor"), surfaceRgb("Ceiling"), surfaceRgb("Wall"),
    surfaceRgb("Door frame"), surfaceRgb("Window frame"),
)

/** Sparse geometry instead of alpha blending every pixel of every wall. The
 * grid is a projection of STAGE zero, independent of view, selection and bounds. */
internal class DitherGeometry {
    private val positions = FloatArray(MAX_SURFACES * MAX_SAMPLES * 18)
    private val normals = Array(MAX_SURFACES * MAX_SAMPLES) { Vec3.ZERO }
    private val colors = IntArray(MAX_SURFACES * MAX_SAMPLES)
    private val x = DoubleArray(129)
    private val y = DoubleArray(129)
    private var previous: List<RoomPlane> = emptyList()
    var count = 0
        private set

    fun positions() = positions.copyOf(count * 18)
    fun colors() = IntArray(count * 6) { colors[it / 6] }
    fun normals() = FloatArray(count * 18) { i ->
        val n = normals[i / 18]
        when (i % 3) { 0 -> n.x; 1 -> n.y; else -> n.z }.toFloat()
    }
    fun indices() = IntArray(count * 12) { i ->
        i / 12 * 6 + triangles[i % 12]
    }

    /** MRUK replaces the list even when all the outlines are unchanged. */
    fun update(planes: List<RoomPlane>): Boolean {
        val size = minOf(planes.size, MAX_SURFACES)
        if (previous.size == size && previous.indices.all { previous[it] == planes[it] }) return false
        previous = planes.take(size)
        count = 0
        for (plane in previous) add(plane)
        return true
    }

    private fun add(plane: RoomPlane) {
        val points = plane.corners
        if (plane.id >= 0 || plane.extentOnly || points.size !in 3..129) return
        val rgb = surfaceRgb(plane.label)
        if (rgb !in palette) return
        val origin = points.first()
        var n = Vec3.ZERO
        var a = points.last() - origin
        for (point in points) {
            if (!point.isFinite() || point.dot(point) >= 1_000_000.0) return
            val b = point - origin
            n += a.cross(b)
            a = b
        }
        val area = n.length()
        if (area < 1e-8) return
        n *= 1.0 / area
        // Reversing winding only reflects one grid axis, leaving the dots in place.
        val across = (if (abs(n.y) > .75) Vec3.Z else Vec3.Y).cross(n)
        val u = across * (1.0 / across.length())
        val v = n.cross(u)
        val offset = origin.dot(n)
        var left = Double.POSITIVE_INFINITY
        var right = Double.NEGATIVE_INFINITY
        var bottom = Double.POSITIVE_INFINITY
        var top = Double.NEGATIVE_INFINITY
        for (i in points.indices) {
            val p = points[i]
            if (abs(p.dot(n) - offset) > .01) return
            x[i] = p.dot(u)
            y[i] = p.dot(v)
            left = minOf(left, x[i])
            right = maxOf(right, x[i])
            bottom = minOf(bottom, y[i])
            top = maxOf(top, y[i])
        }
        // Coarsen oversized outlines before visiting cells. Never truncate one end of a room.
        var step = .18
        while ((floor((right - left) / step) + 1) * (floor((top - bottom) / step) + 1) > MAX_SAMPLES) {
            step *= 1.25
        }
        val base = n * offset
        val du = u * RADIUS
        val dv = v * RADIUS
        for (row in ceil(bottom / step).toInt()..floor(top / step).toInt()) {
            val cy = row * step
            val shift = if ((row and 1) == 0) 0.0 else .5
            for (col in ceil(left / step - shift).toInt()..floor(right / step - shift).toInt()) {
                val cx = (col + shift) * step
                if (!inside(cx, cy, points.size)) continue
                val px = base.x + cx * u.x + cy * v.x
                val py = base.y + cx * u.y + cy * v.y
                val pz = base.z + cx * u.z + cy * v.z
                normals[count] = n
                colors[count] = 0xff000000.toInt() or rgb
                for (corner in ringU.indices) {
                    val s = ringU[corner]
                    val t = ringV[corner]
                    val i = count * 6 + corner
                    positions[i * 3] = (px + s * du.x + t * dv.x).toFloat()
                    positions[i * 3 + 1] = (py + s * du.y + t * dv.y).toFloat()
                    positions[i * 3 + 2] = (pz + s * du.z + t * dv.z).toFloat()
                }
                count++
            }
        }
    }

    /** Even/odd containment plus clearance for the entire disc. Checking just
     * the center or corners can bridge a thin notch in a concave floor. */
    private fun inside(cx: Double, cy: Double, size: Int): Boolean {
        var odd = false
        var j = size - 1
        for (i in 0 until size) {
            val dx = x[i] - x[j]
            val dy = y[i] - y[j]
            val length2 = dx * dx + dy * dy
            if (length2 > 0.0) {
                val t = (((cx - x[j]) * dx + (cy - y[j]) * dy) / length2).coerceIn(0.0, 1.0)
                val rx = cx - (x[j] + dx * t)
                val ry = cy - (y[j] + dy * t)
                if (rx * rx + ry * ry <= RADIUS * RADIUS) return false
                if ((y[j] > cy) != (y[i] > cy) && x[j] + dx * (cy - y[j]) / dy > cx) odd = !odd
            }
            j = i
        }
        return odd
    }
}

/** One texture, one unlit draw, no hit-test geometry. Scene thread only. */
internal class SurfaceDither(private val scene: Scene) : AutoCloseable {
    private val geometry = DitherGeometry()
    private var texture: SceneTexture? = null
    private var material: SceneMaterial? = null
    private var source: TriangleMesh? = null
    private var allocated = 0
    private var mesh: SceneMesh? = null
    private var dots: SceneObject? = null
    private var closed = false

    private fun ink(): SceneMaterial {
        material?.let { return it }
        // The SDK multiplies the sampled texel by the vertex color. A solid
        // white texel keeps the palette intact at every mip and viewing angle.
        val white = SceneTexture(Color.valueOf(Color.WHITE)).also { texture = it }
        return SceneMaterial(white).also {
            material = it
            it.setUnlit(true)
            it.setSidedness(MaterialSidedness.DOUBLE_SIDED)
        }
    }

    fun update(planes: List<RoomPlane>) {
        if (closed || !geometry.update(planes)) return
        val count = geometry.count
        if (count == 0) {
            dots?.setIsVisible(false)
            return
        }
        // Match Spatial SDK LineMesh: retain the CPU mesh, reallocate only on a
        // topology change, and initialize all vertex channels on first upload.
        val resize = count != allocated
        if (resize) {
            source?.destroy()
            val size = count * 12
            source = TriangleMesh(count * 6, size, intArrayOf(0, size), arrayOf(ink()))
            allocated = count
        }
        val data = checkNotNull(source)
        val uv = if (resize) FloatArray(count * 12) { .5f } else null
        data.updateGeometry(0, geometry.positions(), geometry.normals(), uv, geometry.colors())
        if (resize) data.updatePrimitives(0, geometry.indices())
        val existing = mesh
        if (existing == null) {
            val batch = SceneMesh.fromTriangleMesh(data, false)
            mesh = batch
            dots = SceneObject(scene, batch, "scan_surface_dots", null)
        } else existing.updateWithTriangleMesh(data, false)
        dots?.setIsVisible(true)
    }

    override fun close() {
        if (closed) return
        closed = true
        runCatching { dots?.destroy() }
        runCatching { mesh?.destroy() }
        runCatching { source?.destroy() }
        runCatching { material?.destroy() }
        runCatching { texture?.destroy() }
    }
}
