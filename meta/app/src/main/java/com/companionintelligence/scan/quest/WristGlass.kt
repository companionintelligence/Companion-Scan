package com.companionintelligence.scan.quest

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import kotlin.math.roundToInt

private fun ramp(x: Float, y: Float, colors: IntArray, stops: FloatArray? = null) =
    LinearGradient(0f, 0f, x, y, colors, stops, Shader.TileMode.CLAMP)

/**
 * Draw in panel space. The compositor supplies the view through the lens, including in
 * private rooms where the app has no camera access. No camera copy, blur pass or frame clock.
 */
internal class WristGlass(
    private val dp: Float,
    private val radius: Float,
) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rect = RectF()
    private val mark = IconDrawable(PanelIcon.APP, 0xff99e9de.toInt())
    private var filmAlpha = 255
    var clearBelow: Int? = null
        set(value) {
            if (field != value) {
                field = value
                if (!bounds.isEmpty) updateLens()
                invalidateSelf()
            }
        }
    private val corner = Path()
    private lateinit var lens: Shader
    private lateinit var reflection: Shader
    private lateinit var alloy: Shader
    private lateinit var light: Shader
    private lateinit var etching: Shader

    override fun onBoundsChange(bounds: Rect) {
        if (bounds.isEmpty) return
        val w = bounds.width().toFloat()
        val h = bounds.height().toFloat()
        updateLens()
        val bend = radius - 5.8f * dp
        rect.set(radius - bend, radius - bend, radius + bend, radius + bend)
        corner.rewind()
        corner.moveTo(39 * dp, rect.top)
        corner.arcTo(rect, 270f, -90f)
        corner.lineTo(rect.left, 39 * dp)
        reflection = ramp(w * .91f, h * .39f, intArrayOf(
            0x196cddd4, 0x014dd4ca, 0x0884daea, 0x10dcffff, 0x01b1ede5, 0x0085cdc5,
            0x0d97d6d9, 0x0288cccc, 0x189cfff9,
        ), floatArrayOf(0f, .27f, .51f, .575f, .577f, .68f, .86f, .862f, 1f))
        alloy = ramp(w * .84f, h * .59f, intArrayOf(
            0xff718e95.toInt(), 0xffe2f9f7.toInt(), 0xff59757c.toInt(), 0xff304b56.toInt(),
            0xffa0c4c6.toInt(), 0xff5d818b.toInt(), 0xff233e49.toInt(), 0xff9bb7ba.toInt(),
        ), floatArrayOf(0f, .08f, .25f, .52f, .68f, .715f, .88f, 1f))
        light = ramp(0f, h, intArrayOf(0xb9edfffd.toInt(), 0x234ab6b4, 0x57113444, 0x946fe5d9.toInt()))
        etching = ramp(w, 0f, intArrayOf(0x0072ddd4, 0x0072ddd4, 0x2272ddd4, 0x0072ddd4),
            floatArrayOf(0f, .48f, .88f, 1f))
        val cx = bounds.width() / 2
        val cy = bounds.height() - (12.5f * dp).roundToInt()
        val half = (7f * dp).roundToInt()
        mark.setBounds(cx - half, cy - half, cx + half, cy + half)
    }

    // The space between the instructions and the keys can be much clearer than
    // the type. Never lighten a line of copy, including when a cue wraps or grows.
    private fun updateLens() {
        val height = bounds.height().toFloat()
        val edge = clearBelow ?: bounds.height()
        val start = ((edge + 7 * dp) / height).coerceIn(.30f, .67f)
        lens = if (start < .62f) {
            ramp(0f, height, intArrayOf(
                0xf70e2a35.toInt(), 0xf5031723.toInt(), 0xf5041923.toInt(),
                0xa9073541.toInt(), 0xbe092932.toInt(), 0xee061b25.toInt(), 0xf6041620.toInt(),
            ), floatArrayOf(0f, .12f, start, start + (.67f - start) * .66f, .67f, .75f, 1f))
        } else {
            ramp(0f, height, intArrayOf(0xf70e2a35.toInt(), 0xf5031723.toInt(), 0xf509242e.toInt(), 0xf6041620.toInt()),
                floatArrayOf(0f, .13f, .62f, 1f))
        }
    }

    override fun draw(canvas: Canvas) {
        if (bounds.isEmpty) return
        val w = bounds.width().toFloat()
        val h = bounds.height().toFloat()
        val saved = if (filmAlpha == 255) canvas.save() else canvas.saveLayerAlpha(
            bounds.left.toFloat(), bounds.top.toFloat(), bounds.right.toFloat(), bounds.bottom.toFloat(), filmAlpha,
        )
        canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
        fun pane(inset: Float, width: Float, shader: Shader?, color: Int = -1) {
            val d = inset * dp
            rect.set(d, d, w - d, h - d)
            paint.style = if (width > 0f) Paint.Style.STROKE else Paint.Style.FILL
            paint.strokeWidth = width * dp
            paint.color = color
            paint.shader = shader
            canvas.drawRoundRect(rect, radius - d, radius - d, paint)
        }
        // A bonded edge. Drawing strokes instead of an opaque backing keeps the glass clear.
        pane(4f, 0f, lens)
        pane(5f, 0f, reflection)
        pane(2.55f, 5f, alloy)
        pane(.62f, .86f, light)
        pane(4.6f, 1.85f, null, 0xff04151b.toInt())
        pane(5.8f, .7f, light)
        // The two inlaid mint strips meet the Scan mark on the lower rail.
        paint.style = Paint.Style.FILL
        paint.shader = null
        val y = h - 12.5f * dp
        for (side in 0..1) {
            canvas.save()
            if (side == 1) canvas.scale(-1f, 1f, w / 2f, 0f)
            val end = w / 2f - 13 * dp
            paint.color = 0x2510daca
            canvas.drawRoundRect(end - 50 * dp, y - 2 * dp, end, y + 2 * dp, dp, dp, paint)
            paint.color = 0xff72ddd4.toInt()
            canvas.drawRoundRect(end - 46 * dp, y - .6f * dp, end, y + .6f * dp, dp, dp, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 3.5f * dp
            paint.color = 0x3800a9a7
            canvas.drawPath(corner, paint)
            paint.strokeWidth = 1.15f * dp
            paint.color = 0xff92f4e9.toInt()
            canvas.drawPath(corner, paint)
            canvas.save()
            canvas.scale(1f, -1f, 0f, h / 2f)
            canvas.drawPath(corner, paint)
            canvas.restore()
            paint.style = Paint.Style.FILL
            // Short breaks in the alloy read as joints, away from the touch targets.
            paint.color = 0xff102931.toInt()
            canvas.drawRect(38 * dp, 0f, 40 * dp, 4.3f * dp, paint)
            canvas.drawRect(38 * dp, h - 4.3f * dp, 40 * dp, h, paint)
            canvas.restore()
        }
        mark.draw(canvas)
        paint.shader = etching
        for (row in 0..5) {
            val x = w * .48f + row * 3 * dp
            val line = h * .62f + row * 3 * dp
            canvas.drawRect(x, line, w - 9 * dp, line + .65f * dp, paint)
        }
        canvas.restoreToCount(saved)
    }

    override fun setAlpha(alpha: Int) { filmAlpha = alpha; invalidateSelf() }
    override fun getAlpha() = filmAlpha
    override fun setColorFilter(filter: ColorFilter?) { paint.colorFilter = filter; mark.colorFilter = filter; invalidateSelf() }
    @Deprecated("Android no longer uses drawable opacity")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}

