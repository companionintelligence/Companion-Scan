package com.companionintelligence.scan.quest.capture

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.companionintelligence.scan.quest.picture
import com.companionintelligence.scan.quest.report
import com.companionintelligence.scan.quest.vision.PixelRegion
import com.companionintelligence.scan.quest.yuvFrame
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/** The picture a pinch asks for, cut and compressed by this device's own YuvImage from a camera's plane layouts. */
@RunWith(AndroidJUnit4::class)
class ObjectCropDeviceTest {
    private class Layout(val chromaPixelStride: Int, val vFirst: Boolean, val padding: Int) {
        override fun toString() =
            "chroma pixel stride $chromaPixelStride${if (vFirst) ", V first" else ""}, $padding spare bytes a row"
    }

    private val layouts = listOf(
        Layout(1, false, 0), Layout(1, false, 32), Layout(2, false, 0), Layout(2, false, 64), Layout(2, true, 48),
    )

    /** Neither side is a whole number of the JPEG's 16×16 blocks, as most cuts are not. */
    private val region = PixelRegion(left = 100, top = 60, width = 100, height = 84)

    private val red = Color.rgb(220, 30, 30)
    private val blue = Color.rgb(30, 30, 220)

    /** Red beside blue in [region], which a swap of U and V would trade, and bright yellow everywhere else. */
    private val scene = picture(320, 240) {
        drawColor(Color.rgb(255, 240, 0))
        val middle = region.left + region.width / 2f
        val right = (region.left + region.width).toFloat()
        val bottom = (region.top + region.height).toFloat()
        drawRect(region.left.toFloat(), region.top.toFloat(), middle, bottom, Paint().apply { color = red })
        drawRect(middle, region.top.toFloat(), right, bottom, Paint().apply { color = blue })
    }

    @Test
    fun theCutIsExactlyTheRegionInItsOwnColoursFromEveryPlaneLayout() {
        for (layout in layouts) {
            val frame = yuvFrame(scene, layout.chromaPixelStride, layout.vFirst, layout.padding)
            val jpeg = requireNotNull(ObjectCrop.encode(frame, region)) { "no JPEG from $layout" }
            val cut = requireNotNull(BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)) { "unreadable from $layout" }
            assertEquals("$layout", region.width to region.height, cut.width to cut.height)
            assertColour("$layout, left half", red, cut.getPixel(cut.width / 4, cut.height / 2))
            assertColour("$layout, right half", blue, cut.getPixel(cut.width * 3 / 4, cut.height / 2))
            assertEquals("$layout: nothing of the surroundings shows", 0, brightPixels(cut) { _, _ -> true })
            report("$layout: ${cut.width}×${cut.height}, ${jpeg.size} bytes")
        }
    }

    /**
     * A look, with no assertion: whether the file holds pixels from around the cut beyond its stated size. JPEG stores
     * whole 16×16 blocks, and a decoder draws all of them once the header's size is raised to the next whole block.
     */
    @Test
    fun whatTheFileHoldsBeyondTheCut() {
        val jpeg = requireNotNull(ObjectCrop.encode(yuvFrame(scene), region))
        val wider = withWholeBlocks(jpeg)
        val decoded = requireNotNull(BitmapFactory.decodeByteArray(wider, 0, wider.size))
        val found = brightPixels(decoded) { x, y -> x >= region.width || y >= region.height }
        report(
            "the ${region.width}×${region.height} cut's file also decodes at ${decoded.width}×${decoded.height}, " +
                "with $found pixels of its surroundings beyond the cut",
        )
    }

    /** How many pixels of [picture] where [counted] holds are as bright as the yellow around [region]. */
    private fun brightPixels(picture: Bitmap, counted: (Int, Int) -> Boolean): Int {
        var found = 0
        for (y in 0 until picture.height) for (x in 0 until picture.width) {
            if (!counted(x, y)) continue
            val p = picture.getPixel(x, y)
            // Luma over 150: the yellow's is 217, the red's 87 and the blue's 52.
            if (299 * Color.red(p) + 587 * Color.green(p) + 114 * Color.blue(p) > 150_000) found++
        }
        return found
    }

    private fun assertColour(what: String, expected: Int, found: Int) {
        val off = maxOf(
            abs(Color.red(expected) - Color.red(found)),
            abs(Color.green(expected) - Color.green(found)),
            abs(Color.blue(expected) - Color.blue(found)),
        )
        assertTrue("$what: expected %06x, found %06x".format(expected and 0xFFFFFF, found and 0xFFFFFF), off <= 40)
    }

    /** [jpeg] with the height and width in its frame header each raised to a multiple of 16. */
    private fun withWholeBlocks(jpeg: ByteArray): ByteArray {
        val out = jpeg.copyOf()
        fun byteAt(at: Int) = out[at].toInt() and 0xFF
        fun wordAt(at: Int) = (byteAt(at) shl 8) or byteAt(at + 1)
        // After the two-byte start of image come segments, each with its length; the frame header is FF C0 to C2.
        var at = 2
        while (byteAt(at + 1) !in 0xC0..0xC2) at += 2 + wordAt(at + 2)
        for (size in listOf(at + 5, at + 7)) {
            val whole = (wordAt(size) + 15) / 16 * 16
            out[size] = (whole shr 8).toByte()
            out[size + 1] = whole.toByte()
        }
        return out
    }
}
