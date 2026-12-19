package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.pow

class TagCategoryTest {
    @Test fun coversAllNonPersonNanoDetLabels() {
        val expected = mapOf(
            TagCategory.TABLEWARE to "bottle,wine glass,cup,fork,knife,spoon,bowl",
            TagCategory.FIXTURE to "toilet,sink",
            TagCategory.APPLIANCE to "microwave,oven,toaster,refrigerator,hair dryer",
            TagCategory.FOOD to "banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake",
            TagCategory.FURNITURE to "bench,chair,couch,bed,dining table",
            TagCategory.ELECTRONICS to "TV,laptop,mouse,remote,keyboard,phone",
            TagCategory.NATURE to "bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,potted plant",
            TagCategory.TRAVEL to "bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter",
            TagCategory.ITEM to "backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite," +
                "baseball bat,baseball glove,skateboard,surfboard,tennis racket,book,clock,vase,scissors,teddy bear,toothbrush",
        )
        val labels = mutableSetOf<String>()
        for ((category, names) in expected) for (name in names.split(',')) {
            assertTrue(labels.add(name))
            assertEquals(name, category, tagCategory(name))
        }
        assertEquals(79, labels.size)
    }

    @Test fun matchesWholeNamesAndKitchenAliasesWithoutSubstringCollisions() {
        assertEquals(TagCategory.APPLIANCE, tagCategory("  Stainless COFFEE-maker #2 "))
        assertEquals(TagCategory.APPLIANCE, tagCategory("Dishwasher"))
        assertEquals(TagCategory.TABLEWARE, tagCategory("Blue coffee mug"))
        assertEquals(TagCategory.FIXTURE, tagCategory("Kitchen_sink"))
        assertEquals(TagCategory.FURNITURE, tagCategory("Cupboard"))
        assertEquals(TagCategory.FURNITURE, tagCategory("Kitchen island"))
        assertEquals(TagCategory.ELECTRONICS, tagCategory("Apple TV"))
        assertEquals(TagCategory.NATURE, tagCategory("Plant"))
        assertEquals(TagCategory.FOOD, tagCategory("Grilled hot dog"))
        assertEquals(TagCategory.ITEM, tagCategory("Red teddy bear"))
        for (unknown in listOf("", "person", "carpet", "🍉", "custom 27", "chairlift")) {
            assertEquals(unknown, TagCategory.ITEM, tagCategory(unknown))
        }
    }

    @Test fun eachAccentIsDistinctAndBrightAgainstTheDarkTag() {
        fun luminance(rgb: Int): Double {
            fun channel(shift: Int): Double {
                val n = ((rgb ushr shift) and 255) / 255.0
                return if (n <= .04045) n / 12.92 else ((n + .055) / 1.055).pow(2.4)
            }
            return .2126 * channel(16) + .7152 * channel(8) + .0722 * channel(0)
        }
        val palette = TagCategory.entries.map { it.rgb }
        assertEquals(palette.size, palette.distinct().size)
        for (accent in palette) {
            assertTrue(accent in 0..0xFFFFFE && accent != 0xFFCC4B)
            assertTrue((luminance(accent) + .05) / (luminance(0x051D22) + .05) >= 7.0)
        }
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class TagCategoryDrawingTest {
    @Test fun everyIconFitsItsSquareAndLeavesTheCaptionPaintAndCanvasReady() {
        val bitmap = Bitmap.createBitmap(64, 56, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeWidth = 7f }
        val masks = mutableSetOf<Set<Int>>()
        for (category in TagCategory.entries) {
            bitmap.eraseColor(Color.TRANSPARENT)
            paint.color = Color.BLACK or category.rgb
            val count = canvas.saveCount
            category.drawIcon(canvas, paint, 34f, 26f, 36f)
            assertEquals(count, canvas.saveCount)
            assertEquals(Paint.Style.FILL, paint.style)
            assertEquals(7f, paint.strokeWidth, 0f)
            assertEquals(Paint.Cap.BUTT, paint.strokeCap)
            assertEquals(Paint.Join.MITER, paint.strokeJoin)
            assertEquals(Color.BLACK or category.rgb, paint.color)
            val ink = mutableSetOf<Int>()
            for (y in 0 until bitmap.height) for (x in 0 until bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                if (Color.alpha(pixel) == 0) continue
                assertTrue(category.name, x in 16..51 && y in 8..43)
                if (pixel == paint.color) ink += y * bitmap.width + x
            }
            assertTrue(category.name, ink.size > 60 && masks.add(ink))
        }
    }
}
