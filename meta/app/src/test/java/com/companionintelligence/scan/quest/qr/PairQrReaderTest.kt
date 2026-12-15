package com.companionintelligence.scan.quest.qr

import com.companionintelligence.scan.quest.auth.PairInvite
import java.nio.ByteBuffer
import java.util.concurrent.Executor
import org.junit.Assert.*
import org.junit.Test

class PairQrReaderTest {
    private val invite = "u".repeat(43)
    private val web = "https://scan.example.ts.net:18443/pair.html#$invite"
    private val tasks = ArrayDeque<Runnable>()
    private val results = mutableListOf<PairInvite>()
    private val qr = PairQrReader(Executor { tasks.addLast(it) }) { it() }

    /** A synthetic luma plane with row padding, a non-zero buffer position and optional pixel padding. */
    private fun offer(text: String, time: Long, pixel: Int = 1) {
        val code = QrCode.encodeText(text, QrEcc.MEDIUM)
        val size = (code.size + 8) * 5
        val stride = size * pixel + 16
        val bytes = ByteBuffer.allocate(size * stride + 17)
        bytes.position(17)
        for (row in 0 until size) for (col in 0 until size) {
            val black = code.getModule(col / 5 - 4, row / 5 - 4)
            bytes.put(17 + row * stride + col * pixel, if (black) 0 else -1)
        }
        qr.offer(time, size, size, bytes, stride, pixel)
        assertEquals(17, bytes.position())
        bytes.array().fill(0)
    }

    @Test fun readsASyntheticWebQrOnlyWhenRequestedAndStopsAfterOne() {
        offer(web, 0)
        assertTrue(tasks.isEmpty())
        qr.start(results::add)
        offer(web, 1)
        offer(web, 1_000_000_000L)
        assertEquals(1, tasks.size)
        tasks.removeFirst().run()
        assertEquals(invite, results.single().invite)
        assertEquals("https://scan.example.ts.net:18443/", results.single().server.toString())
        offer(web, 2_000_000_000L)
        assertTrue(tasks.isEmpty())
    }

    @Test fun oldFramesAndNonPairingUrlsAreIgnoredEvenWhenTheCameraIsStillOpen() {
        qr.start(results::add)
        offer(web, 0)
        qr.stop()
        qr.start(results::add)
        tasks.removeFirst().run()
        assertTrue(results.isEmpty())
        offer("https://example.org/", 300_000_000L)
        tasks.removeFirst().run()
        assertTrue(results.isEmpty())
        offer(web, 350_000_000L)
        assertTrue(tasks.isEmpty())
        offer(web, 600_000_000L, pixel = 2)
        tasks.removeFirst().run()
        assertEquals(invite, results.single().invite)
    }
}
