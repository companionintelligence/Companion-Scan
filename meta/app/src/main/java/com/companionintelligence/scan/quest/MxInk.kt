package com.companionintelligence.scan.quest

import java.util.Locale

/*
 * The MX Ink OpenXR layer (src/main/cpp/mxink), as the app reads it. The layer sits between Spatial SDK and the runtime:
 * it turns on XR_LOGITECH_mx_ink_stylus_interaction, suggests MX Ink bindings for Spatial SDK's own Touch actions (so
 * the ray and the middle button reach Spatial SDK from the stylus's own inputs, not Logitech's legacy Touch mapping),
 * answers MX Ink's profile to Spatial SDK as the Touch one it mirrors, and reads, in an action set of its own, what
 * Spatial SDK has no action for: the forces, the front and back buttons, the dock and the tip's pose. Kotlin reads a
 * snapshot of that through JNI ([MxInkLayer]), laid out as src/main/cpp/mxink/snapshot_layout.h says ([MxInkSnapshot]).
 */

/**
 * The layer's state (snapshot_layout.h's kState… codes). Only [ACTIVE] lets the layer decide the stylus's hand; every
 * other state leaves Settings' Stylus row to decide, as without the layer.
 */
enum class MxInkState(val code: Int) {
    /** System.loadLibrary did not find the library: always so on the JVM. */
    NOT_LOADED(-1),

    /** The library is loaded, but the OpenXR loader never negotiated with this copy of it. */
    NOT_NEGOTIATED(0),

    /** The layer's MX Ink suggestion stands: Spatial SDK's actions read the stylus, and the layer reads the rest. */
    ACTIVE(1),

    /** Negotiated, and no OpenXR instance yet. */
    NO_INSTANCE(2),

    /** Only forwards: the runtime does not offer XR_LOGITECH_mx_ink_stylus_interaction. */
    EXTENSION_MISSING(3),

    /** Only forwards: creating the instance with the extension failed, so it was created as the app asked. */
    INSTANCE_REFUSED(4),

    /** Only forwards: the app's extension list could not be read. */
    EXTENSION_LIST_UNREAD(5),

    /**
     * No MX Ink suggestion of the layer's yet. It makes it at Spatial SDK's first attach of its action sets, from Spatial
     * SDK's last Touch suggestion: there has been no attach yet, or there was no Touch suggestion to mirror by then.
     */
    NO_TOUCH_SUGGESTION(6),

    /** Only forwards: the layer's own action set, actions or pose spaces could not be created. */
    OWN_ACTIONS_FAILED(7),

    /** Only forwards: the runtime refused the layer's MX Ink bindings, or the layer could not build them. */
    SUGGESTION_FAILED(8),

    /** Only forwards: the runtime took Spatial SDK's own suggestion for MX Ink's profile, so the layer stood aside. */
    STOOD_ASIDE(9),

    /** Only forwards: the next layer's functions or the paths could not be read. */
    SETUP_FAILED(10),

    /** A code this build does not know: a newer library than this Kotlin. */
    UNKNOWN(Int.MIN_VALUE),
    ;

    val active: Boolean get() = this == ACTIVE

    /** For the logs: "active", "extension-missing" and so on. */
    val word: String get() = name.lowercase(Locale.ROOT).replace('_', '-')

    companion object {
        fun of(code: Int): MxInkState = entries.firstOrNull { it.code == code && it != UNKNOWN } ?: UNKNOWN
    }
}

/** The runtime's real interaction profile for a hand (snapshot_layout.h's kProfile… codes). */
enum class MxInkProfile(val code: Int) {
    /** None, or not asked yet. */
    NONE(0),
    MX_INK(1),
    TOUCH(2),
    TOUCH_PLUS(3),
    TOUCH_PRO(4),

    /** ext/hand_interaction_ext. */
    HAND(5),
    OTHER(6),
    ;

    /** For the logs: "mx-ink", "touch" and so on. */
    val word: String get() = name.lowercase(Locale.ROOT).replace('_', '-')

    companion object {
        fun of(code: Int): MxInkProfile = entries.firstOrNull { it.code == code } ?: OTHER
    }
}

/** The tip located in another pose's space: where it is, in metres, and its rotation as a quaternion. */
data class MxInkPose(val x: Float, val y: Float, val z: Float, val qx: Float, val qy: Float, val qz: Float, val qw: Float) {
    /** "(x, y, z | qx, qy, qz, qw)", the position to the millimetre. */
    override fun toString(): String =
        "(%.3f, %.3f, %.3f | %.3f, %.3f, %.3f, %.3f)".format(Locale.US, x, y, z, qx, qy, qz, qw)
}

