package com.companionintelligence.scan.aura

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import kotlin.math.min
import kotlin.math.roundToInt

private fun View.dp(n: Int) = (resources.displayMetrics.density * n).roundToInt()

/** Native Home Space capture. The still and path are observations, never simulated coverage. */
class WalkPanel(context: Context, onFinish: () -> Unit) : LinearLayout(context) {
    private val ui = ScanUi(context)
    private val state = ui.label("Starting camera…", 20, SOFT, true).apply {
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val count = ui.label("0 photos", 20, MILK, true).apply {
        fontFeatureSettings = "tnum"
    }
    private val transfer = ui.label("", 18, MINT).apply {
        visibility = GONE
        fontFeatureSettings = "tnum"
    }
    private val hint = ui.label("Hold still for the first photo.", 22, MILK, true).apply {
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val photo = ImageView(context).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = "Latest captured photo"
    }
    private val waiting = ui.label("Waiting for a photo", 18, SOFT).apply { gravity = Gravity.CENTER }
    private val canvasRow = LinearLayout(context)
    private val trail = WalkTrail(context).apply {
        background = ui.glass()
        contentDescription = "Path from tracked camera positions"
    }
    private val still = FrameLayout(context).apply {
        background = ui.glass()
        clipToOutline = true
        addView(photo, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(waiting, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(ui.label("Last photo", 18, MILK).apply {
            setPadding(dp(10), dp(5), dp(10), dp(5))
            background = GradientDrawable().apply {
                setColor(Color.argb(202, 6, 28, 36))
                cornerRadius = dp(9).toFloat()
            }
        }, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
            setMargins(dp(12), dp(12), dp(12), 0)
        })
    }

    private var ending = false
    private var hasTracked = false
    private val finish = ui.action("Finish and save", main = true) {
        if (!ending) {
            finishing()
            onFinish()
        }
    }.apply {
        setCompoundDrawablesRelative(GradientDrawable().apply {
            setBounds(0, 0, dp(17), dp(17))
            cornerRadius = dp(4).toFloat()
            setColor(Color.TRANSPARENT)
            setStroke(dp(3), INK)
        }, null, null, null)
        compoundDrawablePadding = dp(8)
    }

    init {
        orientation = VERTICAL
        setBackgroundColor(INK)
        ui.inset(this)
        val body = ui.box()
        body.addView(ui.columns(state, count, minimum = 366, gap = 12, weight = 1.75f),
            LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        body.addView(transfer, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(10) })
        body.addView(hint, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(14) })
        canvasRow.addView(still)
        canvasRow.addView(trail)
        body.addView(canvasRow, LayoutParams(MATCH_PARENT, dp(180), 1f).apply { topMargin = dp(18) })
        addView(ScrollView(context).apply {
            isFillViewport = true
            addView(body)
        }, LayoutParams(MATCH_PARENT, 0, 1f))
        // Save is always reachable, including when the Home Space panel is unusually short.
        addView(finish, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(16) })
    }

    private var lastWidth = -1
    private var lastFontScale = 0f

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val available = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight
        val width = (available / resources.displayMetrics.density).roundToInt()
        val fontScale = resources.configuration.fontScale
        if (lastWidth != width || lastFontScale != fontScale) {
            lastWidth = width
            lastFontScale = fontScale
            val stacked = !PanelLayout.split(width, fontScale, 560)
            canvasRow.orientation = if (stacked) VERTICAL else HORIZONTAL
            canvasRow.layoutParams.height = dp(PanelLayout.mediaHeight(width, stacked))
            still.layoutParams = if (stacked) LayoutParams(MATCH_PARENT, 0, 1f)
                else LayoutParams(0, MATCH_PARENT, 1.65f)
            trail.layoutParams = if (stacked) LayoutParams(MATCH_PARENT, dp(168)).apply { topMargin = dp(16) }
                else LayoutParams(0, MATCH_PARENT, 1f).apply { marginStart = dp(16) }
        }
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    fun preview(image: Bitmap) {
        if (ending) return
        waiting.visibility = GONE
        photo.setImageBitmap(image)
    }

    fun update(frames: Int, tracked: Boolean, epoch: Int, guidance: String, x: Float, z: Float) {
        if (ending) return
        hasTracked = hasTracked || tracked || frames > 0
        val status = when {
            tracked -> "Tracking"
            hasTracked -> "Tracking lost"
            else -> "Finding tracking…"
        }
        val color = if (tracked) MINT else if (hasTracked) WARN else SOFT
        if (state.text != status) {
            state.text = status
            state.setTextColor(color)
            state.setCompoundDrawablesRelative(GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(color)
                setBounds(0, 0, dp(10), dp(10))
            }, null, null, null)
            state.compoundDrawablePadding = dp(8)
        }
        val tally = if (frames == 1) "1 photo" else "$frames photos"
        if (count.text != tally) count.text = tally
        val advice = when {
            !tracked && hasTracked -> "Pause. Look back at the last area you scanned."
            !tracked -> "Hold still and look at a well-lit surface."
            else -> guidance.ifBlank { "Move slowly. Keep the last view in sight." }
        }
        if (hint.text != advice) hint.text = advice
        trail.observe(epoch, tracked, x, z, frames)
    }

    fun upload(confirmed: Int, paused: Boolean) {
        transfer.visibility = VISIBLE
        transfer.setTextColor(if (paused) WARN else MINT)
        transfer.text = when {
            paused -> "Upload paused · $confirmed sent · Saving on XREAL"
            confirmed == 0 -> "Live upload · Awaiting first photo receipt"
            else -> "Live upload · $confirmed received"
        }
    }

    fun finishing() {
        ending = true
        finish.isEnabled = false
        finish.text = "Saving…"
        finish.setCompoundDrawablesRelative(null, null, null, null)
        finish.alpha = 0.74f
        state.text = "Finishing"
        state.setTextColor(SOFT)
        state.setCompoundDrawables(null, null, null, null)
        hint.text = "Saving this walk on your glasses."
    }
}

