package com.companionintelligence.scan.aura

import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class WalkDeliveryTest {
    @Test fun firstFrameStartsNowAndBacklogCoalescesThroughTheFinalFlush() = runBlocking {
        val ui = Thread.currentThread()
        val sent = mutableListOf<Int>()
        val updates = mutableListOf<Pair<Int,Boolean>>()
        val sending = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val delivery = WalkDelivery(this, { count ->
            assertNotSame(ui, Thread.currentThread())
            sent.add(count)
            sending.complete(Unit)
            assertTrue(release.await(5, TimeUnit.SECONDS))
            count
        }, { fail("No cancellation expected") }) { ack, paused ->
            assertSame(ui, Thread.currentThread())
            updates.add(ack to paused)
        }
        delivery.offer(0)
        delivery.offer(1)
        withTimeout(5000) { sending.await() }
        for (i in 1..50) delivery.offer(i)
        // The camera finishes one more image after the last visible progress update.
        val done = async(start = CoroutineStart.UNDISPATCHED) { delivery.finish(51) }
        release.countDown()
        assertEquals(51, done.await())
        assertEquals(listOf(1,51), sent)
        assertEquals(listOf(1 to false,51 to false), updates)
    }

    @Test fun failurePausesForManualReviewWithoutAutomaticRetries() = runBlocking {
        val attempts = AtomicInteger()
        val paused = CompletableDeferred<Int>()
        val delivery = WalkDelivery(this, {
            attempts.incrementAndGet()
            throw IOException()
        }, {}) { ack, failed -> if (failed) paused.complete(ack) }
        delivery.offer(1)
        assertEquals(0, withTimeout(5000) { paused.await() })
        delivery.offer(2)
        assertEquals(0, delivery.finish(3))
        assertEquals(1, attempts.get())
    }

    @Test fun emptyWalkCannotCreateAServerSession() = runBlocking {
        val delivery = WalkDelivery(this, { error("Nothing to send") }, {}) { _,_ -> fail() }
        delivery.offer(0)
        assertEquals(0, delivery.finish(0))
    }

    @Test fun unacknowledgedTailIsInterruptedBeforeReview() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val aborts = AtomicInteger()
        val delivery = WalkDelivery(this, {
            entered.complete(Unit)
            release.await(5, TimeUnit.SECONDS)
            it
        }, {
            aborts.incrementAndGet()
            release.countDown()
        }) { _,_ -> fail() }
        delivery.offer(1)
        withTimeout(5000) { entered.await() }
        assertEquals(0, delivery.finish(5, drainMs = 10))
        assertEquals(1, aborts.get())
    }

    @Test fun activityCancellationReleasesTheNetworkReader() = runBlocking {
        val lifecycle = SupervisorJob()
        val entered = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val scope = CoroutineScope(coroutineContext + lifecycle)
        val delivery = WalkDelivery(scope, {
            entered.complete(Unit)
            val deadline = System.nanoTime() + 5_000_000_000L
            while (System.nanoTime() < deadline) {
                try {
                    if (release.await(50, TimeUnit.MILLISECONDS)) break
                } catch (_: InterruptedException) {
                    // Simulate a network call that needs a disconnect as well as an interrupt.
                }
            }
            it
        }, { release.countDown() }) { _,_ -> fail() }
        delivery.offer(1)
        withTimeout(5000) { entered.await() }
        lifecycle.cancelAndJoin()
        assertEquals(0L, release.count)
    }
}
