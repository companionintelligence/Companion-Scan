package com.companionintelligence.scan.aura

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

class AuraQrTest {
    private val code = "Ab-_9" + "x".repeat(38)
    private val origin = "https://demo-2.example.org:8443"
    private val link = "$origin/pair.html#$code"

    @Test fun acceptsOnlyTheSignInFragmentAndPreservesCase() {
        assertEquals(code, AuraInvite.parse(link)?.code)
        assertEquals(origin, AuraInvite.parse(link)?.origin)
        assertEquals("https://scan.example", AuraInvite.parse("https://scan.example/pair.html#$code")?.origin)
        assertFalse(AuraInvite.parse(link).toString().contains(code))
        for (bad in listOf(
            "http://server/pair.html#$code", "https://name@host/pair.html#$code",
            "$origin/some/pair.html#$code", "$origin/pair.html?x#$code", "$origin/pair.html#ABCD-EFJK",
            "https://another%2ehost/pair.html#$code", "$link#next", link.dropLast(1), "$link ",
            "com.companionintelligence.scan.quest://pair#$code", "https://host:0/pair.html#$code",
            "https://bad..host/pair.html#$code", "https://127.1/pair.html#$code", "https://HOST/pair.html#$code",
            "https://host:443/pair.html#$code", "https://host:99999/pair.html#$code",
        )) assertNull(AuraInvite.parse(bad))
    }

    @Test fun readsRealQrInAPaddedPlaneAndErasesItsCopy() {
        val side = 360
        val qr = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, side, side)
        for (step in 1..2) {
            val stride = step * side + 16
            val plane = ByteBuffer.allocate(stride * side + 7)
            plane.position(7)
            for (y in 0 until side) for (x in 0 until side) {
                plane.put(7 + stride * y + x * step, if (qr[x,y]) 0.toByte() else 255.toByte())
            }
            val bytes = requireNotNull(AuraInvite.copyLuma(plane, side, side, stride, step))
            assertEquals(7, plane.position())
            assertEquals(code, AuraInvite.decode(bytes, side, side)?.code)
            assertTrue(bytes.all { it == 0.toByte() })
        }
    }

    @Test fun shortRowsAndEmptyViewsCannotPair() {
        assertNull(AuraInvite.copyLuma(ByteBuffer.allocate(15), 4, 4, 4, 1))
        assertNull(AuraInvite.copyLuma(ByteBuffer.allocate(16), 4, 4, 3, 1))
        val blank = ByteArray(10000) { 42 }
        assertNull(AuraInvite.decode(blank, 100, 100))
        assertTrue(blank.all { it == 0.toByte() })
    }
}
