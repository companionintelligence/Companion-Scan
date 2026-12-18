package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.text.TextPaint
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class TagStyleTest {
    @Test fun labelsUseOnlyTheirInkAndReuseTheCanvasWithoutClipping() {
        val atlas = Bitmap.createBitmap(320, 64 * 6, Bitmap.Config.ARGB_8888)
        val sheet = Canvas(atlas)
        val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
        val tile = Bitmap.createBitmap(320, 64, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(tile)
        val styles = listOf(
            TagStyle("≈ coffee cup", WHITE, false, false),
            TagStyle("Guide · refrigerator", WHITE, false, false),
            TagStyle("Coffee cup", GOLD, false, true),
            TagStyle("F", surfaceRgb("Floor"), true, false),
            TagStyle("C", surfaceRgb("Ceiling"), true, false),
            TagStyle("N · Wall", GOLD, false, true),
        )
        for ((i, style) in styles.withIndex()) {
            tile.eraseColor(Color.TRANSPARENT)
            val underline = style.draw(canvas, paint)
            assertEquals(i < 2, underline > 0)
            assertTrue(underline < TAG_WIDTH / 2)
            val line = (0 until tile.width).filter { Color.alpha(tile.getPixel(it, 32)) > 0 }
            assertTrue(line.isNotEmpty())
            assertTrue(line.first() > 0 && line.last() < tile.width - 1)
            if (style.compact) assertTrue(line.last() - line.first() < 64)
            if (i < 2) assertEquals(Color.TRANSPARENT, tile.getPixel(160, 0))
            sheet.drawBitmap(tile, 0f, i * 64f, null)
        }
        val dir = File(System.getProperty("uiScreensDir") ?: "build/outputs/ui-screens")
        dir.mkdirs()
        File(dir, "15-overlay-tags.png").outputStream().use { atlas.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
