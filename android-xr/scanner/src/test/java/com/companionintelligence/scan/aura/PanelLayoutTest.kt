package com.companionintelligence.scan.aura

import org.junit.Assert.*
import org.junit.Test

class PanelLayoutTest {
    @Test fun columnsUseAvailableWindowWidthAndRespectLargerText() {
        assertFalse(PanelLayout.split(699, 1f, 700))
        assertTrue(PanelLayout.split(700, 1f, 700))
        assertFalse(PanelLayout.split(840, 1.4f, 700))
        assertTrue(PanelLayout.split(1_050, 1.5f, 700))
        assertFalse(PanelLayout.split(250, .8f, 278))
    }

    @Test fun narrowMediaLeavesSpaceForPhotoPathAndGap() {
        for (width in listOf(180, 240, 360, 450, 600)) {
            val photo = PanelLayout.mediaHeight(width, stacked = true) - 168 - 16
            assertEquals(width.coerceIn(240,530) * 9 / 16, photo)
            assertTrue(photo >= 135)
        }
        assertEquals(180, PanelLayout.mediaHeight(768, stacked = false))
    }

    @Test fun settingsStackWhenActionColumnWouldCrowdLargeText() {
        val minimum = PanelLayout.SETTINGS_WIDTH
        assertFalse(PanelLayout.split(640, 1f, minimum))
        assertTrue(PanelLayout.split(720, 1f, minimum))
        assertFalse(PanelLayout.split(800, 1.3f, minimum))
        assertTrue(PanelLayout.split(1050, 1.5f, minimum))
    }
}
