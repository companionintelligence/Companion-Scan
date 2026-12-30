package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.pose.angleBetween
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.exp

class HandPanelTest {
    private val eps = 1e-9
    private val panelHeight = ImmersiveActivity.PANEL_HEIGHT_M
    private val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.IDENTITY) // looking along +Z
    private val hand = Vec3(-0.2, 1.1, 0.4)

    /** A .01 s frame must never take an entire dock transition, even when the
     * old menu is outside the new view. Check position and orientation. */
    private fun glide(follower: HandPanelFollower, ticks: LongProgression, update: (Long) -> Unit): RigidPose {
        var before = follower.current!!
        for (t in ticks) {
            update(t)
            val next = follower.current!!
            assertTrue("position at $t ms", (next.position - before.position).length() < .05)
            assertTrue("rotation at $t ms", angleBetween(next.rotation, before.rotation) < .10)
            before = next
        }
        return before
    }

    @Test fun pinKeepsTheTouchedPoseUntilReleasedThenAcquiresTheOtherWrist() {
        val follower = HandPanelFollower(panelHeight)
        val left = Vec3(-.21, 1.27, .44)
        val right = Vec3(.20, 1.28, .41)
        val initial = follower.update(0, .01, head, left, null, recording = true)!!
        val turned = head.copy(position = head.position + Vec3.X * .2, rotation = Quat.fromAxisAngle(Vec3.Y, .7))
        for (t in 10L..900L step 10) {
            assertNull(follower.update(t, .01, turned, null, right, recording = true, pinned = true))
            assertEquals(initial, follower.current)
            assertFalse(follower.onWrist)
        }
        assertTrue(follower.canKeepPin(turned))
        assertFalse(follower.canKeepPin(head.copy(position = head.position + Vec3.X * 2.0)))
        val docked = glide(follower, 910L..1710L step 10) {
            follower.update(it, .01, head, right, left, recording = true, wrist = Hand.RIGHT)
        }
        assertTrue(follower.onWrist)
        assertTrue((docked.position - HandPanelPlacement.aboveHand(right, head.position, panelHeight).position).length() < .005)
        follower.reset()
        assertFalse(follower.canKeepPin(head))
    }

    @Test fun raisedLeftWristStaysMountedWhileScanningTheCeilingAndFloor() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.25, 1.28, .4)
        val initial = follower.update(0, .01, head, wrist, null, startScreen = true)
        assertEquals(HandPanelPlacement.aboveHand(wrist, head.position, panelHeight), initial)
        for (pitch in listOf(-1.20, 1.35)) {
            val eye = head.copy(rotation = Quat.fromAxisAngle(Vec3.X, pitch))
            follower.update(1500, .01, eye, wrist, null, recording = true)
            assertEquals(initial, follower.current)
            assertTrue(follower.onWrist)
        }
    }

    @Test fun fallbackReturnsToPreferredWristHeldJustBelowThePanel() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(panelHeight)
            val fallback = follower.update(0, .01, head, null, null, startScreen = true, wrist = side)!!
            assertTrue(fallback.position.x * side.of(-1, 1) > .10)
            val wrist = fallback.position + fallback.rotation.rotate(Vec3(0.0, -panelHeight / 2 - HandPanelPlacement.LIFT, -.05))
            for (t in 10L..600L step 10) {
                follower.update(t, .01, head, wrist, null, startScreen = true, wrist = side)
            }
            assertTrue(follower.onWrist)
            val expected = HandPanelPlacement.aboveHand(wrist, head.position, panelHeight)
            assertTrue((expected.position - follower.current!!.position).length() < .005)
        }
    }

    @Test fun detachedStartAndRecordingAllowEitherHandToReachBeforeReacquiringTheWrist() {
        for (side in Hand.entries) for (recording in listOf(false, true)) for (usingWrist in listOf(false, true)) {
            val follower = HandPanelFollower(panelHeight)
            fun tick(t: Long, eye: RigidPose, wrist: Vec3?, other: Vec3?) =
                follower.update(t, .01, eye, wrist, other, startScreen = true, recording = recording, wrist = side)
            val placed = tick(0, head, null, null)!!
            assertFalse(follower.onWrist)
            val halfWidth = ImmersiveActivity.PANEL_WIDTH_M / 2
            for (x in listOf(-halfWidth, halfWidth)) for (y in listOf(-panelHeight / 2, panelHeight / 2)) {
                val corner = placed.position + placed.rotation.rotate(Vec3(x, y, 0.0))
                assertTrue("all four corners in reach", (corner - head.position).length() < .60)
            }
            // Approaching the bottom-left key used to pull the panel onto the reaching wrist.
            val near = placed.position + placed.rotation.rotate(Vec3(-.08, -.08, -.11))
            val shifted = head.copy(position = head.position + Vec3.X * .07)
            for (t in 10L..400L step 10) {
                assertNull(tick(t, shifted, if (usingWrist) near else null, if (usingWrist) null else near))
                assertFalse(follower.onWrist)
            }
            assertNull(tick(510, shifted, null, null)) // brief occlusion while touching
            assertEquals(placed, follower.current)
            val lowered = Vec3(side.of(-.22, .22), 1.28, .43)
            tick(530, head, lowered, null)
            assertFalse(follower.onWrist)
            for (t in 540L..1000L step 10) tick(t, head, lowered, null)
            assertTrue(follower.onWrist)
            assertTrue((HandPanelPlacement.aboveHand(lowered, head.position, panelHeight).position -
                follower.current!!.position).length() < .005)
        }
    }

    @Test fun frontAndPairingStayDetachedDuringAReachAndReleaseOnPageChange() {
        val follower = HandPanelFollower(panelHeight)
        val front = follower.update(0, .01, head, null, null)!!
        val reach = front.position - Vec3.Z * .12
        val leaned = head.copy(position = head.position - Vec3.Z * .13)
        assertNull(follower.update(10, .01, leaned, reach, null))
        assertFalse(follower.onWrist)
        val pair = follower.update(20, .01, head, reach, null, pairing = true)!!
        assertNull(follower.update(30, .01, leaned, reach, null, pairing = true))
        assertEquals(pair, follower.current)
        assertFalse(follower.onWrist)
        val closer = glide(follower, 160L..520L step 10) {
            follower.update(it, .01, leaned, null, null, pairing = true)
        }
        assertTrue((closer.position - leaned.position).length() < .60)
        follower.reset()
        assertFalse(follower.onWrist)
    }

    @Test fun detachedReviewIsWithinReachAndDoesNotMoveAsEitherHandApproaches() {
        for (useWristHand in listOf(false, true)) {
            val follower = HandPanelFollower(panelHeight)
            follower.update(0, .01, head, hand, null, startScreen = true)
            val placed = glide(follower, 10L..500L step 10) {
                follower.update(it, .01, head, hand, null, review = true)
            }
            assertEquals(0.0, placed.position.x, .006)
            assertEquals(head.position.y - .06, placed.position.y, .006)
            assertEquals(.52, placed.position.z, .006)
            // The bottom-right action stays close enough to tap.
            val action = placed.position + placed.rotation.rotate(Vec3(.077, -.082, 0.0))
            assertTrue((action - head.position).length() < .55)
            val jitter = head.copy(position = head.position + Vec3(.01, .01, .02))
            assertNull(follower.update(520, .01, jitter, null, null, review = true))
            val back = head.copy(position = head.position - Vec3.Z * .13)
            val near = action - Vec3.Z * .10
            assertNull(follower.update(530, .01, back,
                if (useWristHand) near else null, if (useWristHand) null else near, review = true))
            assertNull(follower.update(640, .01, back, null, null, review = true))
            assertEquals(placed, follower.current)
            val closer = glide(follower, 660L..1000L step 10) {
                follower.update(it, .01, back, null, null, review = true)
            }
            assertEquals(back.position.z + .52, closer.position.z, .006)
        }
    }

    @Test fun detachedReviewReappearsAfterTurningAwayAndReleasesItsHoldWhenRecordingStarts() {
        val follower = HandPanelFollower(panelHeight)
        val placed = follower.update(0, .01, head, hand, null, review = true)!!
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
        val next = glide(follower, 10L..650L step 10) {
            follower.update(it, .01, turned, placed.position, null, review = true)
        }
        assertEquals(.52, (next.position - turned.position).dot(turned.rotation.rotate(Vec3.Z)), .006)
        assertNull(follower.update(660, .01, turned, null, next.position, review = true))
        assertNotNull(follower.update(670, .01, turned, null, null, recording = true))
    }

    @Test fun startAndStopStayOnEitherWristAndDoNotMoveUnderAPress() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(panelHeight)
            val wrist = Vec3(side.of(-.22, .22), 1.3, .43)
            val placed = follower.update(0, .01, head, wrist, null, startScreen = true, wrist = side)!!
            assertEquals(HandPanelPlacement.aboveHand(wrist, head.position, panelHeight), placed)
            assertEquals(.02, placed.position.y - panelHeight / 2 - wrist.y, eps)
            assertEquals(.035, (placed.position - wrist - Vec3.Y * (placed.position.y - wrist.y)).length(), eps)
            assertTrue(placed.position.z < wrist.z)
            val shifted = wrist + Vec3(.05, 0.0, .04)
            assertNull(follower.update(10, .01, head, shifted, null, recording = true, interacting = true, wrist = side))
            assertEquals(placed, follower.current)
            val stopped = follower.update(20, .01, head, shifted, null, recording = true, wrist = side)!!
            assertTrue(stopped.position.x > placed.position.x)
            assertTrue(stopped.position.x < shifted.x + .04)
        }
    }

    @Test fun fallbackAfterOcclusionMirrorsAndRecoversOnEitherSide() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(panelHeight)
            val wrist = Vec3(side.of(-.22, .22), 1.3, .43)
            val placed = follower.update(0, 0.0, head, wrist, null, recording = true, wrist = side)!!
            assertNull(follower.update(180, .01, head, null, null, recording = true, wrist = side))
            assertEquals(placed, follower.current)
            assertNull(follower.update(800, .01, head, null, null, recording = true, wrist = side))
            assertFalse("either hand can reach the parked menu after grace", follower.onWrist)
            for (t in 810L..1200L step 10) follower.update(t, .01, head, null, null, recording = true, wrist = side)
            val standby = follower.current!!
            assertEquals("parked above the last reachable wrist position", placed, standby)
            assertNull(follower.update(1210, .01, head, wrist, null, recording = true, wrist = side))
            assertEquals(standby, follower.current)
            for (t in 1220L..1700L step 10) follower.update(t, .01, head, wrist, null, recording = true, wrist = side)
            val restored = follower.current!!
            assertTrue(follower.onWrist)
            assertTrue((placed.position - restored.position).length() < .004)
            assertTrue(angleBetween(placed.rotation, restored.rotation) < .02)
            val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
            val visible = glide(follower, 1710L..2450L step 10) {
                follower.update(it, .01, turned, wrist, null, recording = true, wrist = side)
            }
            assertTrue((visible.position - head.position).dot(turned.rotation.rotate(Vec3.Z)) > .5)
        }
    }

    @Test fun restingControllerDoesNotMountWhenLookingDownAtIt() {
        val follower = HandPanelFollower(panelHeight)
        val resting = Vec3(-.17, .89, .26)
        val placed = follower.update(0, 0.0, head, resting, null, recording = true)
        for (t in 10L..3000L step 10) {
            val pitch = if (t % 1000L < 500L) 1.18 else 0.0
            val eye = head.copy(rotation = Quat.fromAxisAngle(Vec3.X, pitch))
            assertNull(follower.update(t, .01, eye, resting, null, recording = true))
            assertFalse(follower.onWrist)
            assertEquals(placed, follower.current)
        }
    }

    @Test fun scanningIgnoresTremorAtTheHeightCutoffButFollowsDeliberateMotion() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.19, 1.008, .38)
        val placed = follower.update(0, .01, head, wrist, null, recording = true)!!
        assertTrue(follower.onWrist)
        for (t in 10L..2000L step 10) {
            val jitter = if (t % 100L < 50L) .009 else -.009
            assertNull(follower.update(t, .01, head, wrist + Vec3.Y * jitter, null, recording = true))
            assertTrue(follower.onWrist)
            assertEquals(placed, follower.current)
        }
        val lifted = wrist + Vec3.Y * .13
        val moved = glide(follower, 2010L..2500L step 10) {
            follower.update(it, .01, head, lifted, null, recording = true)
        }
        assertEquals(placed.position.y + .13, moved.position.y, .004)
    }

    @Test fun parkedRecordingMenuIgnoresGazeButReturnsWithinReachAfterWalkingAway() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.22, 1.30, .43)
        val placed = follower.update(0, .01, head, wrist, null, recording = true)!!
        for (t in 10L..2000L step 10) {
            val pitch = if (t % 1000L < 500L) 1.50 else -.97
            val yaw = if (t % 400L < 200L) -.23 else .23
            val eye = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, yaw) * Quat.fromAxisAngle(Vec3.X, pitch))
            assertNull(follower.update(t, .01, eye, null, null, recording = true))
            assertEquals(placed, follower.current)
        }
        assertFalse(follower.onWrist)
        val back = head.copy(position = head.position - Vec3.Z * .33)
        val returned = glide(follower, 2010L..2650L step 10) {
            follower.update(it, .01, back, null, null, recording = true)
        }
        assertEquals(.51, returned.position.z - back.position.z, .006)
        assertTrue((returned.position - back.position).length() < .60)
    }

    @Test fun reviewKeepsPressStillAndGoesStraightBackToTheWristAfterRelease() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.23, 1.24, .47)
        val placed = follower.update(0, .01, head, wrist, null, recording = true)!!
        assertNull(follower.update(10, .01, head, wrist, null, review = true, interacting = true))
        assertEquals(placed, follower.current)
        val review = glide(follower, 20L..500L step 10) {
            follower.update(it, .01, head, wrist, null, review = true)
        }
        assertNull(follower.update(510, .01, head, wrist, null, recording = true, interacting = true))
        assertEquals(review, follower.current)
        for (t in 520L..600L step 10) {
            assertNull(follower.update(t, .01, head, wrist, null, recording = true))
            assertEquals("no intermediate standby detour", review, follower.current)
        }
        val back = glide(follower, 610L..1150L step 10) {
            follower.update(it, .01, head, wrist, null, recording = true)
        }
        assertTrue(follower.onWrist)
        assertTrue((back.position - placed.position).length() < .004)
    }

    @Test fun turningAroundNeverPullsTheDetachedMenuThroughTheWearer() {
        val follower = HandPanelFollower(panelHeight)
        follower.update(0, .01, head, null, null, recording = true)
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, Math.PI))
        val placed = glide(follower, 10L..1000L step 10) {
            follower.update(it, .01, turned, null, null, recording = true)
            assertTrue((follower.current!!.position - head.position).length() >= .35)
        }
        assertEquals(-.51, placed.position.z, .006)
    }

    @Test fun editingKeepsTheCenterClearAndFiltersSmallWristMovements() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(panelHeight)
            val wrist = Vec3(0.0, 1.49, .43)
            val placed = follower.update(0, .01, head, wrist, null, wrist = side, editing = true)!!
            assertTrue(placed.position.x * side.of(-1, 1) > .16)
            val jitter = wrist + Vec3(.01, .01, .01)
            assertNull(follower.update(10, .01, head, jitter, null, wrist = side, editing = true))
            assertEquals(placed, follower.current)
            val moved = wrist + Vec3(side.of(-.3, .3), -.08, .02)
            assertNull(follower.update(20, .01, head, moved, null, wrist = side, editing = true, interacting = true))
            assertNotNull(follower.update(30, .01, head, moved, null, wrist = side, editing = true))
        }
    }

    @Test fun lookingBetweenTheWristAndFloorRayDoesNotShiftTheMenuSideways() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.06, 1.42, .43)
        val initial = follower.update(0, .01, head, wrist, null, recording = true, editing = true)
        val tilted = head.copy(rotation = Quat.fromAxisAngle(Vec3.X, 1.1))
        for (t in 10L..1500L step 10) {
            val view = if (t % 500L < 250L) tilted else head
            assertNull(follower.update(t, .01, view, wrist, null, recording = true, editing = true))
            assertEquals(initial, follower.current)
        }
    }

    @Test
    fun pairingStaysInViewWithRestingControllersAndReturnsToHandAfterwards() {
        val follower = HandPanelFollower(0.26)
        val resting = Vec3(-0.8, 0.4, -0.2)
        follower.update(0, 0.0, head, resting, null)
        val front = follower.update(10, 0.01, head, resting, null, pairing = true)!!
        assertEquals(HandPanelPlacement.inFront(head.position, Vec3.Z), front)
        assertNull(follower.update(20, 0.01, head, hand, null, pairing = true))
        val moved = head.copy(position = Vec3(0.6, 1.4, 0.0))
        val next = glide(follower, 30L..530L step 10) {
            follower.update(it, .01, moved, hand, null, pairing = true)
        }
        assertTrue((HandPanelPlacement.inFront(moved.position, Vec3.Z).position - next.position).length() < .006)
        val raised = moved.position + Vec3(-.18, -.28, .44)
        val restored = glide(follower, 540L..1100L step 10) { follower.update(it, .01, moved, raised, null) }
        assertTrue((HandPanelPlacement.aboveHand(raised, moved.position, .26).position - restored.position).length() < .004)
    }

    @Test
    fun thePanelSitsAboveTheHandAndBackTowardsTheWrist() {
        val pose = HandPanelPlacement.aboveHand(hand, head.position, panelHeight = 0.26)
        // Lower edge LIFT over the hand: the centre is LIFT plus half the height up.
        assertEquals(1.1 + HandPanelPlacement.LIFT + 0.13, pose.position.y, eps)
        // Offset from the hand towards the forearm, along the floor.
        val flat = Vec3(-0.2, 0.0, 0.4) * (1.0 / Vec3(-0.2, 0.0, 0.4).length())
        val out = pose.position - hand
        assertEquals(-HandPanelPlacement.TOWARD_WRIST, Vec3(out.x, 0.0, out.z).dot(flat), eps)
        assertEquals(0.0, Vec3(out.x, 0.0, out.z).cross(flat).length(), eps)
    }

    @Test
    fun itFacesTheHeadInYawAndPitchWithoutRolling() {
        val panel = Vec3(0.3, 1.2, 0.5)
        val q = HandPanelPlacement.facing(panel, head.position)
        val away = panel - head.position
        val d = away * (1.0 / away.length())
        val z = q.rotate(Vec3.Z)
        assertEquals("+Z points from the head to the panel", 1.0, z.dot(d), 1e-9)
        assertEquals("no roll: the panel's X stays level", 0.0, q.rotate(Vec3.X).y, 1e-9)
        assertTrue("its up leans towards world up", q.rotate(Vec3.Y).y > 0.0)
    }

    @Test
    fun withoutAHandItGoesInFrontOnceAndStaysThere() {
        val follower = HandPanelFollower(panelHeight = 0.26)
        val first = follower.update(nowMs = 1_000, dtS = 0.0, head = head, panelHand = null, pressingHand = null)
        assertNotNull(first)
        assertEquals(0.52, first!!.position.z, eps)
        assertEquals(1.6 - 0.10, first.position.y, eps)
        assertNull("it stays where it was put", follower.update(1_100, 0.1, head, null, null))
    }

    @Test
    fun itFollowsTheHandAndHoldsWhileTheOtherHandReachesForIt() {
        val follower = HandPanelFollower(panelHeight = 0.26)
        val placed = follower.update(1_000, 0.0, head, hand, pressingHand = null)!!
        assertEquals(HandPanelPlacement.aboveHand(hand, head.position, 0.26).position, placed.position)
        val moved = hand + Vec3(0.05, 0.0, 0.0)
        val next = follower.update(1_011, 0.011, head, moved, pressingHand = null)!!
        assertTrue("it moves towards the hand, smoothly", next.position.x > placed.position.x)
        val target = HandPanelPlacement.aboveHand(moved, head.position, 0.26).position
        assertTrue(next.position.x < target.x)
        // The right hand close to the panel: it holds still while the left hand moves a little.
        val reaching = next.position + Vec3(0.0, 0.0, -0.1)
        assertNull(follower.update(1_022, 0.011, head, moved + Vec3(0.05, 0.0, 0.0), reaching))
        // Its own hand moving farther than BREAK_HOLD_M ends the hold.
        assertNotNull(follower.update(1_033, 0.011, head, moved + Vec3(0.3, 0.0, 0.0), reaching))
    }

    @Test
    fun aStylusInTheLeftHandPutsThePanelOverTheRightHandAndItHoldsWhileTheStylusComesNear() {
        val hands = PanelHands.of(Stylus.LEFT_HAND)
        val follower = HandPanelFollower(panelHeight = 0.26)
        val stylus = Vec3(-0.2, 1.1, 0.4)
        val right = Vec3(0.25, 1.25, 0.45)
        fun update(nowMs: Long, stylusAt: Vec3, rightAt: Vec3) = follower.update(
            nowMs, 0.011, head,
            panelHand = hands.panel.of(stylusAt, rightAt),
            pressingHand = hands.pressing.of(stylusAt, rightAt),
        )
        val placed = update(1_000, stylus, right)!!
        assertEquals("over the right hand", HandPanelPlacement.aboveHand(right, head.position, 0.26).position, placed.position)
        // The stylus moving about, away from the panel, does not move it.
        assertNull(update(1_011, stylus + Vec3(-0.1, 0.2, 0.0), right))
        assertEquals(placed, follower.current)
        // The stylus close to the panel: it holds still while the right hand moves a little.
        val near = placed.position + Vec3(0.0, 0.0, -0.1)
        assertNull(update(1_022, near, right + Vec3(0.05, 0.0, 0.0)))
        // The right hand moving farther than BREAK_HOLD_M ends the hold.
        assertNotNull(update(1_033, near, right + Vec3(-0.3, 0.0, 0.0)))
    }

    @Test
    fun aLostHandIsWaitedForBeforeThePanelGoesInFront() {
        val follower = HandPanelFollower(panelHeight = 0.26)
        follower.update(1_000, 0.0, head, hand, null)
        assertNull("within the grace", follower.update(1_500, 0.5, head, null, null))
        val front = follower.update(1_800, 0.3, head, null, null)
        assertNotNull("after it", front)
        assertTrue("one slow frame does not teleport the panel", front!!.position.z < .50)
        for (t in 1810L..2200L step 10) follower.update(t, .01, head, null, null)
        assertEquals(0.52, follower.current!!.position.z, .006)
    }

    @Test fun intermittentHandSamplesCannotBounceAnIdleMenuBetweenDocks() {
        val follower = HandPanelFollower(panelHeight)
        val start = follower.update(0, .01, head, null, null, startScreen = true)!!
        for (t in 10L..500L step 10) {
            val flicker = if (t % 50L == 0L) null else hand
            assertNull(follower.update(t, .01, head, flicker, null, startScreen = true))
            assertEquals(start, follower.current)
        }
        for (t in 510L..590L step 10) assertNull(follower.update(t, .01, head, hand, null, startScreen = true))
        val moving = follower.update(600, .01, head, hand, null, startScreen = true)!!
        assertTrue((moving.position - start.position).length() in .001..0.065)
        assertTrue(angleBetween(moving.rotation, start.rotation) in .001..0.15)
    }

    @Test fun aWristNearTheEdgeHoldsThroughSmallAlternatingHeadTurns() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(-.22, 1.3, .43)
        val start = follower.update(0, .01, head, wrist, null, startScreen = true)
        val towardEdge = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, .46))
        for (t in 10L..1500L step 10) {
            val eye = if (t % 40L == 0L) head else towardEdge
            assertNull(follower.update(t, .01, eye, wrist, null, startScreen = true))
            assertEquals(start, follower.current)
        }
    }

    @Test fun fallbackPositionAndRotationFollowElapsedTimeAtDifferentRefreshRates() {
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, .55))
        val target = HandPanelPlacement.inFront(head.position, turned.rotation.rotate(Vec3.Z))
        for (ms in listOf(10L, 20L, 35L)) {
            val follower = HandPanelFollower(panelHeight)
            val start = follower.update(0, 0.0, head, null, null)!!
            for (t in ms..140L step ms) {
                val next = follower.update(t, ms / 1000.0, turned, null, null)!!
                val remaining = exp(-t / 1000.0 / HandPanelFollower.FOLLOW_S)
                assertEquals((target.position - start.position).length() * remaining, (target.position - next.position).length(), eps)
                assertEquals(angleBetween(start.rotation, target.rotation) * remaining, angleBetween(next.rotation, target.rotation), 1e-6)
            }
        }
    }

    @Test fun briefLossOfTheOperatingHandDoesNotMoveTheTargetDuringAReach() {
        val follower = HandPanelFollower(panelHeight)
        val start = follower.update(0, .01, head, hand, null)!!
        val near = start.position - Vec3.Z * .1
        assertNull(follower.update(10, .01, head, hand, near))
        val moved = hand + Vec3.X * .06
        assertNull(follower.update(100, .01, head, moved, null))
        assertEquals(start, follower.current)
        assertNotNull(follower.update(150, .01, head, moved, null))
    }

    @Test fun invalidHeadAndFrameTimingDoNotPoisonTheCurrentPose() {
        val follower = HandPanelFollower(panelHeight)
        val start = follower.update(0, .01, head, hand, null)!!
        val bad = head.copy(position = Vec3(Double.NaN, 0.0, 0.0))
        assertNull(follower.update(10, .01, bad, hand, null))
        assertNull(follower.update(20, Double.NaN, head, hand + Vec3.X * .07, null))
        assertEquals(start, follower.current)
        follower.changeWrist()
        assertEquals(start, follower.current)
        follower.reset()
        assertNull(follower.current)
    }

    @Test fun switchingWristsEasesAcrossEvenWhenTheOldHandIsStillUnderThePanel() {
        val follower = HandPanelFollower(panelHeight)
        val left = Vec3(-.22, 1.3, .43)
        val right = Vec3(.22, 1.3, .43)
        val before = follower.update(0, .01, head, left, right)!!
        follower.changeWrist()
        var previous = before
        for (t in 10L..600L step 10) {
            follower.update(t, .01, head, right, left, wrist = Hand.RIGHT)
            val next = follower.current!!
            assertTrue(next.position.x >= previous.position.x)
            assertTrue((next.position - previous.position).length() < .06)
            previous = next
        }
        assertEquals(-before.position.x, previous.position.x, .004)
    }

    @Test fun editRayRemainsClearEvenDuringFallbackWithAnOccludedWrist() {
        val follower = HandPanelFollower(panelHeight)
        val wrist = Vec3(0.0, 1.49, .43)
        val start = follower.update(0, .01, head, wrist, null)!!
        assertEquals(0.0, start.position.x, eps)
        glide(follower, 10L..1200L step 10) { t ->
            follower.update(t, .01, head, if (t < 200L) wrist else null, null, editing = true)
            if (t >= 160) assertTrue(follower.current!!.position.x < -.16)
        }
    }

    @Test fun qrReaderClearsTheLineOfSightEvenWhenLookingDownAtTheCode() {
        val follower = HandPanelFollower(0.26)
        follower.update(10, 0.01, head, hand, null, pairing = true)
        for (pitch in listOf(0.0, 0.35, -0.25)) {
            val eye = head.copy(rotation = Quat.fromAxisAngle(Vec3.X, pitch))
            val placed = follower.update(20, 0.01, eye, hand, null, pairing = true, readingQr = true)!!
            val top = placed.position + placed.rotation.rotate(Vec3.Y) * 0.13
            assertTrue("even the top edge stays below gaze", (top - eye.position).dot(eye.rotation.rotate(Vec3.Y)) < -0.08)
            assertNull("small movement must not move Cancel", follower.update(30, .01, eye, null, null, true, true))
        }
        val confirm = glide(follower, 40L..460L step 10) { follower.update(it, .01, head, hand, null, pairing = true) }
        assertTrue((HandPanelPlacement.inFront(head.position, Vec3.Z).position - confirm.position).length() < .006)
    }

    @Test fun stopIsReachableWithControllersRestingBehindTheWearerOrNoHands() {
        val follower = HandPanelFollower(.26)
        val behind = Vec3(.4, .3, -1.5)
        val fallback = follower.update(50, .01, head, behind, null, recording = true)!!
        assertTrue(fallback.position.z > .5)
        assertTrue(fallback.position.x < -.15)
        assertNull(follower.update(60, .01, head, null, null, recording = true))
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
        val visible = glide(follower, 70L..770L step 10) {
            follower.update(it, .01, turned, null, null, recording = true)
        }
        assertTrue((visible.position - head.position).dot(turned.rotation.rotate(Vec3.Z)) > .5)
        val review = glide(follower, 780L..1500L step 10) {
            follower.update(it, .01, head, behind, null, review = true)
        }
        assertEquals(0.0, review.position.x, .006)
        assertTrue(review.position.z > .5)
    }
}
