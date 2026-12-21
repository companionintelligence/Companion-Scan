package com.companionintelligence.scan.quest

import com.meta.spatial.runtime.MicrogestureBits

/** Two distinct SDK thumb gestures with the operating hand. A single swipe,
 * held gesture, pinch, inactive hand or tracking gap cannot run a shortcut. */
internal class HandShortcuts {
    enum class Action(val title: String, val prompt: String) {
        START("Start scan", "Swipe forward again to start"),
        STOP("Stop & save", "Swipe back again to stop"),
        ASK("Open Ask", "Tap again to open Ask"),
    }

    enum class Result { FIRST, RECOGNIZED, TOO_FAST, UNAVAILABLE, UNSUPPORTED, WRONG_HAND, RELEASE_FIRST, STALE, TIMEOUT }
    var result: Result? = null
        private set
    var detected: Action? = null
        private set
    val pending: Action? get() = first
    private var rehearsing = false

    private var hand: Hand? = null
    private var lastFrameMs = 0L
    private var neutral = false
    private var first: Action? = null
    private var firstMs = 0L

    fun reset() {
        result = null
        detected = null
        hand = null
        first = null
        neutral = false
    }

    /** The controls page uses the same recognizer but never returns a command.
     * A mode change requires a fresh release and two gestures on the new page. */
    fun update(nowMs: Long, side: Hand, state: Int, changed: Int,
               canStart: Boolean, canStop: Boolean, canAsk: Boolean, practice: Boolean = false): Action? {
        result = null
        detected = null
        if (practice != rehearsing || side != hand || nowMs - lastFrameMs !in 0L..180L) reset()
        rehearsing = practice
        hand = side
        lastFrameMs = nowMs
        if (first != null && nowMs - firstMs !in 0L..900L) {
            result = Result.TIMEOUT
            first = null
        }
        if (!practice && (first == Action.START && !canStart ||
            first == Action.STOP && !canStop || first == Action.ASK && !canAsk)) first = null

        val bits = state and side.of(MicrogestureBits.LeftMicrogestures, MicrogestureBits.RightMicrogestures)
        if (bits == 0) {
            if (state and changed != 0) result = Result.WRONG_HAND
            neutral = true
            return null
        }
        if (!neutral) {
            if (bits and changed != 0) result = Result.RELEASE_FIRST
            return null
        }
        neutral = false
        val action = when (bits) {
            side.of(MicrogestureBits.LeftMicrogestureSwipeForward, MicrogestureBits.RightMicrogestureSwipeForward) ->
                Action.START
            side.of(MicrogestureBits.LeftMicrogestureSwipeBack, MicrogestureBits.RightMicrogestureSwipeBack) ->
                Action.STOP
            side.of(MicrogestureBits.LeftMicrogestureTapThumb, MicrogestureBits.RightMicrogestureTapThumb) ->
                Action.ASK
            else -> null
        }
        detected = action
        val rejected = when {
            action == null -> Result.UNSUPPORTED
            bits and changed == 0 -> Result.STALE
            practice -> null
            action == Action.START && !canStart || action == Action.STOP && !canStop ||
                action == Action.ASK && !canAsk -> Result.UNAVAILABLE
            else -> null
        }
        if (rejected != null || action == null) {
            result = rejected
            first = null
            return null
        }
        if (first == action) {
            first = null
            if (nowMs - firstMs < 140L) {
                result = Result.TOO_FAST
                return null
            }
            result = Result.RECOGNIZED
            return if (practice) null else action
        }
        result = Result.FIRST
        first = action
        firstMs = nowMs
        return null
    }
}

/**
 * A microgesture is a short event, not an activation held until the next
 * panel tick. Preserve an SDK down even if its up arrives in the same tick.
 * Never carry it across a tracking or focus gap.
 */
internal class GestureEdges {
    private var pending = 0
    private var atMs = 0L

    @Synchronized fun accept(bit: Int, active: Boolean, nowMs: Long) {
        if (!active) return
        if (nowMs - atMs !in 0L..120L) pending = 0
        atMs = nowMs
        pending = pending or bit
    }

    @Synchronized fun take(nowMs: Long): Int {
        // A listener can run after the render tick took its time sample.
        // Keep that edge for the following tick instead of dropping it.
        if (nowMs < atMs) return 0
        val bits = pending
        pending = 0
        return if (nowMs - atMs in 0L..120L) bits else 0
    }

    @Synchronized fun reset() {
        pending = 0
    }
}
