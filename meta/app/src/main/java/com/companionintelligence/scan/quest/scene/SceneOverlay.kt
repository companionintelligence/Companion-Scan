package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.util.Log
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.MaterialSidedness
import com.meta.spatial.runtime.Scene
import com.meta.spatial.runtime.SceneMaterial
import com.meta.spatial.runtime.SceneMesh
import com.meta.spatial.runtime.SceneObject
import com.meta.spatial.runtime.SceneTexture
import com.meta.spatial.toolkit.LineMesh
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.sqrt

// Reference distance for label readability.
private const val DISPLAY_DISTANCE = 1.5
private const val MAX_BOXES = SceneGraph.MAX_ANCHORS
private const val MAX_PLANES = 16
private const val SLOT_COUNT = MAX_BOXES + MAX_PLANES + 3

internal data class OverlayMark(
    val id: Long,
    val text: String,
    val path: List<Vec3>,
    val caption: Vec3,
    val selected: Boolean,
    private val anchor: SceneAnchor? = null,
) {
    val solid get() = anchor == null || anchor.estimated || selected

    fun scale(eye: Vec3): Double {
        val distance = (caption - eye).length() / DISPLAY_DISTANCE
        return if (id < 0) distance.coerceIn(.5, 3.0)
            else (distance * (if (selected) 1.0 else .78)).coerceIn(.18, 1.8)
    }

    val center: Vec3 get() = anchor?.center ?: caption

    /** Face the eye in azimuth. Rolling or nodding in place must never turn a tag. */
    fun captionRotation(eye: Vec3): Quat {
        val to = caption - eye
        val horizontal = sqrt(to.x * to.x + to.z * to.z)
        val yaw = if (horizontal < .03) anchor?.rotation ?: Quat.IDENTITY
            else Quat.fromAxisAngle(Vec3.Y, atan2(to.x, to.z))
        // Keep floor and ceiling tabs from disappearing edge-on. At steep elevations
        // only, tip the text just enough to preserve half its projected height.
        val pitch = atan2(-to.y, horizontal)
        val relief = pitch - pitch.coerceIn(-PI / 3, PI / 3)
        return if (relief == 0.0) yaw else yaw * Quat.fromAxisAngle(Vec3.X, relief)
    }

    fun intersect(origin: Vec3, direction: Vec3): Double? =
        if (anchor != null) anchor.intersect(origin, direction) else intersection(path, origin, direction)
}

/** Build paths in Spatial STAGE coordinates. The original camera pose is part of each observation. */
internal fun overlayMarks(snapshot: SceneSnapshot?, selectedId: Long?, planes: List<RoomPlane>, eye: Vec3? = null): List<OverlayMark> {
    val marks = ArrayList<OverlayMark>(MAX_BOXES + MAX_PLANES)
    fun valid(vertices: List<Vec3>) = vertices.size in 3..128 &&
        vertices.all { it.isFinite() && it.length() < 1_000.0 } &&
        vertices.indices.all { (vertices[it] - vertices[(it + 1) % vertices.size]).length() > 0.0001 }

    if (snapshot != null) {
        val yaw = roomYaw(planes)
        for (source in snapshot.anchors.take(MAX_BOXES)) {
            val anchor = source.aligned(yaw).bounded(planes) ?: continue
            if (eye != null && planes.blocks(eye, anchor.center)) continue
            val path = anchor.wireframe()
            if (!valid(path.dropLast(1))) continue
            val above = anchor.center + Vec3.Y * (anchor.halfSize.y + .052)
            val caption = if (eye != null && planes.blocks(eye, above)) anchor.center else above
            val label = if (anchor.estimated) "≈ ${anchor.label}" else "Guide · ${anchor.label}"
            marks += OverlayMark(anchor.id, label, path, caption, anchor.id == selectedId, anchor)
        }
    }
    // Always include the selected plane in a busy room. Its boundary belongs to
    // the SDK, independently of whether this frame has any camera detections.
    val selected = planes.firstOrNull { it.id == selectedId }
    var remaining = MAX_PLANES
    for (plane in listOfNotNull(selected).asSequence() + planes.asSequence().filterNot { it.id == selectedId }) {
        if (plane.id >= 0 || plane.corners.size !in 3..129) continue
        val p = plane.corners.let { if (it.first() == it.last()) it.dropLast(1) else it }
        if (!valid(p)) continue
        val center = p.fold(Vec3.ZERO) { sum, v -> sum + v } * (1.0 / p.size)
        marks += OverlayMark(plane.id, plane.label, p + p.first(), center, plane.id == selectedId)
        if (--remaining == 0) break
    }
    return marks
}

private fun Vec3.vector() = Vector3(x.toFloat(), y.toFloat(), z.toFloat())

/**
 * Draw on the same scene thread as the hand panel. No entities, collision shapes,
 * system-wide anchors or Android panels are added to the user's interaction space.
 * Update at the panel cadence, passing null when no live snapshot remains.
 */
internal class SceneOverlay(private val scene: Scene) : AutoCloseable {
    // Separate pools keep the native paths and their materials stable when the
    // detection count changes, including one dedicated slot for the selection.
    private val slots = arrayOfNulls<Slot>(SLOT_COUNT)
    private var closed = false

