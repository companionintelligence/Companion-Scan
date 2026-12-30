package com.companionintelligence.scan.aura

import org.junit.Assert.*
import org.junit.Test

class InviteTest {
    @Test fun retainsOpaqueQrCaseAndDashes() {
        val fragment = "Aa0-_Q" + "x".repeat(37)
        assertEquals(fragment,quickInvite(fragment))
        assertEquals("ABCDEFGH",quickInvite("abcd-efgh"))
        assertThrows(IllegalArgumentException::class.java) { quickInvite("https://x.test/pair.html#$fragment") }
    }
}
