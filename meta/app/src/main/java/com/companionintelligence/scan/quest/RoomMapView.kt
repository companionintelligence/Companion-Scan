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
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.min

/**
 * Local Quest stage, drawn from above. Native +Z projects up. No connecting gaps, extrapolating
 * furniture depth, or computing floor area from a rectangular bound. Selection follows the plane list.
 */
internal class RoomMapView(context: Context) : View(context) {
    private val dp = resources.displayMetrics.density
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeJoin = Paint.Join.ROUND }
    private val dashed = DashPathEffect(floatArrayOf(5f * dp, 4f * dp), 0f)
    private val path = Path()
    private var surfaces = emptyList<RoomPlane>()
    private var head: RigidPose? = null
    private var selection: String? = null

    fun show(planes: List<RoomPlane>, viewer: RigidPose?, selected: String?) {
        if (surfaces == planes && head == viewer && selection == selected) return
        surfaces = planes
        head = viewer
        selection = selected
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawColor(Theme.FIELD)
        val points = surfaces.flatMap { it.corners }
        if (points.isEmpty() || points.any { !it.isFinite() }) return
        val minX = points.minOf { it.x }
        val maxX = points.maxOf { it.x }
        val minZ = points.minOf { it.z }
        val maxZ = points.maxOf { it.z }
        val pad = 28f * dp
        val scale = min((width - pad) / (maxX - minX).coerceAtLeast(.1),
            (height - pad) / (maxZ - minZ).coerceAtLeast(.1))
        if (!scale.isFinite() || scale <= 0) return
        fun x(p: Vec3) = (width * .5 + (p.x - (minX + maxX) * .5) * scale).toFloat()
        fun y(p: Vec3) = (height * .5 - (p.z - (minZ + maxZ) * .5) * scale).toFloat()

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

        val eye = head?.takeIf { it.isFinite() } ?: return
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