/** Keep the tested, opaque state colour under the label. Only the shoulders catch light. */
internal class GlassKey(private val dp: Float, radius: Float) : GradientDrawable() {
    private val brush = Paint(Paint.ANTI_ALIAS_FLAG)
    private val box = RectF()
    private lateinit var raised: Shader
    private lateinit var sunk: Shader
    private lateinit var lip: Shader
    var down = false
    var darkInk = false
    var lit = false
    var dimmed = false

    init { cornerRadius = radius }

    override fun onBoundsChange(r: Rect) {
        super.onBoundsChange(r)
        if (r.isEmpty) return
        val h = r.height().toFloat()
        raised = ramp(0f, h, intArrayOf(
            0x559bede4, 0x1278ddd6, 0x0078ddd6, 0x00062531, 0x33062531, 0x78041923,
        ), floatArrayOf(0f, .09f, .23f, .79f, .94f, 1f))
        sunk = ramp(0f, h, intArrayOf(0x72021620, 0x00072230, 0x00072230, 0x325ef9de),
            floatArrayOf(0f, .18f, .83f, 1f))
        lip = ramp(0f, h, intArrayOf(0xbdeaffff.toInt(), 0x4b91dedc, 0x2576ccc3, 0x90011018.toInt()))
    }

    override fun draw(canvas: Canvas) {
        if (bounds.isEmpty) return
        super.draw(canvas)
        if (dimmed) return
        val saved = canvas.save()
        canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
        box.set(0f, 0f, bounds.width().toFloat(), bounds.height().toFloat())
        brush.style = Paint.Style.FILL
        brush.shader = if (down) sunk else raised
        canvas.drawRoundRect(box, cornerRadius, cornerRadius, brush)
        val inset = if (lit) 2.65f * dp else .74f * dp
        box.inset(inset, inset)
        brush.style = Paint.Style.STROKE
        brush.strokeWidth = 1.28f * dp
        // The light catches the lower lip of an inset surface.
        if (down) canvas.scale(1f, -1f, 0f, box.centerY())
        brush.shader = if (lit) null else lip
        brush.color = if (!lit) -1 else if (darkInk) 0xff066c80.toInt() else 0xffcafbf1.toInt()
        canvas.drawRoundRect(box, cornerRadius - inset, cornerRadius - inset, brush)
        canvas.restoreToCount(saved)
    }

    // The square start/stop key has a recessed circular actuator, lit around
    // its outer rim when targeted. It stays inside the existing touch target.
    fun drawSocket(canvas: Canvas, cx: Float, cy: Float, icon: Float) {
        if (dimmed) return
        val r = icon * .63f
        brush.shader = null
        brush.style = Paint.Style.STROKE
        brush.strokeWidth = 2.2f * dp
        brush.color = if (lit) 0xe8e8fffc.toInt() else 0x33081821
        canvas.drawCircle(cx, cy, r, brush)
        brush.strokeWidth = 1.4f * dp
        brush.color = 0x94e8fff8.toInt()
        canvas.drawArc(cx - r, cy - r, cx + r, cy + r, if (down) 205f else 25f, 130f, false, brush)
        brush.style = Paint.Style.FILL
        brush.color = if (down) 0x1d041820 else 0x26edfffa
        canvas.drawCircle(cx, cy, r - dp, brush)
    }
}
