package com.companionintelligence.scan.aura

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

/**
 * One per opted-in walk. Camera progress publishes a *committed prefix length*.
 * The reader can skip notifications without dropping any of the intervening
 * photos. The only producer and the result callback share the UI dispatcher.
 */
internal class WalkDelivery(
    scope: CoroutineScope,
    private val send: (Int) -> Int,
    private val abort: () -> Unit,
    private val changed: (confirmed: Int, paused: Boolean) -> Unit,
) {
    private val counts = Channel<Int>(Channel.CONFLATED)
    private var offered = 0
    private var confirmed = 0
    private val worker = scope.launch {
        try {
            for (count in counts) {
                val saved = runInterruptible(Dispatchers.IO) { send(count) }
                check(saved in confirmed..count)
                confirmed = saved
                check(saved == count)
                changed(saved, false)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // The receiver may already have a photo whose acknowledgement was lost.
            // Keep it on disk and let the explicit review step check server state.
            changed(confirmed, true)
        } finally {
            counts.cancel()
        }
    }

    init {
        // The Activity can be destroyed before the camera's finish callback.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                worker.join()
            } finally {
                if (!worker.isCompleted) withContext(NonCancellable + Dispatchers.IO) { abort() }
            }
        }
    }

    fun offer(committed: Int) {
        if (committed > offered) {
            offered = committed
            counts.trySend(committed)
        }
    }

    /** Do not race review, deletion or an explicit retry with the last live POST. */
    suspend fun finish(committed: Int, drainMs: Long = 2500): Int {
        offer(committed)
        counts.close()
        if (withTimeoutOrNull(drainMs) { worker.join() } == null) {
            worker.cancel()
            withContext(Dispatchers.IO) { abort() }
            worker.join()
        }
        return confirmed
    }
}
