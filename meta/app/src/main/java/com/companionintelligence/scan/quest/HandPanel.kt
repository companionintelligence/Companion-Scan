package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.pose.lerpPose
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.exp

/**
 * Where the control panel goes, as plain math, the way Companion Scan's Unity app places its hand panel
 * (companion-unity `HandPanelPlacement` and `HandPanelAnchor`): above the panel's hand (the left hand, or the right one
 * while a stylus is set for the left: PanelHands), its lower edge [LIFT] over the hand and its centre [OUTWARD] beyond
 * it, away from the head along the floor, turned to face the eyes in yaw and pitch and never rolled, so it reads level
 * however the wrist turns. The same numbers serve either hand. With no hand tracked it sits in front of the eyes.
 *
 * A panel's +Z points away from the viewer, as in [com.companionintelligence.scan.quest.pose.CoordinateConversions.yawFacing].
 */
object HandPanelPlacement {
    /**
     * The panel's lower edge above the hand's pose, in metres. Unity's `lift` is 0.07 over the palm (the grip pose);
     * at 0.07 over the Spatial SDK hand pose the owner found this panel too high (2026-12-05), so it sits lower.
     */
    const val LIFT = 0.02

    /**
     * How far beyond the hand the panel's centre sits, away from the head along the floor. Unity's is 0.08
     * (`HandPanelPlacement.DefaultOutward`: 0.02 towards the head until the owner asked on 2026-11-29 for the panel 0.10
     * farther from the body); this app's first build used the same 0.08, which the owner found too far from the hand
     * (2026-12-05).
     */
    const val OUTWARD = 0.03

    /** With no hand tracked: how far in front of the eyes, along the floor, and how far below them (Unity: 0.65 m, 0.2 m). */
    const val FRONT_DISTANCE = 0.65
    const val FRONT_DROP = 0.2

    /** Above [hand], for a panel [panelHeight] metres tall, facing [head]. */
    fun aboveHand(hand: Vec3, head: Vec3, panelHeight: Double): RigidPose {
        val flat = flatUnit(hand - head) ?: Vec3.ZERO
        val centre = hand + Vec3(0.0, LIFT + panelHeight / 2, 0.0) + flat * OUTWARD
        return RigidPose(centre, facing(centre, head))
    }

    /** In front of [head], along [headForward] on the floor, facing the head. */
    fun inFront(head: Vec3, headForward: Vec3): RigidPose {
        val flat = flatUnit(headForward) ?: Vec3.Z
        val centre = head + flat * FRONT_DISTANCE + Vec3(0.0, -FRONT_DROP, 0.0)
        return RigidPose(centre, facing(centre, head))
    }

    /**
     * The panel's rotation so its face is seen from [head]: +Z turned onto the direction from the head to the panel,
     * a yaw about Y after a pitch about X, with no roll. (A pitch of θ about X takes +Z to (0, −sin θ, cos θ) and the yaw
     * then turns that about Y, so θ = −asin of the direction's height.)
     */
    fun facing(panel: Vec3, head: Vec3): Quat {
        val away = panel - head
        val length = away.length()
        if (length < 1e-6) return Quat.IDENTITY
        val d = away * (1.0 / length)
        val yaw = Quat.fromAxisAngle(Vec3.Y, atan2(d.x, d.z))
        val pitch = Quat.fromAxisAngle(Vec3.X, -asin(d.y.coerceIn(-1.0, 1.0)))
        return (yaw * pitch).normalized()
    }

    private fun flatUnit(v: Vec3): Vec3? {
        val flat = Vec3(v.x, 0.0, v.z)
        val length = flat.length()
        return if (length > 1e-3) flat * (1.0 / length) else null
    }
}

/**
 * Moves the panel over its hand each frame, as Companion Scan's Unity `HandPanelAnchor` does. The panel's hand is the
 * left one, or the right one while a stylus is set for the left (PanelHands); the pressing hand is the other, with the
 * stylus when there is one:
 * - it follows the panel's hand smoothly ([FOLLOW_S]);
 * - while the pressing hand (or the stylus in it) is close to it ([REACH_M]) it holds still, since a panel that moves
 *   while it is reached for gets missed presses, unless its own hand moves away by more than [BREAK_HOLD_M];
 * - when the panel's hand has not been tracked for [LOST_GRACE_MS], it goes in front of the eyes once and stays there
 *   until the hand is back. A controller counts as the hand: the panel then hovers above that controller.
 *
 * Plain math, no Spatial SDK types: ImmersiveActivity reads the poses and writes [update]'s result to the panel.
 */
class HandPanelFollower(private val panelHeight: Double) {
    private var pose: RigidPose? = null
    private var lastTrackedMs = Long.MIN_VALUE / 2
    private var holdFrom: Vec3? = null
    private var inFront = false
    private var dock: Dock? = null

