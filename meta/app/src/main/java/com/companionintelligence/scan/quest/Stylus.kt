package com.companionintelligence.scan.quest

import java.util.Locale

/**
 * Settings' Stylus row: no stylus, or the hand a Logitech MX Ink is held in. It should match the hand chosen in the
 * Quest's own MX Ink settings, which apps cannot read; while the MX Ink layer is active, the hand the runtime reports
 * MX Ink in comes first ([heldHand]).
 *
 * Spatial SDK 0.15.0 binds no MX Ink input profile, so without the layer the stylus reaches this app as a legacy Touch
 * controller in the hand that holds it (Logitech's "Legacy Touch Controller Mappings"): the middle (pressure) button
 * reads as the trigger, the front button as the grip, the back button as A and a double tap on it as B (presumably X
 * and Y in the left hand), the tip as the thumbstick's x-axis with a 10 % deadzone, which Spatial SDK passes on only as
 * its digital thumbstick bits, and the pose sits about 5.5 cm off along z. The MX Ink layer (MxInk.kt, src/main/cpp)
 * binds the same Spatial SDK actions to the stylus's own inputs instead, by the same mapping, and drops the tip as a
 * thumbstick. Either way the app uses only what presses the panel: Spatial SDK's own ray and trigger, which the panel's
 * words promise, and direct touch on the stylus's controller (DirectTouchKeeper), which they do not until a headset
 * shows whether a touch of the tip presses a button. The front and back buttons get no meaning here, so nothing fires
 * by accident.
 */
enum class Stylus(
    /** How the setting is kept in the preferences (AppSettings) and named in the logs. */
    val stored: String,
    /** The hand that holds the stylus, or null without one. */
    val hand: Hand?,
) {
    OFF("off", null),
    RIGHT_HAND("right", Hand.RIGHT),
    LEFT_HAND("left", Hand.LEFT),
    ;

    /**
     * The hand that holds the stylus now, or null for none. While the MX Ink layer is active it knows: a hand it reports
     * MX Ink in, out of its dock, holds the stylus, ahead of this setting's hand, as long as the setting is not Off; MX Ink
     * in neither hand, or docked, is no stylus, so the panel takes the hands it has without one. Without the layer, this
     * setting's hand, as before the layer.
     */
    fun heldHand(mxInk: MxInkFinding): Hand? = when {
        !mxInk.active -> hand
        this == OFF -> null
        else -> mxInk.found(hand)
    }

    companion object {
        /** The setting kept as [value]. None kept, or one this build does not know, is off. */
        fun stored(value: String?): Stylus = entries.firstOrNull { it.stored == value } ?: OFF
    }
}

/** A side of the body: the hand the panel floats over, or the hand that presses it. */
enum class Hand {
    LEFT,
    RIGHT,
    ;

    /** Of a pair read for the left and the right hand, this hand's. */
    fun <T> of(left: T, right: T): T = if (this == LEFT) left else right

    /** "left" or "right", for the logs. */
    val word: String get() = name.lowercase(Locale.ROOT)
}

/**
 * Which hand the panel floats over and which hand presses it. The panel never goes over the stylus: a stylus in the
 * left hand moves it over the right hand (or the right controller), and the stylus presses it. Without a stylus, or
 * with one in the right hand, the panel stays over the left hand and the right hand presses it, as it always has.
 */
data class PanelHands(val panel: Hand, val pressing: Hand) {
    companion object {
        /** The hands for the setting [stylus] alone, as without the MX Ink layer. */
        fun of(stylus: Stylus): PanelHands = holding(stylus.hand)

        /** The hands while [stylus], the hand that holds one (Stylus.heldHand), or null for none, does. */
        fun holding(stylus: Hand?): PanelHands = when (stylus) {
            Hand.LEFT -> PanelHands(panel = Hand.RIGHT, pressing = Hand.LEFT)
            Hand.RIGHT, null -> PanelHands(panel = Hand.LEFT, pressing = Hand.RIGHT)
        }
    }
}
