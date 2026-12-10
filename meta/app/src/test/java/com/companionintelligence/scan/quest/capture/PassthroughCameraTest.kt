package com.companionintelligence.scan.quest.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PassthroughCameraTest {
    @Test
    fun selectsHighestResolutionUpToPreferredMaxEdge() {
        val offered = listOf(640 to 480, 1280 to 960, 1280 to 1280, 1728 to 1728)
        assertEquals(1728 to 1728, PassthroughCamera.selectPassthroughSize(offered))
    }

    @Test
    fun fallsBackToSmallestOversizedResolutionIfAllExceedCap() {
        val offered = listOf(4032 to 3024, 2048 to 2048)
        assertEquals(2048 to 2048, PassthroughCamera.selectPassthroughSize(offered))
    }

    @Test
    fun returnsNullWhenNoPositiveSizesExist() {
        assertNull(PassthroughCamera.selectPassthroughSize(emptyList()))
        assertNull(PassthroughCamera.selectPassthroughSize(listOf(0 to 960, -1 to 480)))
    }
}
