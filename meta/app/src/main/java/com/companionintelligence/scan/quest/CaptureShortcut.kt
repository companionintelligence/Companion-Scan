package com.companionintelligence.scan.quest

/** A shortcut arms only after a release in its own context. Use separate instances for X on
 * the ready screen and B during recording. Neither makes a room or account decision. */
internal class CaptureShortcut {
    private var armed = false

    fun update(active: Boolean, down: Boolean, eligible: Boolean): Boolean {
        val pressed = armed && active && down && eligible
        armed = active && eligible && !down
        return pressed
    }

    fun reset() { armed = false }
}
