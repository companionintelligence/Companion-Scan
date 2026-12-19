package com.companionintelligence.scan.quest

import android.content.Context
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import com.companionintelligence.scan.quest.ControlPanel.Theme
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.SyncMarks
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.min

/**
 * Local Quest stage, drawn from above. Native +Z projects up. The room arrow turns independently
 * of the view. Draw measured outlines only. Selection follows the plane list.
 */
internal class RoomMapView(context: Context) : View(context) {
    private val dp = resources.displayMetrics.density
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeJoin = Paint.Join.ROUND }
    private val dashed = DashPathEffect(floatArrayOf(5f * dp, 4f * dp), 0f)
    private val path = Path()
    init {
        background = GlassKey(dp, 11f * dp).apply {
            setColor(Theme.FIELD)
            down = true
        }
    }

    private var surfaces = emptyList<RoomPlane>()
    private var head: RigidPose? = null
    private var selection: String? = null
    private var marks: SyncMarks? = null
    private val numberOffsets = listOf(
        0 to 0, 0 to -1, 0 to 1, -1 to 0, 1 to 0, -1 to -1, -1 to 1, 1 to -1, 1 to 1,
    )
    var northDegrees: Float? = null
        private set

    fun show(
        planes: List<RoomPlane>, viewer: RigidPose?, selected: String?,
        roomNorth: Vec3? = null, syncMarks: SyncMarks? = null,
    ) {
        val angle = roomNorth?.takeIf { it.isFinite() && hypot(it.x, it.z) in 1e-6..Double.MAX_VALUE }
            ?.let { Math.toDegrees(atan2(it.x, it.z)).toFloat() }
        if (surfaces == planes && head == viewer && selection == selected && northDegrees == angle && marks == syncMarks) return
        if (marks != syncMarks) {
            marks = syncMarks
            contentDescription = when {
                marks == null -> null
                marks?.second == null -> "Room map with sync mark 1"
                else -> "Room map with sync marks 1 and 2"
            }
        }
        surfaces = planes
        head = viewer
        selection = selected
        northDegrees = angle
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val points = surfaces.flatMap { it.corners }
        if (points.isEmpty() || points.any { !it.isFinite() }) return
        val minX = points.minOf { it.x }
        val maxX = points.maxOf { it.x }
        val minZ = points.minOf { it.z }
        val maxZ = points.maxOf { it.z }
        val pad = 28f * dp
        // Give the arrow its own strip so it never covers a measured corner.
        val arrow = northDegrees?.takeIf { width >= 180 * dp && height >= 96 * dp }
        val mapWidth = if (arrow == null) width.toFloat() else width - 40f * dp
        val scale = min((mapWidth - pad) / (maxX - minX).coerceAtLeast(.1),
            (height - pad) / (maxZ - minZ).coerceAtLeast(.1))
        if (!scale.isFinite() || scale <= 0) return
        fun x(p: Vec3) = (mapWidth * .5 + (p.x - (minX + maxX) * .5) * scale).toFloat()
        fun y(p: Vec3) = (height * .5 - (p.z - (minZ + maxZ) * .5) * scale).toFloat()

        // Half-metre intersections referenced to the measured bounds. Omit
        // them when the map is too dense to separate dots from real marks.
        val step = scale.toFloat() * .5f
        if (step.isFinite() && step >= 10f * dp) {
            ink.style = Paint.Style.FILL
            ink.color = Theme.withAlpha(Theme.ACCENT, .30f)
            val left = (mapWidth - (maxX - minX) * scale).toFloat() * .5f
            val top = (height - (maxZ - minZ) * scale).toFloat() * .5f
            var col = left + step
            while (col < mapWidth - left) {
                var row = top + step
                while (row < height - top) {
                    canvas.drawCircle(col, row, .85f * dp, ink)
                    row += step
                }
                col += step
            }
        }

        fun outline(plane: RoomPlane, color: Int, weight: Float, fill: Boolean = false) {
            path.rewind()
            plane.corners.forEachIndexed { i, p ->
                if (i == 0) path.moveTo(x(p), y(p)) else path.lineTo(x(p), y(p))
            }
            path.close()
            if (fill) {
                ink.color = Theme.withAlpha(color, .2f)
                ink.style = Paint.Style.FILL
                canvas.drawPath(path, ink)
            }
            ink.color = color
            ink.style = Paint.Style.STROKE
            ink.strokeWidth = weight * dp
            if (plane.extentOnly && plane.label == "Floor") ink.pathEffect = dashed
            canvas.drawPath(path, ink)
            ink.pathEffect = null
        }

        for (plane in surfaces) if (plane.label == "Floor") outline(plane, Theme.ACCENT, 2f, !plane.extentOnly)
        for (plane in surfaces) if (plane.label == "Wall") outline(plane, Theme.TITLE, 3f)
        for (plane in surfaces) when (plane.label) {
            "Door", "Door frame" -> outline(plane, Theme.ACCENT, 6f)
            "Window", "Window frame" -> outline(plane, Theme.CAUTION_TEXT, 6f)
        }
        surfaces.firstOrNull { it.id.toString() == selection }?.let {
            outline(it, Theme.BUSY, 5f, it.label == "Ceiling" || (it.label == "Floor" && !it.extentOnly))
        }

        if (arrow != null) {
            canvas.save()
            canvas.translate(width - 20f * dp, 42f * dp)
            ink.style = Paint.Style.FILL
            ink.color = Theme.TITLE
            ink.textSize = 16f * dp
            ink.textAlign = Paint.Align.CENTER
            canvas.drawText("N", 0f, -20f * dp, ink)
            canvas.rotate(arrow)
            path.rewind()
            path.moveTo(0f, -13f * dp)
            path.lineTo(8f * dp, 10f * dp)
            path.lineTo(0f, 6f * dp)
            path.lineTo(-8f * dp, 10f * dp)
            path.close()
            canvas.drawPath(path, ink)
            canvas.restore()
        }
        val eye = head?.takeIf { it.isFinite() }
        marks?.let { pair ->
            val a = pair.first
            val b = pair.second
            // Never move a measured point. Offset just its numeral where it
            // would otherwise hide the viewer or the other end of a short pair.
            var lastX = Float.NEGATIVE_INFINITY
            var lastY = Float.NEGATIVE_INFINITY
            fun number(p: Vec3, name: String, colour: Int) {
                val px = x(p)
                val py = y(p)
                val gap = 20f * dp
                val radius = 9f * dp
                // Try the measured position first, then a nearby callout.
                for ((dx, dy) in numberOffsets) {
                    val tx = px + dx * gap
                    val ty = py + dy * gap
                    if (tx !in radius..(mapWidth - radius) || ty !in radius..(height - radius)) continue
                    if (hypot(tx - lastX, ty - lastY) < gap ||
                        (eye != null && hypot(tx - x(eye.position), ty - y(eye.position)) < gap)) continue
                    lastX = tx
                    lastY = ty
                    ink.style = Paint.Style.FILL
                    ink.strokeWidth = 1.5f * dp
                    ink.color = colour
                    if (dx != 0 || dy != 0) {
                        canvas.drawLine(px, py, tx, ty, ink)
                        canvas.drawCircle(px, py, 3f * dp, ink)
                    }
                    canvas.drawCircle(tx, ty, radius, ink)
                    ink.color = Theme.FIELD
                    ink.textSize = 13f * dp
                    ink.textAlign = Paint.Align.CENTER
                    canvas.drawText(name, tx, ty - (ink.descent() + ink.ascent()) / 2, ink)
                    return
                }
            }
            if (b != null) {
                ink.color = Theme.TITLE
                ink.strokeWidth = 2f * dp
                canvas.drawLine(x(a), y(a), x(b), y(b), ink)
            }
            number(a, "1", Theme.ACCENT)
            if (b != null) number(b, "2", Theme.TITLE)
        }
        if (eye == null) return
        val forward = eye.rotation.rotate(Vec3.Z)
        canvas.save()
        canvas.translate(x(eye.position), y(eye.position))
        ink.style = Paint.Style.FILL
        ink.color = Theme.FIELD
        canvas.drawCircle(0f, 0f, 7f * dp, ink)
        ink.color = Theme.ACCENT
        canvas.drawCircle(0f, 0f, 5f * dp, ink)
        if (hypot(forward.x, forward.z) > .15) {
            canvas.rotate(Math.toDegrees(atan2(forward.x, forward.z)).toFloat())
            path.rewind()
            path.moveTo(0f, -13f * dp)
            path.lineTo(-4f * dp, -6f * dp)
            path.lineTo(4f * dp, -6f * dp)
            path.close()
            canvas.drawPath(path, ink)
        }
        canvas.restore()
    }
}
