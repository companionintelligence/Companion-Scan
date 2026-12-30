package com.companionintelligence.scan

import org.junit.Assert.*
import org.junit.Test

class MaskAnchorTest {
    @Test fun empty() {
        assertNull(MaskAnchor.find(ByteArray(8), 8))
    }

    @Test fun interior() {
        // A centered 3x3 blob and a distant outlier.
        val point = MaskAnchor.find(byteArrayOf(0, 14, 14, 14, 0, 0, 0, -128), 8)
        assertEquals(Pair(2.5f, 2.5f), point)
    }

    @Test fun ring() {
        val point = MaskAnchor.find(byteArrayOf(0, 14, 10, 14, 0, 0, 0, 0), 8)!!
        assertNotEquals(Pair(2.5f, 2.5f), point)
        assertEquals(Pair(2.5f, 1.5f), point)
    }
}
