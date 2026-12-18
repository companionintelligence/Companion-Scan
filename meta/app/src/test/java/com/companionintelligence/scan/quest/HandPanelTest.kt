package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HandPanelTest {
    private val eps = 1e-9
    private val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.IDENTITY) // looking along +Z
    private val hand = Vec3(-0.2, 1.1, 0.4)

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
            val placed = follower.update(0, 0.0, head, wrist, null, recording = true, wrist = side)
            assertNull(follower.update(180, .01, head, null, null, recording = true, wrist = side))
            assertEquals(placed, follower.current)
            val standby = follower.update(800, .01, head, null, null, recording = true, wrist = side)!!
            assertEquals(side.of(-.24, .24), standby.position.x, eps)
            assertTrue(standby.position.z > .5)
            assertEquals(placed, follower.update(820, .01, head, wrist, null, recording = true, wrist = side))
            val turned = head.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 1.7))
            val visible = follower.update(830, .01, turned, wrist, null, recording = true, wrist = side)!!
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
        assertEquals(0.65, first!!.position.z, eps)
        assertEquals(1.6 - 0.2, first.position.y, eps)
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
        val still = update(1_011, stylus + Vec3(-0.1, 0.2, 0.0), right)!!
        assertEquals(placed.position.x, still.position.x, eps)
        assertEquals(placed.position.y, still.position.y, eps)
        assertEquals(placed.position.z, still.position.z, eps)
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
        assertEquals(0.65, front!!.position.z, eps)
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
