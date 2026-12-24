package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.SystemClock
import android.text.TextPaint
import android.util.Log
import com.companionintelligence.scan.quest.Hand
import com.companionintelligence.scan.quest.identify.ObjectCard
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.AlphaMode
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
private const val MAX_BOXES = SceneGraph.MAX_ANCHORS + 32
private const val MAX_PLANES = 16
private const val SLOT_COUNT = MAX_BOXES + MAX_PLANES + 3
/** Recovery indexes after the slots: the viewer's pose and layout, then the pinched object's card. */
private const val CARD_INDEX = SLOT_COUNT + 1
/** Between a caption and its card, in metres at unit scale. */
private const val CARD_GAP = .006

internal data class OverlayMark(
    val id: Long,
    val text: String,
    val path: List<Vec3>,
    val caption: Vec3,
    val selected: Boolean,
    private val anchor: SceneAnchor? = null,
    val code: String? = null,
    val pin: Vec3? = null,
    val accent: Int? = null,
) {
    val tag: TagStyle = when {
        accent != null -> TagStyle(text, accent, false, false)
        code != null && !selected -> TagStyle(code, surfaceRgb(text), true, false)
        code != null -> TagStyle("$code · $text", GOLD, false, true)
        anchor != null -> {
            val kind = tagCategory(anchor.label)
            TagStyle(text, if (selected) GOLD else kind.rgb, false, selected, kind)
        }
        else -> TagStyle(text, GOLD, false, selected)
    }

    val solid get() = anchor == null || anchor.estimated || selected
    // Only a selected 3D object gets a tint. Its wireframe, hit target and fill use the same anchor.
    val fill get() = if (selected) anchor else null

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

private fun valid(vertices: List<Vec3>) = vertices.size in 3..128 &&
        vertices.all { it.isFinite() && it.length() < 1_000.0 } &&
        vertices.indices.all { (vertices[it] - vertices[(it + 1) % vertices.size]).length() > 0.0001 }

/** One room layout shared by pointer, selection and rendering on the scene thread. */
internal class SurfaceLayout {
    private var source = emptyList<RoomPlane>()
    private var heading = Vec3.Z
    private var selection: Long? = null
    private var cached = emptyList<OverlayMark>()
    var visible = emptyList<RoomPlane>()
        private set

    fun marks(planes: List<RoomPlane>, selectedId: Long?, north: Vec3): List<OverlayMark> {
        val picked = selectedId?.takeIf { it < 0 }
        if (planes == source && heading == north && selection == picked) return cached
        val marks = ArrayList<OverlayMark>(MAX_PLANES)
        // Always include the selected plane in a busy room. Its boundary belongs to
        // the SDK, independently of whether this frame has any camera detections.
        val selected = planes.firstOrNull { it.id == picked }
        var remaining = MAX_PLANES
        for (plane in listOfNotNull(selected).asSequence() + planes.asSequence().filterNot { it.id == picked }) {
            if (plane.id >= 0 || plane.corners.size !in 3..129) continue
            val p = plane.corners.let { if (it.first() == it.last()) it.dropLast(1) else it }
            if (!valid(p)) continue
            val guide = surfaceGuide(plane, planes, north) ?: continue
            marks += OverlayMark(plane.id, plane.label, p + p.first(), guide.position, plane.id == picked,
                code = guide.code)
            if (--remaining == 0) break
        }
        // Preserve room order across selection changes so the dot batch stays cached.
        visible = planes.filter { plane -> marks.any { it.id == plane.id } }
        source = planes
        heading = north
        selection = picked
        cached = marks
        return cached
    }
}

/** Build paths in Spatial STAGE coordinates. The original camera pose is part of each observation. */
internal fun overlayMarks(
    snapshot: SceneSnapshot?, selectedId: Long?, planes: List<RoomPlane>, eye: Vec3? = null,
    editor: BoxEditor? = null, north: Vec3 = Vec3.Z, layout: SurfaceLayout = SurfaceLayout(),
    names: Map<Long, String> = emptyMap(),
): List<OverlayMark> {
    val marks = ArrayList<OverlayMark>(MAX_BOXES + MAX_PLANES)
    if (snapshot != null || editor != null) {
        val yaw = roomYaw(planes)
        val detected = snapshot?.anchors.orEmpty()
        for (source in (editor?.merged(detected) ?: detected).take(MAX_BOXES)) {
            // A user fit already has a frozen upright basis. Do not turn or truncate it
            // when the measured plane set changes.
            val manual = editor != null && (editor.edits.any { it.id == source.id } || editor.preview === source)
            val anchor = if (manual || snapshot?.doorwayPreview == true) source else source.aligned(yaw).bounded(planes) ?: continue
            if (eye != null && planes.blocks(eye, anchor.center)) continue
            val path = anchor.wireframe()
            if (!valid(path.dropLast(1))) continue
            val top = anchor.center + Vec3.Y * anchor.halfSize.y
            // Lay the callout to one side of the pin without inheriting head pitch or roll.
            // Ease the lateral offset to zero directly overhead where azimuth is undefined.
            val right = if (eye == null) Vec3.ZERO else Vec3.Y.cross(top - eye)
            val above = top + Vec3.Y * .115 + right * (.10 / maxOf(.32, right.length()))
            val caption = if (eye != null && (planes.blocks(eye, above) || planes.blocks(eye, top))) anchor.center else above
            // A name the walk's server gave this object (pinch-identify) reads in place of its kind, and alone: a tag
            // is short.
            val named = names[anchor.id]
            val label = when {
                manual -> anchor.label
                named != null -> named
                anchor.estimated -> "≈ ${anchor.label}"
                else -> "Guide · ${anchor.label}"
            }
            marks += OverlayMark(anchor.id, label, path, caption, anchor.id == selectedId, anchor,
                pin = if (caption == above) top else null)
        }
    }
    marks.addAll(layout.marks(planes, selectedId, north))
    return marks
}

private fun Vec3.vector() = Vector3(x.toFloat(), y.toFloat(), z.toFloat())

/**
 * Where a card goes: by its object's caption while that is drawn as selected, and where it last was once the tracker
 * lets the box go, as it may before the walk's server has answered. A kept place is not shown through the walls of
 * the room its box was last drawn in, or of the room the wearer is in. While the head is not tracked there is no
 * card, and the place is kept.
 */
internal class CardPlace {
    private var last: OverlayMark? = null
    private var walls: List<RoomPlane> = emptyList()

    fun of(
        card: ObjectCard?, marks: List<OverlayMark>, eye: Vec3, planes: List<RoomPlane>, tracked: Boolean = true,
    ): OverlayMark? {
        val id = card?.objectId
        val drawn = marks.firstOrNull { it.selected && it.id == id }
        if (last?.id != id) walls = emptyList()
        last = drawn ?: last?.takeIf { it.id == id }
        // A doorway preview can draw the box with no walls of its own.
        if (drawn != null && planes.isNotEmpty()) walls = planes
        if (!tracked) return null
        // A drawn mark has already passed the wall test.
        return drawn ?: last?.takeUnless { walls.blocks(eye, it.center) || planes.blocks(eye, it.center) }
    }
}

/** Native scene objects can go stale during focus changes. Isolate each failed draw
 * and pause retries rather than allocating a replacement at the display frame rate. */
internal class OverlayRecovery(
    size: Int,
    private val failed: (Int, RuntimeException) -> Unit,
    private val recovered: (Int) -> Unit,
) {
    private val after = LongArray(size)
    private val delayMs = LongArray(size)

    inline fun draw(index: Int, now: Long, render: () -> Unit) {
        if (now < after[index]) return
        try {
            render()
        } catch (failure: RuntimeException) {
            delayMs[index] = (delayMs[index] * 2).coerceIn(300L, 10_000L)
            after[index] = now + delayMs[index]
            failed(index, failure)
            return
        }
        if (delayMs[index] > 0) {
            delayMs[index] = 0
            after[index] = 0
            recovered(index)
        }
    }
}

/**
 * Draw on the same scene thread as the hand panel. No entities, collision shapes,
 * system-wide anchors or Android panels are added to the user's interaction space.
 * Update at the panel cadence, passing null when no live snapshot remains.
 */
internal class SceneOverlay(private val scene: Scene, private val layout: SurfaceLayout) : AutoCloseable {
    // Separate pools keep the native paths and their materials stable when the
    // detection count changes, including one dedicated slot for the selection.
    private val slots = arrayOfNulls<Slot>(SLOT_COUNT)
    // Independent slots keep controller movement off the scene and vision update path.
    private val legends = arrayOfNulls<Slot>(4)
    private var legendFailed = false

    fun controllerLabels(head: RigidPose?, left: Vec3? = null, right: Vec3? = null) {
        if (closed || legendFailed) return
        if (head == null) {
            for (slot in legends) slot?.hide()
            return
        }
        try {
            for (side in Hand.entries) {
                val marks = controllerLegend(head, side.of(left, right), side)
                for (row in 0..1) {
                    val i = side.of(0, 2) + row
                    val mark = marks.getOrNull(row)
                    if (mark == null) legends[i]?.hide()
                    else {
                        val slot = legends[i] ?: Slot(scene, SLOT_COUNT + i).also { legends[i] = it }
                        slot.show(mark, head.position, null, 0L)
                    }
                }
            }
        } catch (failure: RuntimeException) {
            legendFailed = true
            for (slot in legends) runCatching { slot?.hide() }
            Log.w("SceneOverlay", "Controller labels unavailable (${failure.javaClass.simpleName})")
        }
    }

    private val arrivals = TagArrivals()
    private var animating = false
    private var dither: SurfaceDither? = null
    private var ditherUnavailable = false
    private var fill: SelectionFill? = null
    private var fillUnavailable = false
    private var card: CardSlot? = null
    private val cardPlace = CardPlace()
    private var closed = false
    // The final guard is for the shared viewer pose and layout. A bad line, pin or
    // caption only retires its own native resources. close() is for teardown only.
    private val recovery = OverlayRecovery(SLOT_COUNT + 2, failed = { index, failure ->
        if (index == SLOT_COUNT) {
            animating = false
            for (slot in slots) runCatching { slot?.hide() }
            runCatching { fill?.hide() }
            runCatching { card?.hide() }
            runCatching { dither?.update(emptyList()) }
        } else if (index == CARD_INDEX) {
            runCatching { card?.close() }
            card = null
        } else {
            runCatching { slots[index]?.close() }
            slots[index] = null
        }
        Log.w("SceneOverlay", "Overlay retry $index (${failure.javaClass.simpleName})")
    }, recovered = { index -> Log.i("SceneOverlay", "Overlay recovered $index") })

    private fun hide(index: Int, now: Long) {
        val slot = slots[index] ?: return
        recovery.draw(index, now) { slot.hide() }
    }

    fun update(
        snapshot: SceneSnapshot?, selectedId: Long?, planes: List<RoomPlane>,
        sync: OverlayMark? = null, cursor: OverlayMark? = null, editor: BoxEditor? = null,
        north: Vec3 = Vec3.Z, names: Map<Long, String> = emptyMap(), objectCard: ObjectCard? = null,
        tracked: Boolean = true,
    ) {
        if (closed) return
        val now = SystemClock.uptimeMillis()
        recovery.draw(SLOT_COUNT, now) {
            val viewer = scene.getViewerPose()
            val eye = Vec3(viewer.t.x.toDouble(), viewer.t.y.toDouble(), viewer.t.z.toDouble())
            val marks = overlayMarks(snapshot, selectedId, planes, eye, editor, north, layout, names) +
                listOfNotNull(sync, cursor)
            arrivals.update(now, marks)
            animating = false
            if (!ditherUnavailable && (planes.isNotEmpty() || dither != null)) {
                try {
                    (dither ?: SurfaceDither(scene).also { dither = it }).update(layout.visible)
                } catch (failure: RuntimeException) {
                    ditherUnavailable = true
                    dither?.close()
                    dither = null
                    Log.w("SceneOverlay", "Surface dots unavailable (${failure.javaClass.simpleName})")
                }
            }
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
                    recovery.draw(index, now) {
                        val slot = slots[index] ?: Slot(scene, index).also { slots[index] = it }
                        if (slot.show(mark, eye, arrivals.since(mark), now)) animating = true
                    }
                }
            }
            for (i in boxes until MAX_BOXES) hide(i, now)
            for (i in surfaces until slots.lastIndex - 2) hide(i, now)
            if (sync == null) hide(slots.lastIndex - 1, now)
            if (cursor == null) hide(slots.lastIndex - 2, now)
            if (!selected) hide(slots.lastIndex, now)
            // The card sits by the caption of the object it is about while that is selected.
            val anchor = cardPlace.of(objectCard, marks, eye, planes, tracked)
            recovery.draw(CARD_INDEX, now) {
                if (objectCard == null || anchor == null) card?.hide()
                else (card ?: CardSlot(scene).also { card = it }).show(objectCard, anchor, eye)
            }
            if (!fillUnavailable) {
                try {
                    val bounds = marks.firstOrNull { it.fill != null }?.fill
                    if (bounds == null) fill?.hide()
                    else (fill ?: SelectionFill(scene).also { fill = it }).show(bounds)
                } catch (failure: RuntimeException) {
                    fillUnavailable = true
                    fill?.close()
                    fill = null
                    Log.w("SceneOverlay", "Selection tint unavailable (${failure.javaClass.simpleName})")
                }
            }
        }
    }

    /** Scene cadence for the reveal only. Do not resample vision or upload pixels here. */
    fun animate(now: Long) {
        if (closed || !animating) return
        animating = false
        for (i in slots.indices) {
            val slot = slots[i] ?: continue
            recovery.draw(i, now) { if (slot.animate(now)) animating = true }
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        for (slot in slots) slot?.close()
        slots.fill(null)
        for (slot in legends) slot?.close()
        legends.fill(null)
        layout.marks(emptyList(), null, Vec3.Z)
        dither?.close()
        dither = null
        fill?.close()
        fill = null
        card?.close()
        card = null
    }

    /** One card, redrawn only when its words change. */
    private class CardSlot(scene: Scene) : AutoCloseable {
        private val bitmap = Bitmap.createBitmap(CARD_PIXELS_WIDE, CARD_PIXELS_HIGH, Bitmap.Config.ARGB_8888)
        private val canvas = Canvas(bitmap)
        private val pixels = ByteBuffer.allocateDirect(bitmap.byteCount)
        private val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
        private val texture = SceneTexture(bitmap)
        private val material = SceneMaterial(texture, AlphaMode.TRANSLUCENT).apply {
            setUnlit(true)
            setSidedness(MaterialSidedness.DOUBLE_SIDED)
        }
        private val quad = SceneMesh.singleSidedQuad(CARD_WIDTH / 2, CARD_HEIGHT / 2, material)
        private val sign = SceneObject(scene, quad, "scan_object_card", null)
        private var drawn: ObjectCard? = null
        private var shown = false

        fun show(card: ObjectCard, mark: OverlayMark, eye: Vec3) {
            if (drawn != card) {
                drawCard(canvas, paint, card)
                pixels.clear()
                bitmap.copyPixelsToBuffer(pixels)
                pixels.rewind()
                texture.update(pixels, bitmap.width, bitmap.height, bitmap.rowBytes)
                drawn = card
            }
            val q = mark.captionRotation(eye)
            val scale = mark.scale(eye)
            val center = mark.caption + Vec3.Y * (((TAG_HEIGHT + CARD_HEIGHT) / 2 + CARD_GAP) * scale)
            sign.setRotationQuat(Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()))
            sign.setScale(Vector3(scale.toFloat(), scale.toFloat(), scale.toFloat()))
            sign.setPosition(center.vector())
            if (!shown) sign.setIsVisible(true)
            shown = true
        }

        fun hide() {
            if (shown) sign.setIsVisible(false)
            shown = false
        }

        override fun close() {
            runCatching { sign.destroy() }
            runCatching { quad.destroy() }
            runCatching { material.destroy() }
            runCatching { texture.destroy() }
            bitmap.recycle()
        }
    }

    /** Reuse one translucent unit cube through selection changes and during a live two-hand fit. */
    private class SelectionFill(scene: Scene) : AutoCloseable {
        private val texture = SceneTexture(Color.valueOf(Color.argb(46, 255, 204, 75)))
        private val material = SceneMaterial(texture, AlphaMode.TRANSLUCENT).apply {
            setUnlit(true)
            setSidedness(MaterialSidedness.FRONT_SIDED)
        }
        private val mesh = SceneMesh.box(Vector3(-.5f, -.5f, -.5f), Vector3(.5f, .5f, .5f), material)
        private val volume = SceneObject(scene, mesh, "scan_selected_box", null)
        private var last: SceneAnchor? = null

        fun show(box: SceneAnchor) {
            if (last == box) return
            val q = box.rotation
            volume.setPosition(box.center.vector())
            volume.setRotationQuat(Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()))
            volume.setScale((box.halfSize * 2.0).vector())
            if (last == null) volume.setIsVisible(true)
            last = box
        }

        fun hide() {
            if (last != null) volume.setIsVisible(false)
            last = null
        }

        override fun close() {
            runCatching { volume.destroy() }
            runCatching { mesh.destroy() }
            runCatching { material.destroy() }
            runCatching { texture.destroy() }
        }
    }

    /** Reuse the native paths, texture and mesh even when tracker IDs continually change. */
    private class Slot(private val scene: Scene, private val index: Int) : AutoCloseable {
        private val highlight = index >= MAX_BOXES + MAX_PLANES
        private var strokeRgb = if (highlight) GOLD else 0x72C6FF
        private val strokeTexture = SceneTexture(Color.valueOf(Color.BLACK or strokeRgb))
        private val stroke = SceneMaterial(strokeTexture).apply { setUnlit(true) }
        private val thickness = when {
            highlight -> .002f
            index >= MAX_BOXES -> .0012f
            else -> .001f
        }
        private val path = LineMesh(stroke, thickness, "scan_outline_$index").apply { create(scene) }
        private var shown = false
        private var lastPath: List<Vec3>? = null
        private var caption: TagStyle? = null
        private var pin: Pin? = null
        private var start: Long? = null
        private var baseScale = 1f
        private var underline = 0f
        private var labelCenter = Vec3.ZERO
        private var pivot = Vec3.ZERO
        private val bitmap = Bitmap.createBitmap(320, 64, Bitmap.Config.ARGB_8888)
        private val canvas = Canvas(bitmap)
        private val pixels = ByteBuffer.allocateDirect(bitmap.byteCount)
        private val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
        private val texture = SceneTexture(bitmap)
        private val material = SceneMaterial(texture, AlphaMode.TRANSLUCENT).apply {
            setUnlit(true)
            setSidedness(MaterialSidedness.DOUBLE_SIDED)
        }
        private val quad = SceneMesh.singleSidedQuad(TAG_WIDTH / 2, TAG_HEIGHT / 2, material)
        private val sign = SceneObject(scene, quad, "scan_caption_$index", null)

        fun show(mark: OverlayMark, eye: Vec3, born: Long?, now: Long): Boolean {
            start = born
            if (strokeRgb != mark.tag.accent) {
                strokeRgb = mark.tag.accent
                // Only the solid wire, dot and leader share this material.
                stroke.setAlbedoColor(Color.valueOf(Color.BLACK or strokeRgb))
            }
            if (mark.pin == null) pin?.hide()
            if (mark.path.isNotEmpty() && (!shown || lastPath != mark.path)) {
                path.setPath(mark.path.map { it.vector() })
                lastPath = mark.path
            }
            path.setVisible(mark.solid && mark.path.isNotEmpty())
            // LineMesh builds eye-facing ribbons. Refresh their orientation after a head
            // movement even when every STAGE vertex stayed fixed.
            if (mark.solid && mark.path.isNotEmpty()) path.update()
            if (mark.text.isEmpty()) {
                sign.setIsVisible(false)
                shown = true
                return false
            }
            val style = mark.tag
            if (caption != style) {
                bitmap.eraseColor(Color.TRANSPARENT)
                underline = style.draw(canvas, paint)
                caption = style
                pixels.clear()
                bitmap.copyPixelsToBuffer(pixels)
                pixels.rewind()
                texture.update(pixels, bitmap.width, bitmap.height, bitmap.rowBytes)
            }
            labelCenter = mark.caption
            pivot = labelCenter
            val q = mark.captionRotation(eye)
            sign.setRotationQuat(Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()))
            baseScale = mark.scale(eye).toFloat()
            if (mark.pin != null) {
                pivot = labelCenter + q.rotate(Vec3(-underline.toDouble(), -TAG_HEIGHT * .4, 0.0) * baseScale.toDouble())
                (pin ?: Pin(scene, index, stroke).also { pin = it }).place(mark.pin, pivot)
            }
            shown = true
            return render(now)
        }

        fun animate(now: Long) = shown && start != null && render(now)

        private fun render(now: Long): Boolean {
            val elapsed = start?.let { now - it } ?: REVEAL_MS
            if (elapsed >= REVEAL_MS) start = null
            pin?.render(elapsed, baseScale)
            // Animate the transform only. A solid albedo on a textured sign can replace
            // the entire glyph texture with an opaque rectangle on Quest.
            val fraction = reveal(elapsed, 190, REVEAL_MS)
            if (fraction > 0f) {
                val size = baseScale * fraction
                val center = if (fraction == 1f) labelCenter else pivot + (labelCenter - pivot) * fraction.toDouble()
                sign.setScale(Vector3(size, size, size))
                sign.setPosition(center.vector())
            }
            sign.setIsVisible(fraction > 0f)
            return start != null
        }

        fun hide() {
            if (!shown) return
            pin?.hide()
            path.setVisible(false)
            sign.setIsVisible(false)
            shown = false
        }

        override fun close() {
            pin?.close()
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

/** The leader is anchored on the box, including while the caption faces the viewer. */
private class Pin(scene: Scene, index: Int, material: SceneMaterial) : AutoCloseable {
    private val sphere = SceneMesh.sphere(.008f, material)
    private val line = SceneMesh.box(Vector3(-.0007f, 0f, -.0007f), Vector3(.0007f, 1f, .0007f), material)
    private val dot = SceneObject(scene, sphere, "scan_dot_$index", null)
    private val stem = SceneObject(scene, line, "scan_leader_$index", null)
    private var length = 0f
    private var shown = false

    fun place(top: Vec3, end: Vec3) {
        val axis = end - top
        val distance = axis.length()
        length = distance.toFloat()
        // Shortest rotation taking local +Y to the rising segment.
        val q = Quat(axis.z, 0.0, -axis.x, distance + axis.y).normalized()
        val base = top.vector()
        dot.setPosition(base)
        stem.setPosition(base)
        stem.setRotationQuat(Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()))
        if (!shown) {
            dot.setIsVisible(true)
            stem.setIsVisible(true)
        }
        shown = true
    }

    fun render(elapsed: Long, scale: Float) {
        if (!shown) return
        val radius = scale * (.12f + .88f * reveal(elapsed, 0, 155))
        dot.setScale(Vector3(radius, radius, radius))
        val reach = length * reveal(elapsed, 75, 280)
        stem.setScale(Vector3(scale, maxOf(.0001f, reach), scale))
    }

    fun hide() {
        if (!shown) return
        dot.setIsVisible(false)
        stem.setIsVisible(false)
        shown = false
    }

    override fun close() {
        runCatching { dot.destroy() }
        runCatching { stem.destroy() }
        runCatching { sphere.destroy() }
        runCatching { line.destroy() }
    }
}
