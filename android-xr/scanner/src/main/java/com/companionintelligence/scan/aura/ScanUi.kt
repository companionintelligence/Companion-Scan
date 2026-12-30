package com.companionintelligence.scan.aura

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.*
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.*
import android.widget.*

internal val INK = Color.rgb(4, 24, 34)
internal val SEA = Color.rgb(13, 49, 60)
internal val MINT = Color.rgb(101, 229, 202)
internal val MILK = Color.rgb(236, 250, 247)
internal val SOFT = Color.rgb(189, 217, 220)
internal val WARN = Color.rgb(255, 198, 163)

/** Allow the Home Space window to resize without recreating the view or losing the open walk. */
internal object PanelLayout {
    fun split(widthDp: Int, fontScale: Float, minimum: Int): Boolean =
        widthDp >= minimum * fontScale.coerceAtLeast(1f)
    const val SETTINGS_WIDTH = 684
    fun mediaHeight(widthDp: Int, stacked: Boolean): Int =
        if (stacked) (widthDp.coerceIn(240, 530) * 9 / 16) + 184 else 180
}

internal class ScanUi(val c: Context) {
    fun dp(v: Int) = (v * c.resources.displayMetrics.density + .5f).toInt()
    fun shape(color: Int, radius: Int = 18) = GradientDrawable().apply {
        cornerRadius = dp(radius).toFloat()
        setColor(color)
    }

    fun glass() = GradientDrawable(GradientDrawable.Orientation.TL_BR,
        intArrayOf(Color.rgb(20, 64, 73), SEA, Color.rgb(8, 35, 45))).apply {
        cornerRadius = dp(20).toFloat()
        setStroke(dp(1), Color.argb(95, 170, 237, 224))
    }

    fun inset(v: View, horizontal: Int = 24, vertical: Int = 18) {
        val x = dp(horizontal)
        val y = dp(vertical)
        v.setPadding(x, y, x, y)
        v.setOnApplyWindowInsetsListener { view, insets ->
            val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            view.setPadding(x + safe.left, y + safe.top, x + safe.right, y + safe.bottom)
            insets
        }
    }

    fun box(row: Boolean = false) = LinearLayout(c).apply {
        orientation = if (row) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
        gravity = if (row) Gravity.CENTER_VERTICAL else Gravity.CENTER_HORIZONTAL
    }

