package com.companionintelligence.scan.quest.qr

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import kotlin.math.max
import kotlin.math.min

/**
 * A QR code of [payload], drawn as companion-unity's QrTexture draws one (core Runtime/UI/QrTexture.cs): dark modules
 * black on white, with the light quiet zone of [QUIET_ZONE] modules scanners need around the symbol, at error correction
 * level M as its AccountPage encodes the sign-in address. Each module is a whole number of pixels when the view has at
 * least one a module, so the modules are sharp squares of one size, and the symbol is centred in what is left. Nothing
 * is drawn without a payload, or for one too long for a QR code.
 */
class QrView(context: Context) : View(context) {
    private val paint = Paint().apply {
        isAntiAlias = false
        style = Paint.Style.FILL
    }

    /** The symbol drawn now, or null. */
    var code: QrCode? = null
        private set

    var payload: String? = null
        set(value) {
            if (field == value) return
            field = value
            code = value?.let {
                try {
                    QrCode.encodeText(it, QrEcc.MEDIUM)
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
            invalidate()
        }

    override fun onDraw(canvas: Canvas) {
        val qr = code ?: return
        val modules = qr.size + 2 * QUIET_ZONE
        val side = min(width, height)
        if (side <= 0) return
        // Whole pixels a module where they fit; otherwise the symbol is drawn at the size there is, as fractions.
        val unit = if (side >= modules) (side / modules).toFloat() else side.toFloat() / modules
        val drawn = unit * modules
        val left = ((width - drawn) / 2).let { if (side >= modules) it.toInt().toFloat() else it }
        val top = ((height - drawn) / 2).let { if (side >= modules) it.toInt().toFloat() else it }
        paint.color = Color.WHITE
        canvas.drawRect(left, top, left + drawn, top + drawn, paint)
        paint.color = Color.BLACK
        val origin = QUIET_ZONE * unit
        for (y in 0 until qr.size) {
            var x = 0
            while (x < qr.size) {
                if (!qr.getModule(x, y)) {
                    x++
                    continue
                }
                // A run of dark modules along the row as one rectangle: no seams between them.
                val start = x
                while (x < qr.size && qr.getModule(x, y)) x++
                canvas.drawRect(
                    left + origin + start * unit,
                    top + origin + y * unit,
                    left + origin + x * unit,
                    top + origin + (y + 1) * unit,
                    paint,
                )
            }
        }
    }

    companion object {
        /** Light modules around the symbol on each side (ISO/IEC 18004's quiet zone), as Unity's QrTexture.QuietZone. */
        const val QUIET_ZONE = 4

        /** The least side, in modules, a symbol of [code] needs with its quiet zone. */
        fun modules(code: QrCode) = max(1, code.size + 2 * QUIET_ZONE)
    }
}
