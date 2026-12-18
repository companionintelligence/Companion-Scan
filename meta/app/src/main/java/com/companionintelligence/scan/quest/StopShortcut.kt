package com.companionintelligence.scan.quest

/** A deliberate right B press ends only an active capture. A held button during startup, pause,
 * controller reconnection or room review must not end a new walk or make a sharing decision. */
internal class StopShortcut {
    private var armed = false

    fun update(active: Boolean, down: Boolean, recording: Boolean): Boolean {
        val stop = armed && active && down && recording
        armed = active && recording && !down
        return stop
    }

    fun reset() { armed = false }
}
