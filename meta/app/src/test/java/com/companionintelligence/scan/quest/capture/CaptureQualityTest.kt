package com.companionintelligence.scan.quest.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CaptureQualityTest {
    private fun image(sample: (Int, Int) -> Int): YuvFrame {
        val bytes = ByteArray(52 * 24)
        for (y in 0 until 24) for (x in 0 until 24) bytes[y * 52 + x * 2] = sample(x, y).toByte()
        val plane = YuvPlane(bytes, 52, 2)
        return YuvFrame(24, 24, 1L, 1L, plane, plane, plane)
    }

    @Test
    fun flagsOnlyVeryDarkBrightOrFeaturelessViewsAndRespectsPadding() {
        assertEquals(CaptureQuality.DARK, CaptureQuality.check(image { _, _ -> 16 }))
        assertEquals(CaptureQuality.GLARE, CaptureQuality.check(image { _, _ -> 235 }))
        assertEquals(CaptureQuality.LOW_DETAIL, CaptureQuality.check(image { x, y -> 100 + x + y }))
        assertNull(CaptureQuality.check(image { x, _ -> if (x < 12) 64 else 120 }))
    }
}
