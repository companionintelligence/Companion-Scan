package com.companionintelligence.scan.quest.scene

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import com.companionintelligence.scan.quest.identify.ObjectCard

/** The card's size in the room, at the caption's scale, and its texture. */
internal const val CARD_WIDTH = .30f
internal const val CARD_HEIGHT = .1406f
internal const val CARD_PIXELS_WIDE = 384
internal const val CARD_PIXELS_HIGH = 180
private const val CARD_PAD = 16

/** The footer's text sizes, largest first. */
private val FOOT_SIZES = floatArrayOf(16f, 14f, 12f)

/**
 * A pinched object's card: the title, up to three lines under it (four with nothing at the foot), and at the foot where
 * the words come from or the picture goes, on two lines. The foot names a server, so it may break after a dot and takes
 * smaller text until the whole name shows. True when the words under the title were cut short.
 */
internal fun drawCard(canvas: Canvas, paint: TextPaint, card: ObjectCard): Boolean {
    val width = canvas.width.toFloat()
    val height = canvas.height.toFloat()
    canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
    paint.style = Paint.Style.FILL
    paint.color = Color.argb(236, 4, 22, 29)
    canvas.drawRoundRect(2f, 2f, width - 2f, height - 2f, 14f, 14f, paint)
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 2.5f
    paint.color = Color.BLACK or GOLD
    canvas.drawRoundRect(2f, 2f, width - 2f, height - 2f, 14f, 14f, paint)
    paint.style = Paint.Style.FILL
    paint.textAlign = Paint.Align.LEFT

    fun layout(text: String, size: Float, face: Typeface, color: Int, lines: Int): StaticLayout {
        paint.textSize = size
        paint.typeface = face
        paint.color = color
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, canvas.width - 2 * CARD_PAD)
            .setAlignment(Layout.Alignment.ALIGN_CENTER)
            .setEllipsize(TextUtils.TruncateAt.END)
            .setMaxLines(lines)
            .build()
    }

    // Each layout draws with the paint as it was set for it, so draw it before the next is measured.
    fun draw(block: StaticLayout, top: Float): Float {
        canvas.save()
        canvas.translate(CARD_PAD.toFloat(), top)
        block.draw(canvas)
        canvas.restore()
        return top + block.height
    }

    var y = draw(layout(card.title, 28f, Typeface.DEFAULT_BOLD, Color.WHITE, 1), 10f)
    var cut = false
    card.body?.let {
        val body = layout(it, 21f, Typeface.DEFAULT, Color.rgb(222, 240, 236), if (card.footer == null) 4 else 3)
        cut = body.getEllipsisCount(body.lineCount - 1) > 0
        y = draw(body, y + 4f)
    }
    card.footer?.let { footer ->
        // A zero-width space after each dot lets a long host name wrap there.
        val text = footer.replace(".", ".\u200B")
        var size = 0
        var foot = layout(text, FOOT_SIZES[size], Typeface.DEFAULT, Color.rgb(150, 190, 186), 2)
        while (size + 1 < FOOT_SIZES.size && foot.getEllipsisCount(foot.lineCount - 1) > 0) {
            foot = layout(text, FOOT_SIZES[++size], Typeface.DEFAULT, Color.rgb(150, 190, 186), 2)
        }
        draw(foot, maxOf(y + 2f, height - 8f - foot.height))
    }
    return cut
}
