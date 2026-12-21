package com.companionintelligence.scan.quest

/**
 * Fuse the SDK trigger and the optional index signal as one press. Only a
 * tracked, open index can arm the fallback. A missing sample during a hold
 * cannot create a new edge on recovery. The ray still needs its own release.
 */
internal class HandPinch {
    private var armed = false
    private var pinched = false
    private var lastMs = 0L

    fun reset() {
        armed = false
        pinched = false
    }

    fun down(nowMs: Long, sdk: Boolean, index: Int): Boolean {
        if (nowMs - lastMs !in 0L..180L) reset()
        lastMs = nowMs
        when (index) {
            OPEN -> {
                armed = !sdk
                pinched = false
            }
            PINCH -> if (armed) pinched = true
            BETWEEN -> Unit
            else -> reset()
        }
        return index != SYSTEM && (sdk || pinched)
    }

    companion object {
        // Values returned by hand_input.cpp
        const val UNAVAILABLE = 0
        const val OPEN = 1
        const val PINCH = 2
        const val BETWEEN = 3
        const val SYSTEM = 4
    }
}
