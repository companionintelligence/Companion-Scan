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
    private val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.IDENTITY) // looking along +Z
    private val hand = Vec3(-0.2, 1.1, 0.4)

    @Test fun detachedStartAndRecordingAllowEitherHandToReachBeforeReacquiringTheWrist() {
        for (side in Hand.entries) for (recording in listOf(false, true)) for (usingWrist in listOf(false, true)) {
            val follower = HandPanelFollower(.208)
            fun tick(t: Long, eye: RigidPose, wrist: Vec3?, other: Vec3?) =
                follower.update(t, .01, eye, wrist, other, startScreen = true, recording = recording, wrist = side)
            val placed = tick(0, head, null, null)!!
            assertFalse(follower.onWrist)
            for (x in listOf(-.12, .12)) for (y in listOf(-.104, .104)) {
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
            assertTrue((HandPanelPlacement.aboveHand(lowered, head.position, .208).position -
                follower.current!!.position).length() < .005)
        }
    }

    @Test fun frontAndPairingStayDetachedDuringAReachAndReleaseOnPageChange() {
        val follower = HandPanelFollower(.208)
        val front = follower.update(0, .01, head, null, null)!!
        val reach = front.position - Vec3.Z * .12
        val leaned = head.copy(position = head.position - Vec3.Z * .13)
        assertNull(follower.update(10, .01, leaned, reach, null))
        assertFalse(follower.onWrist)
        val pair = follower.update(20, .01, head, reach, null, pairing = true)!!
        assertNull(follower.update(30, .01, leaned, reach, null, pairing = true))
        assertEquals(pair, follower.current)
        assertFalse(follower.onWrist)
        val closer = follower.update(160, .01, leaned, null, null, pairing = true)!!
        assertTrue((closer.position - leaned.position).length() < .60)
        follower.reset()
        assertFalse(follower.onWrist)
    }

    @Test fun detachedReviewIsWithinReachAndDoesNotMoveAsEitherHandApproaches() {
        for (useWristHand in listOf(false, true)) {
            val follower = HandPanelFollower(.208)
            follower.update(0, .01, head, hand, null, startScreen = true)
            val placed = follower.update(10, .01, head, hand, null, review = true)!!
            assertEquals(0.0, placed.position.x, eps)
            assertEquals(head.position.y - .06, placed.position.y, eps)
            assertEquals(.52, placed.position.z, eps)
            // The bottom-right action stays close enough to tap.
            val action = placed.position + placed.rotation.rotate(Vec3(.077, -.082, 0.0))
            assertTrue((action - head.position).length() < .55)
            val jitter = head.copy(position = head.position + Vec3(.01, .01, .02))
            assertNull(follower.update(20, .01, jitter, null, null, review = true))
            val back = head.copy(position = head.position - Vec3.Z * .13)
            val near = action - Vec3.Z * .10
            assertNull(follower.update(30, .01, back,
                if (useWristHand) near else null, if (useWristHand) null else near, review = true))
            assertNull(follower.update(140, .01, back, null, null, review = true))
            assertEquals(placed, follower.current)
            val closer = follower.update(160, .01, back, null, null, review = true)!!
            assertEquals(back.position.z + .52, closer.position.z, eps)
        }
    }

    @Test fun detachedReviewReappearsAfterTurningAwayAndReleasesItsHoldWhenRecordingStarts() {
        val follower = HandPanelFollower(.208)
        val placed = follower.update(0, .01, head, hand, null, review = true)!!
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
        val next = follower.update(10, .01, turned, placed.position, null, review = true)!!
        assertEquals(.52, (next.position - turned.position).dot(turned.rotation.rotate(Vec3.Z)), eps)
        assertNull(follower.update(20, .01, turned, null, next.position, review = true))
        assertNotNull(follower.update(30, .01, turned, null, null, recording = true))
    }

    @Test fun startAndStopStayOnEitherWristAndDoNotMoveUnderAPress() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(.208)
            val wrist = Vec3(side.of(-.22, .22), 1.3, .43)
            val placed = follower.update(0, .01, head, wrist, null, startScreen = true, wrist = side)!!
            assertEquals(HandPanelPlacement.aboveHand(wrist, head.position, .208), placed)
            assertTrue((placed.position - wrist).length() < .14)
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
            val follower = HandPanelFollower(.208)
            val wrist = Vec3(side.of(-.22, .22), 1.3, .43)
            val placed = follower.update(0, 0.0, head, wrist, null, recording = true, wrist = side)!!
            assertNull(follower.update(180, .01, head, null, null, recording = true, wrist = side))
            assertEquals(placed, follower.current)
            val first = follower.update(800, .01, head, null, null, recording = true, wrist = side)!!
            assertTrue(first.position.z > placed.position.z)
            assertTrue((first.position - placed.position).length() < .05)
            for (t in 810L..1200L step 10) follower.update(t, .01, head, null, null, recording = true, wrist = side)
            val standby = follower.current!!
            assertEquals(side.of(-.24, .24), standby.position.x, .006)
            assertEquals(.51, standby.position.z, .006)
            assertNull(follower.update(1210, .01, head, wrist, null, recording = true, wrist = side))
            assertEquals(standby, follower.current)
            for (t in 1220L..1700L step 10) follower.update(t, .01, head, wrist, null, recording = true, wrist = side)
            val restored = follower.current!!
            assertTrue((placed.position - restored.position).length() < .004)
            assertTrue(angleBetween(placed.rotation, restored.rotation) < .02)
            val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
            val visible = follower.update(1710, .01, turned, wrist, null, recording = true, wrist = side)!!
            assertTrue((visible.position - head.position).dot(turned.rotation.rotate(Vec3.Z)) > .5)
        }
    }

    @Test fun editingKeepsTheCenterClearAndFiltersSmallWristMovements() {
        for (side in Hand.entries) {
            val follower = HandPanelFollower(.208)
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

    @Test
    fun pairingStaysInViewWithRestingControllersAndReturnsToHandAfterwards() {
        val follower = HandPanelFollower(0.26)
        val resting = Vec3(-0.8, 0.4, -0.2)
        follower.update(0, 0.0, head, resting, null)
        val front = follower.update(10, 0.01, head, resting, null, pairing = true)!!
        assertEquals(HandPanelPlacement.inFront(head.position, Vec3.Z), front)
        assertNull(follower.update(20, 0.01, head, hand, null, pairing = true))
        val moved = head.copy(position = Vec3(0.6, 1.4, 0.0))
        val next = follower.update(30, 0.01, moved, hand, null, pairing = true)!!
        assertEquals(HandPanelPlacement.inFront(moved.position, Vec3.Z), next)
        assertNotNull(follower.update(40, 0.01, moved, hand, null))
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
        val follower = HandPanelFollower(.208)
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
        val follower = HandPanelFollower(.208)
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
            val follower = HandPanelFollower(.208)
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
        val follower = HandPanelFollower(.208)
        val start = follower.update(0, .01, head, hand, null)!!
        val near = start.position - Vec3.Z * .1
        assertNull(follower.update(10, .01, head, hand, near))
        val moved = hand + Vec3.X * .06
        assertNull(follower.update(100, .01, head, moved, null))
        assertEquals(start, follower.current)
        assertNotNull(follower.update(150, .01, head, moved, null))
    }

    @Test fun invalidHeadAndFrameTimingDoNotPoisonTheCurrentPose() {
        val follower = HandPanelFollower(.208)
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
        val follower = HandPanelFollower(.208)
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
        val follower = HandPanelFollower(.208)
        val wrist = Vec3(0.0, 1.49, .43)
        val start = follower.update(0, .01, head, wrist, null)!!
        assertEquals(0.0, start.position.x, eps)
        for (t in 10L..1200L step 10) {
            follower.update(t, .01, head, if (t < 200L) wrist else null, null, editing = true)
            assertTrue(follower.current!!.position.x < -.16)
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
        val confirm = follower.update(40, .01, head, hand, null, pairing = true)
        assertEquals(HandPanelPlacement.inFront(head.position, Vec3.Z), confirm)
    }

    @Test fun stopIsReachableWithControllersRestingBehindTheWearerOrNoHands() {
        val follower = HandPanelFollower(.26)
        val behind = Vec3(.4, .3, -1.5)
        val fallback = follower.update(50, .01, head, behind, null, recording = true)!!
        assertTrue(fallback.position.z > .5)
        assertTrue(fallback.position.x < -.15)
        assertNull(follower.update(60, .01, head, null, null, recording = true))
        val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
        val visible = follower.update(70, .01, turned, null, null, recording = true)!!
        assertTrue((visible.position - head.position).dot(turned.rotation.rotate(Vec3.Z)) > .5)
        val review = follower.update(80, .01, head, behind, null, review = true)!!
        assertEquals(0.0, review.position.x, eps)
        assertTrue(review.position.z > .5)
    }
}
