package com.companionintelligence.scan.quest

import android.graphics.Color
import com.companionintelligence.scan.quest.ControlPanel.ButtonFill
import com.companionintelligence.scan.quest.ControlPanel.ButtonPaint
import com.companionintelligence.scan.quest.ControlPanel.Theme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.math.pow

/**
 * Every button's label against its fill, in each state it can be pressed in: WCAG's 4.5:1 for the panel's 18 sp bold
 * labels, which are under its large-text size (review 2026-12-05: Unity's white lift on hover took Withdraw to 2.5:1).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ButtonPaintTest {
    @Test
    fun everyLabelKeeps45To1InEachState() {
        for (fill in ButtonFill.values()) {
            for ((state, pressed, hovered) in listOf(Triple("normal", false, false), Triple("hovered", false, true), Triple("pressed", true, false))) {
                val ratio = contrast(ButtonPaint.ink(fill, enabled = true), ButtonPaint.fill(fill, enabled = true, pressed = pressed, hovered = hovered))
                assertTrue("$fill $state: %.2f:1".format(ratio), ratio >= 4.5)
            }
        }
    }

    @Test
    fun theCautionInkPassesOnTheButtonFillAndOnThePanel() {
        // Unity's GAP-07 proposal, recorded with its two ratios: Withdraw's and Sign out's label, and the account page's
        // problem headline.
        assertEquals(0xffffc4c0.toInt(), Theme.CAUTION_TEXT)
        assertEquals(0xff103640.toInt(), ButtonFill.CAUTION.fill)
        assertEquals(8.566, contrast(Theme.CAUTION_TEXT, ButtonFill.CAUTION.fill), 0.001)
        assertEquals(0xff041720.toInt(), Theme.PANEL)
        assertEquals(12.110, contrast(Theme.CAUTION_TEXT, Theme.PANEL), 0.001)
    }

    @Test
    fun hoverDarkensBehindLightInkAndRingsItButLiftsThePrimary() {
        for (fill in listOf(ButtonFill.NORMAL, ButtonFill.CAUTION, ButtonFill.DANGER)) {
            val hovered = ButtonPaint.fill(fill, enabled = true, pressed = false, hovered = true)
            assertTrue("$fill is darker hovered", luminance(hovered) < luminance(fill.fill))
            assertEquals(Theme.ACCENT, ButtonPaint.ring(fill, enabled = true, pressed = false, hovered = true))
        }
        val primary = ButtonPaint.fill(ButtonFill.PRIMARY, enabled = true, pressed = false, hovered = true)
        assertTrue(luminance(primary) > luminance(ButtonFill.PRIMARY.fill))
        assertNull(ButtonPaint.ring(ButtonFill.PRIMARY, enabled = true, pressed = false, hovered = true))
        assertNull("no ring once pressed", ButtonPaint.ring(ButtonFill.NORMAL, enabled = true, pressed = true, hovered = true))
        assertNull("nor on a button that cannot be pressed", ButtonPaint.ring(ButtonFill.NORMAL, enabled = false, pressed = false, hovered = true))
        assertNotNull(ButtonPaint.ring(ButtonFill.DANGER, enabled = true, pressed = false, hovered = true))
    }

    @Test
    fun aButtonThatCannotBePressedFadesAsUnityFadesIt() {
        // 45 % of Start's accent over the panel in linear light, and its ink 45 % over that.
        assertEquals(0xff89a39b.toInt(), ButtonPaint.fill(ButtonFill.PRIMARY, enabled = false, pressed = false, hovered = false))
        assertEquals(0xff687e77.toInt(), ButtonPaint.ink(ButtonFill.PRIMARY, enabled = false))
        assertEquals("pressing it does nothing to it", 0xff89a39b.toInt(), ButtonPaint.fill(ButtonFill.PRIMARY, enabled = false, pressed = true, hovered = true))
    }

    private fun luminance(color: Int): Double {
        fun channel(c: Int): Double {
            val v = c / 255.0
            return if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * channel(Color.red(color)) + 0.7152 * channel(Color.green(color)) + 0.0722 * channel(Color.blue(color))
    }

    /** WCAG 2's contrast ratio. */
    private fun contrast(a: Int, b: Int): Double {
        val (light, dark) = listOf(luminance(a), luminance(b)).sortedDescending()
        return (light + 0.05) / (dark + 0.05)
    }
}
