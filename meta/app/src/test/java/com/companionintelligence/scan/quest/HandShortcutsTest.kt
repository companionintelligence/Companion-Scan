package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.HandShortcuts.Action
import com.meta.spatial.runtime.MicrogestureBits
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HandShortcutsTest {
    private val taps = HandShortcuts()
    private val ask = MicrogestureBits.RightMicrogestureTapThumb
    private val stop = MicrogestureBits.RightMicrogestureSwipeBack

    private fun tick(now: Long, bits: Int = 0, side: Hand = Hand.RIGHT,
                     changed: Int = bits, allowed: Boolean = true) =
        taps.update(now, side, bits, changed, allowed, allowed, allowed)

    @Test fun listenerPreservesATapShorterThanOneFrameButNeverReplaysIt() {
        val edges = GestureEdges()
        assertNull(tick(0))
        edges.accept(ask, true, 25)
        edges.accept(ask, false, 29)
        assertNull(tick(32, edges.take(32)))
        assertNull(tick(160, edges.take(160)))
        edges.accept(ask, true, 220)
        edges.accept(ask, false, 225)
        assertEquals(Action.ASK, tick(240, edges.take(240)))
        assertEquals(0, edges.take(250))
        edges.accept(stop, true, 300)
        assertEquals(0, edges.take(500))
        edges.accept(stop, true, 510)
        edges.reset()
        assertEquals(0, edges.take(520))
    }

    @Test fun matchingDoubleGesturesOnEitherOperatingHandFireOnlyOnce() {
        for (hand in Hand.entries) for ((bits, command) in listOf(
            hand.of(MicrogestureBits.LeftMicrogestureSwipeForward,
                MicrogestureBits.RightMicrogestureSwipeForward) to Action.START,
            hand.of(MicrogestureBits.LeftMicrogestureSwipeBack, stop) to Action.STOP,
            hand.of(MicrogestureBits.LeftMicrogestureTapThumb, ask) to Action.ASK,
        )) {
            taps.reset()
            assertNull(tick(0, bits, hand)) // already held entering this page
            assertNull(tick(10, 0, hand))
            assertNull(tick(20, bits, hand))
            assertNull(tick(180, bits, hand))
            assertNull(tick(210, 0, hand))
            assertEquals(command, tick(270, bits, hand))
            assertNull(tick(350, bits, hand))
            assertNull(tick(370, 0, hand))
            assertNull(tick(450, bits, hand))
        }
    }

    @Test fun interruptedOrUnrelatedGesturesCannotFinishAnAction() {
        val interruptions: List<() -> Unit> = listOf(
            { taps.reset() }, // pause, pinch, touch, sync, menu or lost hand
            { tick(140, allowed = false) },
            { tick(140, side = Hand.LEFT) },
            { tick(140, ask) },
            { tick(140, ask or stop) },
            { tick(140, stop, changed = 0) },
            { tick(140, MicrogestureBits.RightMicrogestureSwipeLeft) },
        )
        for (interrupt in interruptions) {
            taps.reset()
            assertNull(tick(0))
            assertNull(tick(50, stop))
            assertNull(tick(70))
            interrupt()
            assertNull(tick(210))
            assertNull(tick(260, stop))
        }
    }

    @Test fun oppositeHandTimingNoiseAndStaleFramesCannotTriggerCapture() {
        for (gap in listOf(90L, 1050L)) {
            taps.reset()
            assertNull(tick(0))
            assertNull(tick(50, stop))
            for (t in 60L until 50L + gap step 50) assertNull(tick(t))
            assertNull(tick(50 + gap, stop))
        }
        assertNull(tick(2000))
        assertNull(tick(2030, stop))
        assertNull(tick(2300)) // dropped frames
        assertNull(tick(2370, stop))
        assertNull(tick(2400))
        assertNull(tick(2510, MicrogestureBits.LeftMicrogestureSwipeBack))
    }

    @Test fun practiceRecognizesEveryShortcutButNeverDispatchesOrArmsMain() {
        for (side in Hand.entries) for ((bit, expected) in listOf(
            side.of(MicrogestureBits.LeftMicrogestureSwipeForward, MicrogestureBits.RightMicrogestureSwipeForward) to Action.START,
            side.of(MicrogestureBits.LeftMicrogestureSwipeBack, stop) to Action.STOP,
            side.of(MicrogestureBits.LeftMicrogestureTapThumb, ask) to Action.ASK,
        )) {
            taps.reset()
            fun practice(at: Long, bits: Int = 0) =
                taps.update(at, side, bits, bits, false, false, false, practice = true)
            assertNull(practice(0))
            assertNull(practice(10, bit))
            assertEquals(expected, taps.pending)
            assertEquals(HandShortcuts.Result.FIRST, taps.result)
            assertNull(practice(90))
            assertNull(practice(180, bit))
            assertEquals(HandShortcuts.Result.RECOGNIZED, taps.result)
            assertEquals(expected, taps.detected)
            assertNull(taps.pending)
            assertNull(practice(220))
            assertNull(practice(300, bit))
            assertNull(tick(400, 0, side))
            assertNull(tick(500, bit, side))
            assertEquals(HandShortcuts.Result.FIRST, taps.result)
            assertNull(practice(550))
            assertNull(practice(680, bit))
            assertEquals(HandShortcuts.Result.FIRST, taps.result)
        }
    }

    @Test fun diagnosticsSeparateWrongHandDisabledTimeoutAndRapidRepeat() {
        tick(0)
        assertNull(tick(15, MicrogestureBits.LeftMicrogestureTapThumb))
        assertEquals(HandShortcuts.Result.WRONG_HAND, taps.result)
        assertNull(tick(50, stop, allowed = false))
        assertEquals(HandShortcuts.Result.UNAVAILABLE, taps.result)
        tick(100)
        tick(200, stop)
        tick(240)
        assertNull(tick(290, stop))
        assertEquals(HandShortcuts.Result.TOO_FAST, taps.result)
        tick(320)
        tick(370, ask)
        for (n in 470L..1370L step 100) assertNull(tick(n))
        assertEquals(HandShortcuts.Result.TIMEOUT, taps.result)
        assertNull(taps.pending)
        assertNull(tick(1390, ask))
    }

    @Test fun renderTimeBeforeTheEventDefersAnEdgeWithoutReplayingIt() {
        val edges = GestureEdges()
        edges.accept(stop, true, 51)
        assertEquals(0, edges.take(50))
        assertEquals(stop, edges.take(63))
        assertEquals(0, edges.take(74))
    }
}