    private enum class Dock { QR, RECORDING, REVIEW, START }

    /** Where the panel is now (null before the first placement), for the position log. */
    val current: RigidPose? get() = pose

    /** Starts over: the next update places the panel afresh (after a recenter, say). */
    fun reset() {
        pose = null
        dock = null
        holdFrom = null
        inFront = false
    }

    /**
     * The panel's pose for this frame, or null to leave it where it is. [panelHand] is where the hand the panel floats
     * over is, and [pressingHand] where the hand that presses it is (the stylus, when one is set); each is null when that
     * hand is not tracked. [dtS] is the time since the last frame, in seconds.
     */
    fun update(nowMs: Long, dtS: Double, head: RigidPose, panelHand: Vec3?, pressingHand: Vec3?, pairing: Boolean = false,
        readingQr: Boolean = false, recording: Boolean = false, review: Boolean = false,
        startScreen: Boolean = false, interacting: Boolean = false,
    ): RigidPose? {
        // Keep the original hit target throughout down/move/up, including transitions between
        // hand tracking and a controller. Never pin a panel that is no longer being interacted with.
        if (interacting && pose != null) return null
        val forward = head.rotation.rotate(Vec3.Z)
        val hand = panelHand?.minus(head.position)
        // Controllers are often resting on a desk or hanging out of sight. Keep Stop accessible.
        val reachable = hand != null && hand.length() in 0.23..0.85 &&
            (hand + Vec3.Y * (panelHeight / 2 + HandPanelPlacement.LIFT)).let {
                it.dot(forward) > 0.83 * it.length()
            }
        val mode = when {
            readingQr -> Dock.QR
            review -> Dock.REVIEW
            recording && !reachable -> Dock.RECORDING
            startScreen && !recording -> Dock.START
            else -> null
        }
        if (mode != dock) {
            reset()
            dock = mode
        }
        val current = pose
        if (mode != null) {
            // Follow a tilted gaze as well as yaw. QR uses only the bottom strip, below the code.
            val right = head.rotation.rotate(Vec3.X)
            val up = head.rotation.rotate(Vec3.Y)
            val offset = when (mode) {
                Dock.QR -> forward * 0.67 - up * 0.23
                Dock.RECORDING -> forward * 0.65 - right * 0.24 - up * 0.21
                Dock.REVIEW, Dock.START -> forward * 0.62 - up * 0.11
            }
            val centre = head.position + offset
            val next = RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
            // Room decisions and Stop hold still for a pointing hand. Use a smaller dead zone
            // while reading a QR so the guidance strip cannot drift over a low screen.
            val tolerance = if (mode == Dock.QR) 0.065 else 0.22
            if (current != null && (current.position - centre).length() < tolerance) return null
            pose = next
            return next
        }
        // A resting controller can be on a desk or behind the wearer. Keep sign-in
        // steady below the sight line, recentering only after a substantial move.
        if (pairing) {
            val next = HandPanelPlacement.inFront(head.position, head.rotation.rotate(Vec3.Z))
            if (inFront && current != null && (next.position - current.position).length() < 0.38) return null
            holdFrom = null
            pose = next
            inFront = true
            return next
        }
        if (panelHand != null) {
            lastTrackedMs = nowMs
            inFront = false
            if (current != null && pressingHand != null && (pressingHand - current.position).length() < REACH_M) {
                val from = holdFrom ?: panelHand.also { holdFrom = it }
                if ((panelHand - from).length() < BREAK_HOLD_M) return null
            }
            holdFrom = null
            val target = HandPanelPlacement.aboveHand(panelHand, head.position, panelHeight)
            val next = if (current == null) target else lerpPose(current, target, follow(dtS))
            pose = next
            return next
        }
        holdFrom = null
        if (current != null && (inFront || nowMs - lastTrackedMs < LOST_GRACE_MS)) return null
        val next = HandPanelPlacement.inFront(head.position, head.rotation.rotate(Vec3.Z))
        pose = next
        inFront = true
        return next
    }

    private fun follow(dtS: Double) = if (dtS <= 0.0) 1.0 else 1.0 - exp(-dtS.coerceAtMost(0.1) / FOLLOW_S)

    companion object {
        /** Unity's `followTime`: how quickly the panel catches up with the hand, in seconds. */
        const val FOLLOW_S = 0.07

        /** The other hand this close to the panel's centre, in metres, holds it still (Unity holds on a fingertip
         * near it; this app reads the hand's pose, a little behind the fingertip, so the reach is larger). */
        const val REACH_M = 0.25

        /** Unity's `breakHold`: the panel's own hand moving this far ends a hold. */
        const val BREAK_HOLD_M = 0.2

        /** Unity's `lostGrace`: how long a lost hand is waited for before the panel goes in front. */
        const val LOST_GRACE_MS = 750L
    }
}