/** Top-down view. Positive Z points down, like the displayed OpenGL camera path. */
private class WalkTrail(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val samples = ArrayDeque<PointF>()
    private val path = Path()
    private var segment = -1
    private var tracking = false
    private var lastCount = 0
    private var span = 2f

    fun observe(epoch: Int, tracked: Boolean, x: Float, z: Float, frames: Int) {
        if (epoch != segment) {
            segment = epoch
            samples.clear()
            span = 2f
        }
        tracking = tracked
        if (tracked && frames > lastCount && x.isFinite() && z.isFinite()) {
            if (samples.size >= 1024) samples.removeFirst()
            samples.addLast(PointF(x, z))
        }
        lastCount = frames
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        val pad = dp(14).toFloat()
        val top = dp(39).toFloat()
        val bottom = h - dp(34)
        paint.textSize = dp(18).toFloat()
        paint.typeface = Typeface.DEFAULT_BOLD
        paint.style = Paint.Style.FILL
        paint.color = Color.WHITE
        canvas.drawText("Path", pad, dp(25).toFloat(), paint)
        if (w < 3 * pad || bottom <= top + pad) return
        if (samples.isEmpty()) {
            paint.color = SOFT
            paint.typeface = Typeface.DEFAULT
            canvas.drawText("Waiting…", pad, h / 2 + dp(6), paint)
            return
        }
        var left = samples.first().x
        var right = left
        var near = samples.first().y
        var far = near
        for (p in samples) {
            left = minOf(left, p.x)
            right = maxOf(right, p.x)
            near = minOf(near, p.y)
            far = maxOf(far, p.y)
        }
        val cx = (left + right) / 2
        val cz = (near + far) / 2
        span = maxOf(span, (right - left) * 1.1f, (far - near) * 1.1f)
        val scale = min(w - pad * 2, bottom - top) / span
        fun sx(x: Float) = w / 2 + (x - cx) * scale
        fun sy(z: Float) = (top + bottom) / 2 + (z - cz) * scale

        // A single metric scale drives both axes and the ruler.
        val maxRuler = min(w * .4f, dp(90).toFloat())
        var metres = .5f
        while (metres * scale < maxRuler * .5f && metres < 1024) metres *= 2
        val spacing = metres * scale
        if (spacing < 1f) return
        paint.strokeWidth = dp(1).toFloat()
        paint.color = Color.argb(33, 155, 241, 214)
        var column = w / 2 % spacing
        while (column < w - pad) {
            if (column > pad) canvas.drawLine(column, top, column, bottom, paint)
            column += spacing
        }
        var row = (top + bottom) / 2 % spacing
        while (row < bottom) {
            if (row > top) canvas.drawLine(pad, row, w - pad, row, paint)
            row += spacing
        }
        paint.color = SOFT
        val rulerY = h - dp(16)
        val tick = dp(3).toFloat()
        canvas.drawLine(pad, rulerY, pad + spacing, rulerY, paint)
        canvas.drawLine(pad, rulerY - tick, pad, rulerY + tick, paint)
        canvas.drawLine(pad + spacing, rulerY - tick, pad + spacing, rulerY + tick, paint)
        paint.typeface = Typeface.DEFAULT
        paint.textSize = dp(16).toFloat()
        val legend = if (metres < 1f) "0.5 m" else "${metres.toInt()} m"
        canvas.drawText(legend, pad + spacing + dp(7), rulerY + dp(4), paint)

        path.rewind()
        samples.forEachIndexed { i, p ->
            if (i == 0) path.moveTo(sx(p.x), sy(p.y)) else path.lineTo(sx(p.x), sy(p.y))
        }
        paint.color = MINT
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = dp(3).toFloat()
        canvas.drawPath(path, paint)
        canvas.drawCircle(sx(samples.first().x), sy(samples.first().y), dp(5).toFloat(), paint)
        val last = samples.last()
        paint.style = Paint.Style.FILL
        paint.color = if (tracking) MINT else WARN
        paint.alpha = 62
        canvas.drawCircle(sx(last.x), sy(last.y), dp(12).toFloat(), paint)
        paint.alpha = 255
        canvas.drawCircle(sx(last.x), sy(last.y), dp(6).toFloat(), paint)
    }
}