/** One hand, as the layer last read it. */
data class MxInkHand(
    /** The runtime's real answer for this hand. */
    val profile: MxInkProfile,
    /** Spatial SDK is told the mirrored Touch profile for it instead. */
    val answeredAsTouch: Boolean,
    /** The layer's own actions read active in this hand. */
    val active: Boolean,
    /** The tip's force, 0 to 1. Nothing in the app uses it yet. */
    val tipForce: Float,
    /** The middle button's force, 0 to 1: the trigger, through the mirror. */
    val middleForce: Float,
    val frontClick: Boolean,
    val frontDoubleTap: Boolean,
    val backClick: Boolean,
    val backDoubleTap: Boolean,
    /** In the dock: kept from the dock's reading true until the stylus is active out of it. */
    val docked: Boolean,
    /** The tip in the aim pose's space, or null when the runtime could not locate it. */
    val tipInAim: MxInkPose?,
    /** The tip in the grip pose's space, or null when the runtime could not locate it. */
    val tipInGrip: MxInkPose?,
) {
    /** The runtime reports MX Ink in this hand, out of its dock. */
    val holdsStylus: Boolean get() = profile == MxInkProfile.MX_INK && !docked

    companion object {
        val NONE = MxInkHand(MxInkProfile.NONE, false, false, 0f, 0f, false, false, false, false, false, null, null)
    }
}

/** A snapshot of the layer's: both hands, and whether its own actions are synced each frame. */
data class MxInkReading(
    /** One more for each snapshot the layer has written since it started. */
    val sequence: Long,
    val ownActionsSynced: Boolean,
    val left: MxInkHand,
    val right: MxInkHand,
) {
    fun hand(hand: Hand): MxInkHand = hand.of(left, right)
}

/**
 * The snapshot's layout, snapshot_layout.h's constants by the same names (kTipInAim is TIP_IN_AIM); MxInkFilesTest
 * checks that the two agree. Each hand's block starts at [LEFT_HAND] or [RIGHT_HAND]; each pose's at [TIP_IN_AIM] or
 * [TIP_IN_GRIP] within it.
 */
object MxInkSnapshot {
    const val OWN_ACTIONS_SYNCED = 0
    const val LEFT_HAND = 1
    const val RIGHT_HAND = 27

    const val PROFILE = 0
    const val ANSWERED_AS_TOUCH = 1
    const val ACTIVE = 2
    const val TIP_FORCE = 3
    const val MIDDLE_FORCE = 4
    const val FRONT_CLICK = 5
    const val FRONT_DOUBLE_TAP = 6
    const val BACK_CLICK = 7
    const val BACK_DOUBLE_TAP = 8
    const val DOCKED = 9
    const val TIP_IN_AIM = 10
    const val TIP_IN_GRIP = 18
    const val HAND_LENGTH = 26

    const val POSE_VALID = 0
    const val POSE_X = 1
    const val POSE_Y = 2
    const val POSE_Z = 3
    const val POSE_QX = 4
    const val POSE_QY = 5
    const val POSE_QZ = 6
    const val POSE_QW = 7
    const val POSE_LENGTH = 8

    const val LENGTH = 53

    /** The snapshot in [values], numbered [sequence]; null when there are too few values to hold one. */
    fun parse(values: FloatArray, sequence: Long): MxInkReading? {
        if (values.size < LENGTH) return null
        return MxInkReading(
            sequence = sequence,
            ownActionsSynced = values[OWN_ACTIONS_SYNCED] != 0f,
            left = hand(values, LEFT_HAND),
            right = hand(values, RIGHT_HAND),
        )
    }

    private fun hand(v: FloatArray, at: Int) = MxInkHand(
        profile = MxInkProfile.of(v[at + PROFILE].toInt()),
        answeredAsTouch = v[at + ANSWERED_AS_TOUCH] != 0f,
        active = v[at + ACTIVE] != 0f,
        tipForce = v[at + TIP_FORCE],
        middleForce = v[at + MIDDLE_FORCE],
        frontClick = v[at + FRONT_CLICK] != 0f,
        frontDoubleTap = v[at + FRONT_DOUBLE_TAP] != 0f,
        backClick = v[at + BACK_CLICK] != 0f,
        backDoubleTap = v[at + BACK_DOUBLE_TAP] != 0f,
        docked = v[at + DOCKED] != 0f,
        tipInAim = pose(v, at + TIP_IN_AIM),
        tipInGrip = pose(v, at + TIP_IN_GRIP),
    )

