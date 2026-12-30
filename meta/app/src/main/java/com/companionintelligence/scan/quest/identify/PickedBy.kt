package com.companionintelligence.scan.quest.identify

/**
 * What picked a box. A picks where the head points, to inspect it: only a pick the wearer aimed by hand sends the
 * object's picture.
 */
internal enum class PickedBy(val identifies: Boolean) {
    /** A pinch, a controller trigger or the pen, aimed at the box. */
    POINTING(true),

    /** The A button, at whatever the head points at. */
    A_BUTTON(false);

    companion object {
        /** The pick this frame's button edges make, or none. A wins over a pinch or trigger that comes with it. */
        fun of(aButton: Boolean, press: Boolean): PickedBy? = when {
            aButton -> A_BUTTON
            press -> POINTING
            else -> null
        }
    }
}
