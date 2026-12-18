package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.pose.lerpPose
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.exp

/** The local hand entity is the wrist proxy for both tracked hands and controllers.
 * Offset the panel towards the forearm. Keep text level regardless of wrist roll.
 * Local +Z points away from the viewer, as in CoordinateConversions.yawFacing.
 */
object HandPanelPlacement {
    const val LIFT = 0.02
    const val TOWARD_WRIST = 0.035

    /** With no hand tracked: how far in front of the eyes, along the floor, and how far below them (Unity: 0.65 m, 0.2 m). */
    const val FRONT_DISTANCE = 0.65
    const val FRONT_DROP = 0.2

    /** Above [hand], for a panel [panelHeight] metres tall, facing [head]. */
    fun aboveHand(hand: Vec3, head: Vec3, panelHeight: Double): RigidPose {
        val flat = flatUnit(hand - head) ?: Vec3.ZERO
        val centre = hand + Vec3(0.0, LIFT + panelHeight / 2, 0.0) - flat * TOWARD_WRIST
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

/** The wrist holds the panel. The opposite hand operates it. A briefly occluded wrist
 * keeps its last location. A sustained loss, resting controller or turn away moves the
 * controls into reach, on the chosen side for capture and box editing.
 */
class HandPanelFollower(private val panelHeight: Double) {
    private var pose: RigidPose? = null
    private var lastTrackedMs = 0L
    private var holdFrom: Vec3? = null
    private var dock: Dock? = null

    private enum class Dock { WRIST, QR, RECORDING, REVIEW, START, PAIR, FRONT }

    val current: RigidPose? get() = pose

    fun reset() {
        pose = null
        dock = null
        holdFrom = null
    }

    fun update(
        nowMs: Long, dtS: Double, head: RigidPose, panelHand: Vec3?, pressingHand: Vec3?,
        pairing: Boolean = false, readingQr: Boolean = false, recording: Boolean = false,
        review: Boolean = false, startScreen: Boolean = false, interacting: Boolean = false,
        wrist: Hand = Hand.LEFT, editing: Boolean = false,
    ): RigidPose? {
        val current = pose
        // Preserve the hit target through down/move/up, including a page transition.
        if (interacting && current != null) return null
        val forward = head.rotation.rotate(Vec3.Z)
        val right = head.rotation.rotate(Vec3.X)
        val up = head.rotation.rotate(Vec3.Y)
        val side = wrist.of(-1.0, 1.0)
        val modal = when {
            readingQr -> Dock.QR
            pairing -> Dock.PAIR
            review -> Dock.REVIEW
            else -> null
        }

        fun visible(centre: Vec3): Boolean {
            val v = centre - head.position
            val distance = v.length()
            return distance in 0.20..0.90 && v.dot(forward) > 0.61 * distance
        }

        if (modal == null && panelHand != null && (panelHand - head.position).length() in 0.23..0.85) {
            var target = HandPanelPlacement.aboveHand(panelHand, head.position, panelHeight)
            if (visible(target.position)) {
                lastTrackedMs = nowMs
                val attached = dock == Dock.WRIST
                dock = Dock.WRIST
                if (editing) {
                    // Leave the central gaze ray clear to select the box. The panel's
                    // half diagonal is ~16 cm. Only offset a wrist across the sightline.
                    val delta = target.position - head.position
                    val x = delta.dot(right)
                    if (kotlin.math.abs(x) < 0.18 && kotlin.math.abs(delta.dot(up)) < 0.18) {
                        val centre = target.position + right * (side * 0.18 - x)
                        target = RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
                    }
                }
                if (attached && current != null) {
                    if (pressingHand != null && (pressingHand - current.position).length() < REACH_M) {
                        val from = holdFrom ?: panelHand.also { holdFrom = it }
                        if ((panelHand - from).length() < BREAK_HOLD_M) return null
                    }
                    if (editing && (current.position - target.position).length() < 0.03) return null
                }
                holdFrom = null
                val next = if (!attached || current == null) target else lerpPose(current, target, follow(dtS))
                pose = next
                return next
            }
        }

        if (modal == null && dock == Dock.WRIST && current != null &&
            nowMs - lastTrackedMs < LOST_GRACE_MS && visible(current.position)
        ) return null

        val mode = modal ?: when {
            recording || editing -> Dock.RECORDING
            startScreen -> Dock.START
            else -> Dock.FRONT
        }
        val next = when (mode) {
            Dock.PAIR, Dock.FRONT -> HandPanelPlacement.inFront(head.position, forward)
            else -> {
                val offset = when (mode) {
                    Dock.QR -> forward * 0.67 - up * 0.23
                    Dock.RECORDING -> forward * 0.65 + right * (side * 0.24) - up * 0.21
                    else -> forward * 0.62 - up * 0.11
                }
                val centre = head.position + offset
                RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
            }
        }
        val tolerance = when (mode) {
            Dock.QR -> 0.065
            Dock.PAIR -> 0.38
            else -> 0.22
        }
        if (mode == dock && current != null && (current.position - next.position).length() < tolerance) return null
        holdFrom = null
        dock = mode
        pose = next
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