    /** Same reading order when the two rails need to stack. Both are inside the page scroll. */
    fun columns(first: View, second: View, minimum: Int = 700, gap: Int = 24, weight: Float = 1f): LinearLayout =
        object : LinearLayout(c) {
            private var split: Boolean? = null
            init { addView(first); addView(second) }
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val available = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight
                val width = (available.coerceAtLeast(0) / resources.displayMetrics.density).toInt()
                val wide = PanelLayout.split(width, resources.configuration.fontScale, minimum)
                if (split != wide) {
                    split = wide
                    orientation = if (wide) HORIZONTAL else VERTICAL
                    first.layoutParams = if (wide) LayoutParams(0, -2, weight) else LayoutParams(-1, -2)
                    second.layoutParams = if (wide) LayoutParams(0, -2, 1f).apply { marginStart = dp(gap) }
                        else LayoutParams(-1, -2).apply { topMargin = dp(gap) }
                }
                super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            }
        }

    /** Same Setting / Current / Action columns as the immersive wrist, stacked on narrow windows. */
    fun setting(name: String, current: View, control: View): LinearLayout {
        val title = label(name, 19, MINT, true)
        val fields = columns(title, current, minimum = 420, gap = 16, weight = .67f)
        fields.gravity = Gravity.CENTER_VERTICAL
        return columns(fields, control, minimum = PanelLayout.SETTINGS_WIDTH, gap = 20, weight = 2f).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            background = glass()
        }
    }

    fun LinearLayout.put(v: View, gap: Int = 0, grow: Float = 0f, size: Int = 0) {
        val span = if (grow > 0) 0 else if (size > 0) dp(size) else -2
        val row = orientation == LinearLayout.HORIZONTAL
        val p = LinearLayout.LayoutParams(if (row) span else -1, if (row) -2 else span, grow)
        if (row) p.marginStart = dp(gap) else p.topMargin = dp(gap)
        addView(v,p)
    }

    fun label(value: String, sp: Int = 18, color: Int = MILK, bold: Boolean = false) = TextView(c).apply {
        text = value
        setTextColor(color)
        textSize = sp.coerceAtLeast(18).toFloat()
        typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        setLineSpacing(dp(2).toFloat(), 1.12f)
        includeFontPadding = false
    }

    fun action(value: String, main: Boolean = false, danger: Boolean = false, tap: ()->Unit) = Button(c).apply {
        text = value
        isAllCaps = false
        setSingleLine(false)
        maxLines = Int.MAX_VALUE
        ellipsize = null
        textSize = if (main) 21f else 19f
        letterSpacing = 0f
        setLineSpacing(dp(2).toFloat(), 1.09f)
        minHeight = dp(if (main) 68 else 60)
        minimumWidth = dp(64)
        setPadding(dp(18),dp(14),dp(18),dp(14))
        val ink = if (main) INK else if (danger) WARN else MILK
        setTextColor(ink)
        typeface = Typeface.DEFAULT_BOLD
        isFocusable = true
        fun tint(focus: Boolean) {
            val colors = when {
                main -> intArrayOf(Color.rgb(191, 246, 228), Color.rgb(147, 224, 209))
                danger -> intArrayOf(Color.rgb(62, 44, 48), Color.rgb(44, 33, 39))
                else -> intArrayOf(Color.rgb(24, 66, 76), SEA)
            }
            val bg = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, colors).apply {
                cornerRadius = dp(16).toFloat()
                val edge = if (main) Color.WHITE else if (danger) WARN else MINT
                setStroke(dp(if (focus) 3 else 1), if (focus) edge else Color.argb(84, 178, 241, 222))
            }
            background = RippleDrawable(ColorStateList.valueOf(if (main) 0x3309252b else 0x45000000),bg,null)
        }
        tint(false)
        setOnFocusChangeListener { _, has -> tint(has) }
        setOnClickListener { tap() }
    }

    fun editor(placeholder: String, value: String = "") = EditText(c).apply {
        setSingleLine(true)
        hint = placeholder
        textSize = 19f
        setTextColor(MILK)
        setHintTextColor(SOFT)
        minHeight = dp(62)
        background = shape(SEA,14).apply { setStroke(dp(1), Color.argb(130, 180, 224, 213)) }
        setPadding(dp(16),dp(14),dp(16),dp(14))
        setText(value)
    }

    /** The room cube and four scan corners echo the Quest capture header. */
    fun mark() = object : Drawable() {
        private val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = MINT
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            strokeWidth = 1.7f
            style = Paint.Style.STROKE
        }
        private val cube = Path().apply {
            moveTo(5f, 8f); lineTo(12f, 4f); lineTo(19f, 8f); lineTo(19f, 16f)
            lineTo(12f, 20f); lineTo(5f, 16f); close()
            moveTo(5f, 8f); lineTo(12f, 12f); lineTo(19f, 8f)
            moveTo(12f, 12f); lineTo(12f, 20f)
        }
        init { setBounds(0, 0, dp(30), dp(30)) }
        override fun draw(canvas: Canvas) {
            val save = canvas.save()
            canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
            canvas.scale(bounds.width()/24f, bounds.height()/24f)
            canvas.drawPath(cube, pen)
            repeat(4) {
                canvas.drawLine(1f, 1f, 6f, 1f, pen)
                canvas.drawLine(1f, 1f, 1f, 6f, pen)
                canvas.rotate(90f, 12f, 12f)
            }
            canvas.restoreToCount(save)
        }
        override fun setAlpha(alpha: Int) { pen.alpha = alpha }
        override fun setColorFilter(filter: ColorFilter?) { pen.colorFilter = filter }
        @Suppress("OVERRIDE_DEPRECATION")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }
}
