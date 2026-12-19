package com.companionintelligence.scan.quest

/**
 * The app's changes to Spatial SDK's direct touch (Controller.directTouchEnabled), kept so that each can be given back.
 * ImmersiveActivity hands it, once a frame, the Controller in each of AvatarBody's two slots; plain Kotlin, so the rules
 * are tested on the JVM.
 *
 * Spatial SDK 0.15.0 has two entities on each side, a hand and a controller, and AvatarBody's slot for a side holds
 * whichever of them is active. So the app's marks are kept per entity, never per side: a mark is spent, or given back,
 * only on the entity that earned it, and kept while the other entity holds the slot. (Until a review on 2026-12-06 they
 * were kept per side, and poke given back to the right hand could land on a controller picked up in its place, leaving
 * the hand's poke off for the rest of the session.)
 * - The panel's hand does not press the panel: with the panel just above it, its own fingers would touch it. Its direct
 *   touch is turned off, as Unity's HandPanelAnchor turns off poke for the holding hand (until 2026-12-06 this was
 *   ImmersiveActivity.noPokeFromHoldingHand, for the left hand only).
 * - While a stylus is set, the controller on the stylus's side gets direct touch on: MX Ink arrives as a controller
 *   under the legacy Touch mapping (Controller.type CONTROLLER). Whether the tip then presses the panel is a headset
 *   check, so the panel does not promise it. A tracked hand's own direct touch is never changed, except the panel hand's.
 * - An entity the app has no more reason to change gets back what the app changed on it, and only that: poke for a hand
 *   the panel is no longer over, if the app turned it off; off again for a controller that is no longer the stylus, if
 *   the app turned it on. A value changed since by something else is left as it is, and the mark forgotten.
 * - An entity Spatial SDK does not track now (Controller.isActive false) is left alone, marks and all: what it reports
 *   while untracked is not to be trusted, and it may come back.
 * Each value is written only when it changes.
 */
class DirectTouchKeeper {
    /** The Controller in one of AvatarBody's slots, as far as direct touch goes: Spatial SDK's in the app, a holder in tests. */
    interface Touch {
        /** Which entity it is (the entity's id in the app): the marks are kept per entity. */
        val id: Any

        /** Spatial SDK tracks it now (Controller.isActive). */
        val isActive: Boolean

        /** Spatial SDK reports a controller here (Controller.type CONTROLLER), not a tracked hand. */
        val isController: Boolean
        var directTouchEnabled: Boolean
    }

    /** The entities whose direct touch the app turned off because the panel was over them: it was on. */
    private val turnedOff = HashSet<Any>()

    /** The controllers whose direct touch the app turned on for the stylus: it was off. */
    private val turnedOn = HashSet<Any>()

    /**
     * Applies [hands] and [stylus], the hand that holds one or null, to what [touch] gives for each side (null for a side
     * with no Controller, which is skipped this frame). Returns what it changed, in words, for the log.
     */
    fun update(
        hands: PanelHands, stylus: Hand?, detachedReview: Boolean = false, touch: (Hand) -> Touch?,
    ): List<String> {
        val changes = ArrayList<String>(0)
        for (side in Hand.entries) {
            val t = touch(side) ?: continue
            if (!t.isActive) continue
            val id = t.id
            val name = if (t.isController) "${side.word} controller direct touch" else "${side.word} hand poke"
            when {
                // A detached review can be touched from either side. Let the restore path below
                // release only the entities whose poke we suppressed while the panel was on a wrist.
                !detachedReview && side == hands.panel -> if (t.directTouchEnabled) {
                    t.directTouchEnabled = false
                    // Turned on for the stylus until now: off is what it was, so there is nothing to give back later.
                    if (!turnedOn.remove(id)) turnedOff += id
                    changes += "$name off, so the hand under the panel cannot press it"
                } else {
                    turnedOn.remove(id)
                }
                side == stylus && t.isController -> if (!t.directTouchEnabled) {
                    t.directTouchEnabled = true
                    // Turned off under the panel until now: on is what it was.
                    if (!turnedOff.remove(id)) turnedOn += id
                    changes += "$name on, for the stylus tip"
                } else {
                    turnedOff.remove(id)
                }
                else -> {
                    if (turnedOff.remove(id) && !t.directTouchEnabled) {
                        t.directTouchEnabled = true
                        changes += "$name back on: the panel is no longer over it"
                    }
                    // Only a controller is turned off again: a tracked hand's own direct touch is never changed.
                    if (t.isController && turnedOn.remove(id) && t.directTouchEnabled) {
                        t.directTouchEnabled = false
                        changes += "$name off again: no stylus is set for that hand"
                    }
                }
            }
        }
        return changes
    }
}
