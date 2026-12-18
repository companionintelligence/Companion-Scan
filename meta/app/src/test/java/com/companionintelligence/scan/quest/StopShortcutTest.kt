package com.companionintelligence.scan.quest

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StopShortcutTest {
    @Test fun holdingStartAcrossReviewOrAnUnavailableCameraNeverStartsAnotherScan() {
        val start = CaptureShortcut()
        assertFalse(start.update(true, true, true))
        assertFalse(start.update(true, false, true))
        assertTrue(start.update(true, true, true))
        assertFalse(start.update(true, false, false))
        assertFalse(start.update(true, true, true))
        assertFalse(start.update(true, true, true))
        assertFalse(start.update(true, false, true))
        assertTrue(start.update(true, true, true))
    }

    @Test fun onlyFreshPressDuringRecordingStopsOnce() {
        val b = CaptureShortcut()
        assertFalse(b.update(true, false, false))
        assertFalse(b.update(true, true, true))
        assertFalse(b.update(true, false, true))
        assertTrue(b.update(true, true, true))
        assertFalse(b.update(true, true, true))
        assertFalse(b.update(true, false, false))
        assertFalse(b.update(true, true, false))
    }

    @Test fun controllerLostOrPausedRequiresAnotherRelease() {
        val b = CaptureShortcut()
        b.update(true, false, true)
        assertFalse(b.update(false, false, true))
        assertFalse(b.update(true, true, true))
        b.update(true, false, true)
        b.reset()
        assertFalse(b.update(true, true, true))
    }
}
