package com.companionintelligence.scan.quest.scene

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils

// Full texture dimensions. Most labels occupy only the middle of this transparent quad.
// Picking keeps a larger, steady target even while the text is appearing.
internal const val TAG_WIDTH = .26f
internal const val TAG_HEIGHT = .052f
internal const val TAG_HIT_WIDTH = .36
internal const val TAG_HIT_HEIGHT = .072
internal const val GOLD = 0xFFCC4B

internal data class TagStyle(
    val label: String, val accent: Int, val compact: Boolean, val selected: Boolean,
    val category: TagCategory? = null,
) {
    /** Distance in metres from the label centre to the start of the underline at unit scale. */
    fun draw(canvas: Canvas, paint: TextPaint): Float {
        val x = canvas.width * .5f
        val y = canvas.height * .5f
        val radius = y - 3f
        paint.typeface = Typeface.DEFAULT_BOLD
        paint.textAlign = Paint.Align.CENTER
        val gutter = if (category == null) 0f else 43f
        val available = canvas.width - 42f - gutter
        paint.textSize = if (compact) 40f else 36f
        // Keep the object name legible even with the provisional placement prefix.
        if (category != null && paint.measureText(label) > available) {
            paint.textSize = maxOf(30f, paint.textSize * available / paint.measureText(label))
        }
        val line = TextUtils.ellipsize(label, paint, available, TextUtils.TruncateAt.END).toString()
        val width = if (compact && line.length == 1) radius else maxOf(radius, (paint.measureText(line) + gutter) / 2f + 18f)
        val baseline = y - (paint.ascent() + paint.descent()) * .5f
        if (category != null) {
            val r = 13f
            paint.style = Paint.Style.FILL
            paint.color = Color.argb(236, 4, 22, 29)
            canvas.drawRoundRect(x - width, 3f, x + width, y * 1.82f, r, r, paint)
            paint.color = Color.BLACK or category.rgb
            category.drawIcon(canvas, paint, x - width + 32f, y - 2f, 34f)
            paint.color = if (selected) Color.BLACK or GOLD else Color.WHITE
            canvas.drawText(line, x + gutter / 2f, baseline - 2f, paint)
            paint.color = Color.BLACK or accent
            paint.strokeWidth = if (selected) 4f else 2.5f
            val half = width - r
            canvas.drawLine(x - half, y * 1.8f, x + half, y * 1.8f, paint)
            return half * TAG_WIDTH / canvas.width
        }
        paint.style = Paint.Style.FILL
        paint.color = Color.argb(224, 5, 29, 34)
        canvas.drawRoundRect(x - width, y - radius, x + width, y + radius, radius, radius, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = if (selected) 4f else 2.5f
        paint.color = Color.BLACK or accent
        canvas.drawRoundRect(x - width, y - radius, x + width, y + radius, radius, radius, paint)
        paint.style = Paint.Style.FILL
        if (!compact && !selected) paint.color = Color.rgb(239, 255, 250)
        canvas.drawText(line, x, baseline, paint)
        return 0f
    }
}

internal const val REVEAL_MS = 440L

/** Grow the pin, extend its leader, then bring up the caption. No looping movement. */
internal fun reveal(elapsed: Long, start: Long, end: Long): Float {
    val t = ((elapsed - start).toFloat() / (end - start)).coerceIn(0f, 1f)
    return t * t * (3f - 2f * t)
}

/** A ray selection changes render slots. Animate a new track once, never the slot it moved into. */
internal class TagArrivals {
    private class Entry(var born: Long, var seen: Long)
    private val entries = mutableMapOf<Long, Entry>()

    fun update(now: Long, marks: List<OverlayMark>) {
        entries.values.removeAll { now - it.seen > 650L }
        for (mark in marks) {
            if (mark.pin == null) continue
            val item = entries.getOrPut(mark.id) { Entry(now, now) }
            item.seen = now
            // A selected object shows immediately and must not fade back out when deselected.
            if (mark.selected) item.born = now - REVEAL_MS
        }
    }

    fun since(mark: OverlayMark): Long? =
        if (mark.selected || mark.pin == null) null else entries[mark.id]?.born
}
