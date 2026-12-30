package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.pose.angleBetween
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

/** The opposite hand operates the wrist menu. During a scan, a resting or missing
 * wrist leaves the menu parked within reach. Only moving away from it or turning
 * past it brings the menu back to the chosen side.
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
    private var lastHeading: Vec3? = null

    private enum class Dock { WRIST, PINNED, QR, RECORDING, REVIEW, START, PAIR, FRONT }

    val current: RigidPose? get() = pose
    /** Only the wrist dock needs protection against a poke from its own hand. */
    val onWrist: Boolean get() = dock == Dock.WRIST

    /** A pin belongs to this tracking frame and can be recovered by stepping away. */
    fun canKeepPin(head: RigidPose): Boolean {
        val pinned = pose ?: return false
        return (pinned.position - head.position).length() <= 1.25
    }

    fun reset() {
        pose = null
        lastHeading = null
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
        wrist: Hand = Hand.LEFT, editing: Boolean = false, pinned: Boolean = false,
    ): RigidPose? {
        val current = pose
        if (!head.isFinite() || head.rotation.norm() !in .5..1.5) return null
        // Preserve the hit target through down/move/up, including a page transition.
        if (interacting && current != null) return null
        // Hold the exact STAGE transform that was touched, including rotation.
        // Neither hand owns a detached target. QR must still clear the camera.
        if (pinned && current != null && !readingQr) {
            dock = Dock.PINNED
            return null
        }
        if (dock == Dock.PINNED) changeWrist()
        val rotation = head.rotation.normalized()
        val forward = rotation.rotate(Vec3.Z)
        val right = rotation.rotate(Vec3.X)
        val up = rotation.rotate(Vec3.Y)
        val side = wrist.of(-1.0, 1.0)
        // Pitch must not turn a resting controller into a raised hand. Near a
        // vertical gaze, even a tiny pitch change can reverse projected yaw.
        val flat = Vec3(forward.x, 0.0, forward.z)
        val heading = if (flat.length() > .2) (flat * (1.0 / flat.length())).also { lastHeading = it }
            else lastHeading ?: Vec3.Z
        val lateral = Vec3.Y.cross(heading)
        val modal = when {
            readingQr -> Dock.QR
            pairing -> Dock.PAIR
            review -> Dock.REVIEW
            else -> null
        }

        // Keep a wider range once mounted, so noisy height and range at the edge
        // cannot repeatedly switch the menu between wrist and standby.
        fun inReach(centre: Vec3, mounted: Boolean): Boolean {
            val v = centre - head.position
            val distance = v.length()
            return if (mounted) distance in .17..1.00 && v.y >= -.54 && v.dot(heading) > .33 * distance
            else distance in .20..0.90 && v.y >= -.47 && v.dot(heading) > .40 * distance
        }

        // Detached recording controls stay world-fixed until the wearer leaves
        // comfortable reach. Looking down at a floor mark is not a turn away.
        fun parked(centre: Vec3): Boolean {
            val v = centre - head.position
            return v.length() in .26..0.60 && v.y in -.40..0.17 && v.dot(heading) > .46 * v.length()
        }

        fun safe(centre: Vec3): Boolean {
            val v = centre - head.position
            val distance = v.length()
            return distance in .17..1.05 && v.dot(forward) > .46 * distance
        }

        // Leave the centre clear at every pitch during sync and box editing.
        // Measuring against eye up used to move the menu in and out of the ray
        // when the wearer looked from the floor to the menu without moving a hand.
        fun sideOffset(centre: Vec3) = (centre - head.position).dot(lateral) * side
        fun blocksEdit(centre: Vec3) = editing && sideOffset(centre) < .16

        val mounted = dock == Dock.WRIST
        val wristRange = if (mounted) .20..0.92 else .23..0.85
        val wristPose = if (modal == null && panelHand != null && (panelHand - head.position).length() in wristRange) {
            HandPanelPlacement.aboveHand(panelHand, head.position, panelHeight).takeIf { inReach(it.position, mounted) }
        } else null
        // One isolated hand sample after a long loss must not pull a steady menu
        // back to the wrist. First placement and brief occlusions need no delay.
        val acquire = wristPose != null && current != null && dock != Dock.WRIST
        if (!acquire) acquiringMs = null
        else {
            if (acquiringMs == null || nowMs - lastCandidateMs !in 0L..120L) acquiringMs = nowMs
            lastCandidateMs = nowMs
        }
        val keep = current != null && !blocksEdit(current.position) &&
            (safe(current.position) || (mounted && inReach(current.position, true)) ||
                (dock == Dock.RECORDING && parked(current.position)))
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
            fun near(hand: Vec3?, margin: Double): Boolean {
                val delta = (hand ?: return false) - current.position
                return delta.length() < REACH_M &&
                    (detached == Dock.REVIEW || delta.dot(panelUp) >= -panelHeight / 2 - margin)
            }
            // The natural position of the panel wrist is just below the
            // bottom edge. Do not mistake that pose for an endless reach.
            val returning = wristPose != null && (wristPose.position - current.position).length() < .05
            if ((!gliding && !returning && near(panelHand, .005)) || near(pressingHand, .055)) detachedReachMs = nowMs
            if (detachedReachMs?.let { nowMs - it in 0L..120L } == true) {
                acquiringMs = null
                return null
            }
        }
        detachedReachMs = null
        val attached = wristPose != null && (acquiringMs?.let { nowMs - it >= ACQUIRE_MS } ?: true)
        // Hold the old pose while reacquiring instead of making a 90 ms detour
        // via the head-relative standby point when a review closes.
        if (acquire && !attached && keep) return null
        if (!attached && modal == null && dock == Dock.WRIST && keep &&
            nowMs - lastTrackedMs in 0L until LOST_GRACE_MS
        ) return null
        val mode = if (attached) Dock.WRIST else detached
        if (mode == Dock.RECORDING && current != null && (mounted || dock == mode && !gliding) &&
            parked(current.position) && !blocksEdit(current.position)) {
            // End self-poke suppression after the tracking grace period. The
            // now detached surface can be touched by either hand, in place.
            dock = mode
            gliding = false
            holdFrom = null
            return null
        }
        val target = when (mode) {
            Dock.WRIST -> {
                val tracked = requireNotNull(wristPose)
                lastTrackedMs = nowMs
                val offset = sideOffset(tracked.position)
                val goal = if (editing && offset < .18) {
                    val centre = tracked.position + lateral * (side * (.18 - offset))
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
            Dock.PAIR, Dock.FRONT -> HandPanelPlacement.inFront(head.position, heading)
            else -> {
                val offset = when (mode) {
                    Dock.QR -> forward * 0.67 - up * 0.23
                    Dock.RECORDING -> heading * .51 + lateral * (side * .24) - Vec3.Y * .105
                    Dock.REVIEW -> forward * HandPanelPlacement.FRONT_DISTANCE - up * .06
                    else -> forward * HandPanelPlacement.FRONT_DISTANCE + right * (side * .14) - up * .08
                }
                val centre = head.position + offset
                RigidPose(centre, HandPanelPlacement.facing(centre, head.position))
            }
        }
        holdFrom = null
        val changed = mode != dock
        // The transparent QR reader alone must clear the camera's centre in
        // the first frame. Leaving it follows the same path as other pages.
        val next = if (current == null || mode == Dock.QR) {
            if (!changed && current != null && (current.position - target.position).length() < .065) return null
            gliding = false
            target
        } else {
            if (!dtS.isFinite() || dtS <= 0.0) return null
            val distance = (current.position - target.position).length()
            if (!changed && !gliding && modal != null && keep && (current.position - head.position).length() <= .60 &&
                distance < (if (mode == Dock.PAIR) .38 else .22)) return null
            val quiet = when {
                mode == Dock.WRIST && editing && !gliding -> .03
                mode == Dock.WRIST && !gliding -> .012
                mode == Dock.WRIST -> .004
                gliding -> .006
                else -> .055
            }
            // Ignore small hand tremors. Once standby starts moving, let it
            // settle close to its destination instead of stopping at the edge.
            val coarse = editing || !gliding
            val aligned = abs(current.rotation.dot(target.rotation)) >= if (coarse) .999 else .99995
            if (!changed && distance < quiet && aligned) {
                gliding = false
                return null
            }
            gliding = distance > .001 || !aligned
            approach(current, target, head.position, dtS)
        }
        dock = mode
        pose = next
        return next
    }

    private fun follow(dtS: Double) = 1.0 - exp(-dtS.coerceAtMost(.04) / FOLLOW_S)

    /** Limit even the first frame after an occlusion or page change. For a big
     * turn, rotate around the wearer before closing the remaining distance.
     * A straight chord between opposite docks could cross the user's face. */
    private fun approach(from: RigidPose, to: RigidPose, head: Vec3, dtS: Double): RigidPose {
        val dt = dtS.coerceAtMost(.03)
        val v = from.position - head
        val goal = to.position - head
        val dot = v.x * goal.x + v.z * goal.z
        if (dot < 0) {
            val yaw = atan2(v.z * goal.x - v.x * goal.z, dot)
            val step = (yaw * follow(dtS)).coerceIn(-7 * dt, 7 * dt)
            val turn = Quat.fromAxisAngle(Vec3.Y, step)
            return RigidPose(head + turn.rotate(v), (turn * from.rotation).normalized())
        }
        val distance = (from.position - to.position).length()
        val angle = angleBetween(from.rotation, to.rotation)
        val fraction = minOf(follow(dtS), 4 * dt / distance.coerceAtLeast(.001), 9 * dt / angle.coerceAtLeast(.001))
        return lerpPose(from, to, fraction)
    }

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
