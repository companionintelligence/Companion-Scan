package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.pose.lerpPose
import kotlin.math.abs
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

    /** Standby controls sit close enough to reach without a controller ray. */
    const val FRONT_DISTANCE = 0.52
    const val FRONT_DROP = 0.10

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
    private var acquiringMs: Long? = null
    private var lastCandidateMs = 0L
    private var holdFrom: Vec3? = null
    private var lastReachMs = 0L
    private var detachedReachMs: Long? = null
    private var dock: Dock? = null
    private var gliding = false
    private var changingWrist = false

    private enum class Dock { WRIST, QR, RECORDING, REVIEW, START, PAIR, FRONT }

    val current: RigidPose? get() = pose
    /** Only the wrist dock needs protection against a poke from its own hand. */
    val onWrist: Boolean get() = dock == Dock.WRIST

    fun reset() {
        pose = null
        changeWrist()
    }

    /** Leave the visible pose alone while a new wrist is being acquired. */
    fun changeWrist() {
        changingWrist = pose != null
        dock = null
        detachedReachMs = null
        holdFrom = null
        acquiringMs = null
        gliding = false
    }

    fun update(
        nowMs: Long, dtS: Double, head: RigidPose, panelHand: Vec3?, pressingHand: Vec3?,
        pairing: Boolean = false, readingQr: Boolean = false, recording: Boolean = false,
        review: Boolean = false, startScreen: Boolean = false, interacting: Boolean = false,
        wrist: Hand = Hand.LEFT, editing: Boolean = false,
    ): RigidPose? {
        val current = pose
        if (!head.isFinite() || head.rotation.norm() !in .5..1.5) return null
        // Preserve the hit target through down/move/up, including a page transition.
        if (interacting && current != null) return null
        val rotation = head.rotation.normalized()
        val forward = rotation.rotate(Vec3.Z)
        val right = rotation.rotate(Vec3.X)
        val up = rotation.rotate(Vec3.Y)
        val side = wrist.of(-1.0, 1.0)
        val modal = when {
            readingQr -> Dock.QR
            pairing -> Dock.PAIR
            review -> Dock.REVIEW
            else -> null
        }

        fun inReach(centre: Vec3): Boolean {
            val v = centre - head.position
            val distance = v.length()
            return distance in 0.20..0.90 && v.dot(forward) > 0.61 * distance
        }

        // A wider exit cone prevents toggling between wrist and standby at the
        // edge of the view. Never animate from behind or through the wearer.
        fun safe(centre: Vec3): Boolean {
            val v = centre - head.position
            val distance = v.length()
            return distance in .17..1.05 && v.dot(forward) > .46 * distance
        }

        fun blocksEdit(centre: Vec3): Boolean {
            if (!editing) return false
            val delta = centre - head.position
            return abs(delta.dot(right)) < .179 && abs(delta.dot(up)) < .179
        }

        val wristPose = if (modal == null && panelHand != null && (panelHand - head.position).length() in 0.23..0.85) {
            HandPanelPlacement.aboveHand(panelHand, head.position, panelHeight).takeIf { inReach(it.position) }
        } else null
        // One isolated hand sample after a long loss must not pull a steady menu
        // back to the wrist. First placement and brief occlusions need no delay.
        val acquire = wristPose != null && current != null && dock != Dock.WRIST
        if (!acquire) acquiringMs = null
        else {
            if (acquiringMs == null || nowMs - lastCandidateMs !in 0L..120L) acquiringMs = nowMs
            lastCandidateMs = nowMs
        }
        val keep = current != null && safe(current.position) && !blocksEdit(current.position)
        val detached = modal ?: when {
            recording || editing -> Dock.RECORDING
            startScreen -> Dock.START
            else -> Dock.FRONT
        }
        // A returning hand may be reaching for the button it can already see.
        // Keep the target still and restart wrist acquisition only after both
        // hands clear it. Lowering a hand below the panel deliberately redocks it.
        if (keep && dock == detached && detached != Dock.QR) {
            val panelUp = current.rotation.rotate(Vec3.Y)
            fun near(hand: Vec3?): Boolean {
                val delta = (hand ?: return false) - current.position
                return delta.length() < REACH_M &&
                    (detached == Dock.REVIEW || delta.dot(panelUp) >= -panelHeight / 2 - .055)
            }
            if (near(panelHand) || near(pressingHand)) detachedReachMs = nowMs
            if (detachedReachMs?.let { nowMs - it in 0L..120L } == true) {
                acquiringMs = null
                return null
            }
        }
        detachedReachMs = null
        val attached = wristPose != null && (acquiringMs?.let { nowMs - it >= ACQUIRE_MS } ?: true)
        if (changingWrist && acquire && !attached && keep) return null
        if (!attached && modal == null && dock == Dock.WRIST && keep &&
            nowMs - lastTrackedMs in 0L until LOST_GRACE_MS
        ) return null
        val mode = if (attached) Dock.WRIST else detached
        val target = when (mode) {
            Dock.WRIST -> {
                val tracked = requireNotNull(wristPose)
                lastTrackedMs = nowMs
                val goal = if (blocksEdit(tracked.position)) {
                    val x = (tracked.position - head.position).dot(right)
                    val centre = tracked.position + right * (side * .18 - x)
                    RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
                } else tracked
                // After a hand swap the operating hand is still under the old
                // panel. It must not pin the menu there on the very next tick.
                if (changingWrist && current != null && (current.position - goal.position).length() < .03) {
                    changingWrist = false
                }
                if (!changingWrist && dock == Dock.WRIST && current != null && keep) {
                    val near = pressingHand != null && (pressingHand - current.position).length() < REACH_M
                    if (near) lastReachMs = nowMs
                    if (near || (pressingHand == null && holdFrom != null && nowMs - lastReachMs in 0L..120L)) {
                        val hand = requireNotNull(panelHand)
                        val from = holdFrom ?: hand.also { holdFrom = it }
                        if ((hand - from).length() < BREAK_HOLD_M) return null
                    }
                }
                goal
            }
            Dock.PAIR, Dock.FRONT -> HandPanelPlacement.inFront(head.position, forward)
            else -> {
                val offset = when (mode) {
                    Dock.QR -> forward * 0.67 - up * 0.23
                    Dock.RECORDING -> forward * .51 + right * (side * .24) - up * .105
                    Dock.REVIEW -> forward * HandPanelPlacement.FRONT_DISTANCE - up * .06
                    else -> forward * HandPanelPlacement.FRONT_DISTANCE - up * .08
                }
                val centre = head.position + offset
                RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
            }
        }
        holdFrom = null
        val changed = mode != dock
        val next = if (current == null || !keep || modal != null) {
            // QR must clear the optical centre immediately. Leave modal buttons
            // fixed while the person reads or confirms a sharing decision.
            val tolerance = when (mode) {
                Dock.QR -> .065
                Dock.PAIR -> .38
                else -> .22
            }
            if (!changed && modal != null && current != null && (current.position - target.position).length() < tolerance) {
                // Small head movements stay quiet. If the wearer steps back, bring
                // the review within touching distance again once both hands clear.
                if (mode == Dock.QR || (current.position - head.position).length() <= .60) return null
            }
            gliding = false
            target
        } else {
            if (!dtS.isFinite() || dtS <= 0.0) return null
            val distance = (current.position - target.position).length()
            val quiet = when {
                mode == Dock.WRIST && editing -> .03
                mode == Dock.WRIST -> .004
                gliding -> .006
                else -> .055
            }
            // Ignore small hand tremors. Once standby starts moving, let it
            // settle close to its destination instead of stopping at the edge.
            val coarse = editing || (mode != Dock.WRIST && !gliding)
            val aligned = abs(current.rotation.dot(target.rotation)) >= if (coarse) .999 else .99995
            if (!changed && distance < quiet && aligned) {
                gliding = false
                return null
            }
            gliding = true
            val smooth = lerpPose(current, target, follow(dtS))
            if (safe(smooth.position) && !blocksEdit(smooth.position)) smooth else target
        }
        dock = mode
        pose = next
        return next
    }

    private fun follow(dtS: Double) = 1.0 - exp(-dtS.coerceAtMost(.04) / FOLLOW_S)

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
        private const val ACQUIRE_MS = 90L
    }
}