    private fun pose(v: FloatArray, at: Int): MxInkPose? {
        if (v[at + POSE_VALID] == 0f) return null
        return MxInkPose(v[at + POSE_X], v[at + POSE_Y], v[at + POSE_Z], v[at + POSE_QX], v[at + POSE_QY], v[at + POSE_QZ], v[at + POSE_QW])
    }
}

/** What the app reads of the layer: [MxInkLayer] on a headset, a fake in the JVM tests. */
interface MxInkSource {
    /** The layer's state now. */
    val state: MxInkState

    /** The latest snapshot, or null before the layer has written one, or without the library. */
    fun read(): MxInkReading?
}

/**
 * The layer's library, loaded as Kotlin sees it. The OpenXR loader opens the same file by its bare name from the
 * layer's manifest, in the same namespace, so both reach one copy of it; if they ever did not, this copy reports
 * [MxInkState.NOT_NEGOTIATED] rather than an empty snapshot. An UnsatisfiedLinkError, on the JVM or anywhere, is "not
 * loaded", and nothing here throws.
 */
object MxInkLayer : MxInkSource {
    private val loaded: Boolean = try {
        System.loadLibrary("ci_mxink_layer")
        true
    } catch (e: UnsatisfiedLinkError) {
        false
    } catch (e: SecurityException) {
        false
    }

    /** Reused for every read, so a frame allocates only the reading itself. */
    private val buffer = FloatArray(MxInkSnapshot.LENGTH)

    override val state: MxInkState
        get() {
            if (!loaded) return MxInkState.NOT_LOADED
            return try {
                MxInkState.of(nativeState())
            } catch (e: UnsatisfiedLinkError) {
                MxInkState.NOT_LOADED
            }
        }

    @Synchronized
    override fun read(): MxInkReading? {
        if (!loaded) return null
        val sequence = try {
            nativeRead(buffer)
        } catch (e: UnsatisfiedLinkError) {
            return null
        }
        return if (sequence > 0) MxInkSnapshot.parse(buffer, sequence) else null
    }

    /** Copies the snapshot into [out] (at least [MxInkSnapshot.LENGTH] floats): its sequence number, 0 before the first, -1 for a short array. */
    @JvmStatic
    private external fun nativeRead(out: FloatArray): Long

    /** The layer's state, a kState… code. */
    @JvmStatic
    private external fun nativeState(): Int
}

/**
 * What the layer says of the stylus for the panel: whether it is [active], and in which hands it reports MX Ink out of
 * its dock. [NONE] whenever the layer is not active: Settings' Stylus row then decides alone.
 */
data class MxInkFinding(val active: Boolean, val left: Boolean, val right: Boolean) {
    /** A hand MX Ink was found in: [preferred] when it is one, else the right, then the left; null for none. */
    fun found(preferred: Hand?): Hand? = when {
        !active -> null
        preferred != null && preferred.of(left, right) -> preferred
        right -> Hand.RIGHT
        left -> Hand.LEFT
        else -> null
    }

    companion object {
        val NONE = MxInkFinding(active = false, left = false, right = false)

        fun of(state: MxInkState, reading: MxInkReading?): MxInkFinding {
            if (!state.active) return NONE
            return MxInkFinding(active = true, left = reading?.left?.holdsStylus == true, right = reading?.right?.holdsStylus == true)
        }
    }
}

/**
 * The layer's part of the `[stylus]` log line: its state, then each hand as the layer read it (the real profile, whether
 * Spatial SDK is told Touch for it, whether it is active, the forces, the front and back buttons as click/double tap,
 * docked, and the tip in the aim and grip spaces). States and poses only.
 */
fun mxInkLog(state: MxInkState, reading: MxInkReading?): String {
    val line = StringBuilder(" layer=").append(state.word)
    if (reading == null) return line.append(" mxInk=none").toString()
    line.append(" ownActions=").append(if (reading.ownActionsSynced) "synced" else "not-synced")
    for (hand in Hand.entries) {
        val h = reading.hand(hand)
        line.append(" mxInk.").append(hand.word).append('=')
        line.append(
            "(%s touch=%b active=%b tip=%.3f middle=%.3f front=%d/%d back=%d/%d docked=%b tipInAim=%s tipInGrip=%s)".format(
                Locale.US, h.profile.word, h.answeredAsTouch, h.active, h.tipForce, h.middleForce,
                if (h.frontClick) 1 else 0, if (h.frontDoubleTap) 1 else 0, if (h.backClick) 1 else 0, if (h.backDoubleTap) 1 else 0,
                h.docked, h.tipInAim ?: "none", h.tipInGrip ?: "none",
            ),
        )
    }
    return line.toString()
}
