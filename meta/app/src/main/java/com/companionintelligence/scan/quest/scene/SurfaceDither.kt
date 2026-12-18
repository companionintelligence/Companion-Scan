package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.runtime.AlphaMode
import com.meta.spatial.runtime.DepthWrite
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
private const val MAX_SAMPLES = 512
private const val HALF = .011 // m, including the transparent edge of the sprite
private val palette = intArrayOf(
    surfaceRgb("Floor"), surfaceRgb("Ceiling"), surfaceRgb("Wall"),
    surfaceRgb("Door frame"), surfaceRgb("Window frame"),
)

/** Sparse geometry instead of alpha blending every pixel of every wall. The
 * grid is a projection of STAGE zero, independent of view, selection and bounds. */
internal class DitherGeometry {
    private val positions = FloatArray(MAX_SURFACES * MAX_SAMPLES * 12)
    private val uvs = FloatArray(MAX_SURFACES * MAX_SAMPLES * 8)
    private val x = DoubleArray(129)
    private val y = DoubleArray(129)
    private var previous: List<RoomPlane> = emptyList()
    var count = 0
        private set

    fun positions() = positions.copyOf(count * 12)
    fun uvs() = uvs.copyOf(count * 8)
    fun indices() = IntArray(count * 6) { i ->
        i / 6 * 4 + when (i % 6) { 0, 3 -> 0; 1 -> 1; 2, 4 -> 2; else -> 3 }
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
        val tile = palette.indexOf(surfaceRgb(plane.label))
        if (tile < 0) return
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
        val du = u * HALF
        val dv = v * HALF
        for (row in ceil(bottom / step).toInt()..floor(top / step).toInt()) {
            val cy = row * step
            val shift = if ((row and 1) == 0) 0.0 else .5
            for (col in ceil(left / step - shift).toInt()..floor(right / step - shift).toInt()) {
                val cx = (col + shift) * step
                if (!inside(cx, cy, points.size)) continue
                val px = base.x + cx * u.x + cy * v.x
                val py = base.y + cx * u.y + cy * v.y
                val pz = base.z + cx * u.z + cy * v.z
                for (corner in 0..3) {
                    val s = if (corner == 1 || corner == 2) 1.0 else -1.0
                    val t = if (corner >= 2) 1.0 else -1.0
                    val i = count * 4 + corner
                    positions[i * 3] = (px + s * du.x + t * dv.x).toFloat()
                    positions[i * 3 + 1] = (py + s * du.y + t * dv.y).toFloat()
                    positions[i * 3 + 2] = (pz + s * du.z + t * dv.z).toFloat()
                    uvs[i * 2] = ((tile + .5 + s * .5) / palette.size).toFloat()
                    uvs[i * 2 + 1] = (.5 + t * .5).toFloat()
                }
                count++
            }
        }
    }

    /** Even/odd containment plus clearance for the entire quad. Checking just
     * the center (or four corners) can bridge a thin notch in a concave floor. */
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
                if (rx * rx + ry * ry <= 2 * HALF * HALF) return false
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
    private var mesh: SceneMesh? = null
    private var dots: SceneObject? = null
    private var closed = false

    private fun ink(): SceneMaterial {
        material?.let { return it }
        val bitmap = Bitmap.createBitmap(32 * palette.size, 32, Bitmap.Config.ARGB_8888)
        val atlas = try {
            val canvas = Canvas(bitmap)
            val brush = Paint(Paint.ANTI_ALIAS_FLAG)
            for (i in palette.indices) {
                brush.color = (100 shl 24) or palette[i]
                canvas.drawCircle(16f + i * 32f, 16f, 12f, brush)
            }
            SceneTexture(bitmap).also { texture = it }
        } finally {
            bitmap.recycle()
        }
        return SceneMaterial(atlas, AlphaMode.TRANSLUCENT).also {
            material = it
            it.setUnlit(true)
            it.setSidedness(MaterialSidedness.DOUBLE_SIDED)
            it.setDepthWrite(DepthWrite.DISABLE)
        }
    }

    fun update(planes: List<RoomPlane>) {
        if (closed || !geometry.update(planes)) return
        val count = geometry.count
        if (count == 0) {
            dots?.setIsVisible(false)
            return
        }
        val indices = geometry.indices()
        val triangles = TriangleMesh(count * 4, indices.size, intArrayOf(0, indices.size), arrayOf(ink()))
        try {
            triangles.updateGeometry(0, geometry.positions(), null, geometry.uvs(), null)
            triangles.updatePrimitives(0, indices)
            val existing = mesh
            if (existing == null) {
                val batch = SceneMesh.fromTriangleMesh(triangles, false)
                mesh = batch
                dots = SceneObject(scene, batch, "scan_surface_dots", null)
            } else {
                existing.updateWithTriangleMesh(triangles, false)
                dots?.setIsVisible(true)
            }
        } finally {
            triangles.destroy()
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        runCatching { dots?.destroy() }
        runCatching { mesh?.destroy() }
        runCatching { material?.destroy() }
        runCatching { texture?.destroy() }
    }
}
