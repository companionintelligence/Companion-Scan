package com.companionintelligence.scan.quest.qr

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What QrView draws: every module where the encoder put it, whole pixels each, inside a white quiet zone of four. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class QrViewTest {
    private val payload = "https://hub.ci.computer/device?user_code=WDJBMJHT"

    private fun drawn(side: Int): Pair<QrView, Bitmap> {
        val view = QrView(RuntimeEnvironment.getApplication()).apply { payload = this@QrViewTest.payload }
        view.measure(View.MeasureSpec.makeMeasureSpec(side, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(side, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, side, side)
        val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        return view to bitmap
    }

    @Test
    fun everyModuleIsWhereTheEncoderPutItInsideAWhiteQuietZone() {
        val (view, bitmap) = drawn(300)
        assertNotNull("the address fits a QR code", view.code)
        val code = view.code!!
        val modules = QrView.modules(code)
        val unit = 300 / modules
        assertTrue("whole pixels a module", unit >= 1)
        val left = (300 - unit * modules) / 2
        fun pixel(mx: Int, my: Int) = bitmap.getPixel(left + mx * unit + unit / 2, left + my * unit + unit / 2)

        for (y in 0 until modules) {
            for (x in 0 until modules) {
                val inSymbol = x >= QrView.QUIET_ZONE && y >= QrView.QUIET_ZONE && x < QrView.QUIET_ZONE + code.size && y < QrView.QUIET_ZONE + code.size
                val dark = inSymbol && code.getModule(x - QrView.QUIET_ZONE, y - QrView.QUIET_ZONE)
                assertEquals("module ($x, $y)", if (dark) Color.BLACK else Color.WHITE, pixel(x, y))
            }
        }
        // Each module is a whole square: a dark module's first and last pixels are dark, its neighbours' light ones light.
        val (fx, fy) = (0 until code.size).flatMap { y -> (0 until code.size).map { x -> x to y } }
            .first { (x, y) -> code.getModule(x, y) && !code.getModule(x + 1, y) && x + 1 < code.size }
        val px = left + (QrView.QUIET_ZONE + fx) * unit
        val py = left + (QrView.QUIET_ZONE + fy) * unit
        assertEquals(Color.BLACK, bitmap.getPixel(px, py))
        assertEquals(Color.BLACK, bitmap.getPixel(px + unit - 1, py + unit - 1))
        assertEquals(Color.WHITE, bitmap.getPixel(px + unit, py))
    }

    @Test
    fun theSymbolIsCentredWithTheRestTransparent() {
        val (view, bitmap) = drawn(301)
        val modules = QrView.modules(view.code!!)
        val unit = 301 / modules
        val left = (301 - unit * modules) / 2
        assertEquals("left of the quiet zone", Color.TRANSPARENT, if (left > 0) bitmap.getPixel(left - 1, 150) else Color.TRANSPARENT)
        assertEquals("the quiet zone's corner", Color.WHITE, bitmap.getPixel(left, left))
        assertEquals("its far corner", Color.WHITE, bitmap.getPixel(left + unit * modules - 1, left + unit * modules - 1))
    }
}
