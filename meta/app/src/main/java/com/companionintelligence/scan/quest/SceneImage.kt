package com.companionintelligence.scan.quest

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.view.MotionEvent
import android.view.View
import com.companionintelligence.scan.quest.ControlPanel.SceneFrame
import com.companionintelligence.scan.quest.ControlPanel.Theme
import kotlin.math.min

/** A single source image, aspect fitted. The numbered list also reaches tiny or fully occluded boxes. */
internal class SceneImage(context: Context, private val pick: (String) -> Unit) : View(context) {
    private val dp = resources.displayMetrics.density
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
        textSize = 15f * dp
    }
    private val bounds = RectF()
    private data class Box(val id: String, val number: String, val rect: RectF)
    private var boxes = emptyList<Box>()
    private var selected: String? = null
    private var frame: SceneFrame? = null
    private var pressedId: String? = null

    init {
        // Equivalent named buttons in the list support focus and readers.
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        isSaveEnabled = false
    }

    fun show(value: SceneFrame?, selection: String?) {
        if (frame == value && selected == selection) return
        frame = value
        selected = selection
        layoutBoxes()
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) = layoutBoxes()

    private fun layoutBoxes() {
        val source = frame
        if (source == null || width == 0 || height == 0) {
            boxes = emptyList()
            bounds.setEmpty()
            pressedId = null
            return
        }
        val aspect = source.aspect.takeIf { it.isFinite() && it > 0f } ?: (4f / 3f)
        val w = min(width.toFloat(), height * aspect)
        val h = min(height.toFloat(), width / aspect)
        bounds.set((width - w) / 2, (height - h) / 2, (width + w) / 2, (height + h) / 2)
        boxes = source.objects.mapIndexedNotNull { index, item ->
            val b = item.bbox ?: return@mapIndexedNotNull null
            if (b.size != 4 || !b.all { it in 0f..1f } || b[0] >= b[2] || b[1] >= b[3]) return@mapIndexedNotNull null
            Box(item.id, (index + 1).toString(), RectF(
                bounds.left + b[0] * w, bounds.top + b[1] * h,
                bounds.left + b[2] * w, bounds.top + b[3] * h,
            ))
        }
    }

    override fun onDraw(canvas: Canvas) {
        if (bounds.isEmpty) return
        canvas.save()
        canvas.clipRect(bounds)
        ink.style = Paint.Style.FILL
        ink.color = Theme.FIELD
        canvas.drawRect(bounds, ink)
        frame?.preview?.takeUnless { it.isRecycled }?.let { canvas.drawBitmap(it, null, bounds, ink) }
        ink.style = Paint.Style.STROKE
        ink.strokeWidth = 2f * dp
        ink.color = Theme.IDLE
        canvas.drawRect(bounds, ink)
        boxes.forEach { if (it.id != selected) drawBox(canvas, it, false) }
        boxes.firstOrNull { it.id == selected }?.let { drawBox(canvas, it, true) }
        canvas.restore()
    }

    private fun drawBox(canvas: Canvas, box: Box, active: Boolean) {
        val color = if (active) Theme.BUSY else Theme.ACCENT
        val rect = box.rect
        ink.style = Paint.Style.FILL
        ink.color = Theme.withAlpha(color, if (active) 0.24f else 0.07f)
        canvas.drawRect(rect, ink)
        ink.style = Paint.Style.STROKE
        ink.strokeWidth = (if (active) 4f else 2f) * dp
        ink.color = color
        canvas.drawRect(rect, ink)
        val radius = 11f * dp
        val x = min(rect.left + radius, bounds.right - radius)
        val y = min(rect.top + radius, bounds.bottom - radius)
        ink.style = Paint.Style.FILL
        canvas.drawCircle(x, y, radius, ink)
        ink.color = Theme.PRIMARY_TEXT
        canvas.drawText(box.number, x, y - (ink.ascent() + ink.descent()) / 2, ink)
    }

    private fun hit(event: MotionEvent) = boxes.filter { it.rect.contains(event.x, event.y) }
        .minByOrNull { it.rect.width() * it.rect.height() }?.id

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pressedId = hit(event)
                return pressedId != null
            }
            MotionEvent.ACTION_CANCEL -> pressedId = null
            MotionEvent.ACTION_UP -> {
                if (pressedId != null && pressedId == hit(event)) performClick()
                pressedId = null
            }
        }
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        val id = pressedId ?: return false
        pick(id)
        return true
    }
}
