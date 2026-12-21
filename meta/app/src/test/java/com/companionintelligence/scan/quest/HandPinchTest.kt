package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.scene.PressEdge
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HandPinchTest {
    private val index = HandPinch()
    private val ray = PressEdge()

    private fun edge(ms: Long, signal: Int, sdk: Boolean = false): Boolean {
        val down = index.down(ms, sdk, signal)
        return ray.press(signal != HandPinch.SYSTEM, down)
    }

    @Test fun indexAndSdkShareOnePressWithHysteresis() {
        assertFalse(edge(0, HandPinch.OPEN))
        assertFalse(edge(10, HandPinch.BETWEEN))
        assertTrue(edge(20, HandPinch.PINCH))
        assertFalse(edge(30, HandPinch.PINCH, sdk = true))
        assertFalse(edge(40, HandPinch.BETWEEN))
        assertFalse(edge(50, HandPinch.PINCH))
        assertFalse(edge(60, HandPinch.OPEN))
        assertTrue(edge(80, HandPinch.PINCH))
    }

    @Test fun heldPinchAcrossLossOrMenuCannotPlaceAnotherMark() {
        assertFalse(edge(0, HandPinch.PINCH))
        assertFalse(edge(12, HandPinch.PINCH))
        assertFalse(edge(32, HandPinch.OPEN))
        assertTrue(edge(56, HandPinch.PINCH))
        assertFalse(edge(80, HandPinch.UNAVAILABLE))
        assertFalse(edge(90, HandPinch.PINCH))
        assertFalse(edge(100, HandPinch.OPEN))
        assertFalse(edge(110, HandPinch.SYSTEM, sdk = true))
        assertFalse(edge(120, HandPinch.PINCH, sdk = true))
        assertFalse(edge(140, HandPinch.OPEN))
        assertFalse(edge(480, HandPinch.PINCH))
        assertFalse(edge(500, HandPinch.OPEN))
        assertTrue(edge(520, HandPinch.PINCH))
    }

    @Test fun unsupportedOpenXrStillAllowsNormalSdkTrigger() {
        assertFalse(edge(0, HandPinch.UNAVAILABLE))
        assertTrue(edge(10, HandPinch.UNAVAILABLE, sdk = true))
        assertFalse(edge(20, HandPinch.UNAVAILABLE, sdk = true))
        assertFalse(edge(30, HandPinch.UNAVAILABLE))
        assertTrue(edge(40, HandPinch.UNAVAILABLE, sdk = true))
    }
}