    fun update(
        snapshot: SceneSnapshot?, selectedId: Long?, planes: List<RoomPlane>,
        sync: OverlayMark? = null, cursor: OverlayMark? = null,
    ) {
        if (closed) return
        try {
            val viewer = scene.getViewerPose()
            val eye = Vec3(viewer.t.x.toDouble(), viewer.t.y.toDouble(), viewer.t.z.toDouble())
            val marks = overlayMarks(snapshot, selectedId, planes, eye) + listOfNotNull(sync, cursor)
            var boxes = 0
            var surfaces = MAX_BOXES
            var selected = false
            if (marks.isNotEmpty()) {
                for (mark in marks) {
                    val index = when {
                        mark === sync -> slots.lastIndex - 1
                        mark === cursor -> slots.lastIndex - 2
                        mark.selected -> { selected = true; slots.lastIndex }
                        mark.id < 0 -> surfaces++
                        else -> boxes++
                    }
                    val slot = slots[index] ?: Slot(scene, index).also { slots[index] = it }
                    slot.show(mark, eye)
                }
            }
            for (i in boxes until MAX_BOXES) slots[i]?.hide()
            for (i in surfaces until slots.lastIndex - 2) slots[i]?.hide()
            if (sync == null) slots[slots.lastIndex - 1]?.hide()
            if (cursor == null) slots[slots.lastIndex - 2]?.hide()
            if (!selected) slots.last()?.hide()
        } catch (failure: RuntimeException) {
            // An optional visual aid failing must not stop capture or the controls.
            Log.w("SceneOverlay", "Overlay unavailable (${failure.javaClass.simpleName})")
            close()
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        for (slot in slots) slot?.close()
        slots.fill(null)
    }

    /** Reuse the native paths, texture and mesh even when tracker IDs continually change. */
    private class Slot(scene: Scene, index: Int) : AutoCloseable {
        private val highlight = index >= MAX_BOXES + MAX_PLANES
        private val tint = when {
            highlight -> Color.rgb(255, 204, 75)
            index >= MAX_BOXES -> Color.rgb(106, 193, 255)
            else -> Color.rgb(220, 229, 248)
        }
        private val strokeTexture = SceneTexture(Color.valueOf(tint))
        private val stroke = SceneMaterial(strokeTexture).apply { setUnlit(true) }
        private val thickness = when {
            highlight -> .006f
            index >= MAX_BOXES -> .005f
            else -> .003f
        }
        private val path = LineMesh(stroke, thickness, "scan_outline_$index").apply { create(scene) }
        private var shown = false
        private var lastPath: List<Vec3>? = null
        private var caption: String? = null
        private val bitmap = Bitmap.createBitmap(320, 64, Bitmap.Config.ARGB_8888)
        private val canvas = Canvas(bitmap)
        private val pixels = ByteBuffer.allocateDirect(bitmap.byteCount)
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            typeface = Typeface.DEFAULT_BOLD
            color = Color.rgb(4, 22, 32)
        }
        private val texture = SceneTexture(bitmap)
        private val material = SceneMaterial(texture).apply {
            setUnlit(true)
            setSidedness(MaterialSidedness.DOUBLE_SIDED)
        }
        // singleSidedQuad takes half-extents. Its UV origin is at the upper left.
        private val quad = SceneMesh.singleSidedQuad(0.18f, 0.036f, material)
        private val sign = SceneObject(scene, quad, "scan_caption_$index", null)

        fun show(mark: OverlayMark, eye: Vec3) {
            if (!shown || lastPath != mark.path) {
                path.setPath(mark.path.map { it.vector() })
                lastPath = mark.path
            }
            path.setVisible(mark.solid)
            // LineMesh builds eye-facing ribbons. Refresh their orientation after a head
            // movement even when every STAGE vertex stayed fixed.
            if (mark.solid) path.update()
            if (mark.text.isEmpty()) {
                sign.setIsVisible(false)
                shown = true
                return
            }
            if (caption != mark.text) {
                val text = mark.text
                caption = text
                canvas.drawColor(tint)
                paint.textSize = 40f
                paint.textSize *= minOf(1f, (bitmap.width - 24f) / paint.measureText(text).coerceAtLeast(1f))
                canvas.drawText(text, bitmap.width / 2f, (bitmap.height - paint.ascent() - paint.descent()) / 2f, paint)
                pixels.clear()
                bitmap.copyPixelsToBuffer(pixels)
                pixels.rewind()
                texture.update(pixels, bitmap.width, bitmap.height, bitmap.rowBytes)
            }
            sign.setPosition(mark.caption.vector())
            val q = mark.captionRotation(eye)
            sign.setRotationQuat(Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()))
            val scale = mark.scale(eye).toFloat()
            sign.setScale(Vector3(scale, scale, scale))
            sign.setIsVisible(true)
            shown = true
        }

        fun hide() {
            if (!shown) return
            path.setVisible(false)
            sign.setIsVisible(false)
            shown = false
        }

        override fun close() {
            runCatching { path.destroy() }
            runCatching { stroke.destroy() }
            runCatching { strokeTexture.destroy() }
            runCatching { sign.destroy() }
            runCatching { quad.destroy() }
            runCatching { material.destroy() }
            runCatching { texture.destroy() }
            bitmap.recycle()
        }
    }
}
