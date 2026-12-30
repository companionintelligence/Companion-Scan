package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The app's changes to direct touch (DirectTouchKeeper), on a plain holder for each entity's Controller that counts its
 * writes: the panel's hand cannot press the panel, the stylus can, and each entity gets back what the app changed on
 * it, and only that, once the app has no more reason to change it. Spatial SDK has two entities on each side, a hand and
 * a controller, and AvatarBody's slot for the side holds the active one: the later tests have both.
 */
class DirectTouchKeeperTest {
    /**
     * An entity's Controller: a tracked hand, or a controller (the stylus under the legacy Touch mapping), with its writes.
     * Each holder is an entity of its own.
     */
    private class Holder(
        override var isController: Boolean,
        on: Boolean,
        private val name: String = "",
    ) : DirectTouchKeeper.Touch {
        var writes = 0

        override val id: Any get() = this

        override var isActive = true

        override var directTouchEnabled: Boolean = on
            set(value) {
                field = value
                writes++
            }

        /** Something other than the app changes it: not counted as the app's write. */
        fun changedElsewhere(on: Boolean) {
            val before = writes
            directTouchEnabled = on
            writes = before
        }

        override fun toString() = "$name directTouch=$directTouchEnabled writes=$writes"
    }

    private val keeper = DirectTouchKeeper()

    private fun update(stylus: Stylus, left: Holder?, right: Holder?): List<String> =
        keeper.update(PanelHands.of(stylus), stylus.hand) { it.of(left, right) }

    // Both entities on each side, for the later tests, and AvatarBody's slots: each holds the active one.
    private val leftHand = Holder(isController = false, on = true, name = "left hand")
    private val leftController = Holder(isController = true, on = false, name = "left controller")
    private val rightHand = Holder(isController = false, on = true, name = "right hand")
    private val rightController = Holder(isController = true, on = false, name = "right controller")
    private var leftSlot = leftHand
    private var rightSlot = rightHand

    private fun frame(stylus: Stylus) = update(stylus, leftSlot, rightSlot)

    @Test
    fun aDetachedPanelRestoresEitherWristAndReturningToTheWristSuppressesItAgain() {
        for (wrist in Hand.entries) {
            val hands = PanelHands.holding(null, wrist)
            val keeper = DirectTouchKeeper()
            val holding = Holder(isController = false, on = true)
            val pressing = Holder(isController = false, on = true)
            fun frame(detached: Boolean) = keeper.update(hands, null, detachedPanel = detached) {
                if (it == wrist) holding else pressing
            }
            frame(false)
            assertFalse(holding.directTouchEnabled)
            assertEquals(1, frame(true).size)
            assertTrue(holding.directTouchEnabled)
            assertTrue(frame(true).isEmpty())
            frame(false)
            assertFalse(holding.directTouchEnabled)
            assertEquals(3, holding.writes)
            assertEquals(0, pressing.writes)
        }
    }

    @Test
    fun theSameReadyPageAcceptsEitherHandWhenDetachedAndProtectsItsWristOnReturn() {
        val follower = HandPanelFollower(ImmersiveActivity.PANEL_HEIGHT_M)
        val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.IDENTITY)
        val wrist = Vec3(-.22, 1.29, .39)
        fun tick(ms: Long, left: Vec3?) {
            follower.update(ms, .01, head, left, null, startScreen = true)
            keeper.update(PanelHands.of(Stylus.OFF), null, detachedPanel = !follower.onWrist) {
                it.of(leftSlot, rightSlot)
            }
            assertTrue(rightHand.directTouchEnabled)
        }
        tick(0, wrist)
        assertFalse(leftHand.directTouchEnabled)
        tick(350, null) // Still held in the wrist grace period.
        assertFalse(leftHand.directTouchEnabled)
        for (t in 800L..1200L step 10) tick(t, null)
        assertTrue(leftHand.directTouchEnabled)
        val reach = follower.current!!.position - Vec3.Z * .10
        for (t in 1210L..1500L step 10) tick(t, reach)
        assertTrue(leftHand.directTouchEnabled)
        for (t in 1510L..1900L step 10) tick(t, wrist)
        assertFalse(leftHand.directTouchEnabled)
        assertEquals(3, leftHand.writes)
        assertEquals(0, rightHand.writes)
    }

    @Test
    fun reviewDoesNotEnableAnUnknownOrInactiveEntityOrOverrideAnExternalChange() {
        val hands = PanelHands.of(Stylus.OFF)
        fun review() = keeper.update(hands, null, detachedPanel = true) { it.of(leftSlot, rightSlot) }
        frame(Stylus.OFF)
        leftHand.isActive = false
        assertTrue(review().isEmpty())
        leftSlot = leftController
        assertTrue(review().isEmpty())
        assertFalse(leftController.directTouchEnabled)
        leftSlot = leftHand
        leftHand.isActive = true
        assertEquals(1, review().size)
        assertTrue(leftHand.directTouchEnabled)
        leftHand.changedElsewhere(false)
        assertTrue(review().isEmpty())
        assertFalse(leftHand.directTouchEnabled)
        assertEquals(2, leftHand.writes)
    }

    @Test
    fun switchingWristsMovesPokeToTheOppositeHandAndRestoresAfterStylusUse() {
        fun apply(wrist: Hand, pen: Hand? = null) =
            keeper.update(PanelHands.holding(pen, wrist), pen) { it.of(leftSlot, rightSlot) }
        apply(Hand.LEFT)
        assertFalse(leftHand.directTouchEnabled)
        assertTrue(rightHand.directTouchEnabled)
        apply(Hand.RIGHT)
        assertTrue(leftHand.directTouchEnabled)
        assertFalse(rightHand.directTouchEnabled)
        rightSlot = rightController
        apply(Hand.RIGHT, Hand.RIGHT)
        assertTrue(rightController.directTouchEnabled)
        assertFalse(leftHand.directTouchEnabled)
        apply(Hand.RIGHT)
        assertFalse(rightController.directTouchEnabled)
        assertTrue(leftHand.directTouchEnabled)
        rightSlot = rightHand
        apply(Hand.RIGHT)
        assertFalse(rightHand.directTouchEnabled)
    }

    @Test
    fun thePanelsHandLosesItsPokeOnceAndTheOtherHandKeepsItsOwn() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = false, on = true)
        val changes = update(Stylus.OFF, left, right)
        assertFalse(left.directTouchEnabled)
        assertEquals(listOf("left hand poke off, so the hand under the panel cannot press it"), changes)
        assertTrue(right.directTouchEnabled)
        assertEquals(0, right.writes)
        // Written only when it changes: the next frames write nothing.
        repeat(3) { assertEquals(emptyList<String>(), update(Stylus.OFF, left, right)) }
        assertEquals(1, left.writes)
        // Turned on again by something else while the panel is over it: off again.
        left.changedElsewhere(true)
        update(Stylus.OFF, left, right)
        assertFalse(left.directTouchEnabled)
    }

    @Test
    fun aHandThePanelLeavesGetsItsPokeBackAndTheNewPanelHandLosesIts() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = false, on = true)
        update(Stylus.OFF, left, right)
        // A stylus set for the left hand, which is still a tracked hand: the panel goes over the right one.
        val changes = update(Stylus.LEFT_HAND, left, right)
        assertTrue("the left hand's poke back", left.directTouchEnabled)
        assertFalse("the right hand's off", right.directTouchEnabled)
        assertEquals(2, changes.size)
        assertTrue(changes.toString(), changes.any { it.startsWith("left hand poke back on") })
        // And back: each hand ends as it began.
        update(Stylus.OFF, left, right)
        assertFalse(left.directTouchEnabled)
        assertTrue(right.directTouchEnabled)
        assertEquals(listOf(3, 2), listOf(left.writes, right.writes))
    }

    @Test
    fun aPokeTheAppDidNotTurnOffIsNotTurnedOn() {
        val left = Holder(isController = false, on = false)
        val right = Holder(isController = false, on = true)
        update(Stylus.OFF, left, right)
        update(Stylus.LEFT_HAND, left, right)
        update(Stylus.LEFT_HAND, left, right)
        assertFalse("off before the panel was over it, so off after", left.directTouchEnabled)
        assertEquals(0, left.writes)
    }

    @Test
    fun aPokeChangedElsewhereIsLeftAsItIsAndForgotten() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = false, on = true)
        update(Stylus.OFF, left, right)
        // Turned on by something else in the frame the panel leaves it: nothing to give back.
        left.changedElsewhere(true)
        update(Stylus.LEFT_HAND, left, right)
        assertEquals(1, left.writes)
        // Turned off by something else later: the app has nothing of its own left to give back, so it does not fight it.
        left.changedElsewhere(false)
        repeat(3) { update(Stylus.LEFT_HAND, left, right) }
        assertFalse(left.directTouchEnabled)
        assertEquals(1, left.writes)
    }

    @Test
    fun theStylusControllerGetsDirectTouchAndATrackedHandInItsPlaceKeepsItsOwn() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = true, on = false)
        val changes = update(Stylus.RIGHT_HAND, left, right)
        assertTrue(right.directTouchEnabled)
        assertTrue(changes.toString(), "right controller direct touch on, for the stylus tip" in changes)
        assertEquals(1, right.writes)
        update(Stylus.RIGHT_HAND, left, right)
        assertEquals("written only when it changes", 1, right.writes)

        // The stylus put down: Spatial SDK reports a tracked hand there, whose own direct touch is never changed.
        val hand = Holder(isController = false, on = false)
        repeat(3) { update(Stylus.RIGHT_HAND, left, hand) }
        assertFalse(hand.directTouchEnabled)
        assertEquals(0, hand.writes)
    }

    @Test
    fun settingTheStylusOffTurnsItsControllersDirectTouchOffAgainOnlyIfTheAppTurnedItOn() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = true, on = false)
        update(Stylus.RIGHT_HAND, left, right)
        val changes = update(Stylus.OFF, left, right)
        assertFalse(right.directTouchEnabled)
        assertTrue(changes.toString(), "right controller direct touch off again: no stylus is set for that hand" in changes)
        update(Stylus.OFF, left, right)
        assertEquals(2, right.writes)

        // On already before the stylus was set: left on after it.
        val on = Holder(isController = true, on = true)
        update(Stylus.RIGHT_HAND, left, on)
        update(Stylus.OFF, left, on)
        assertTrue(on.directTouchEnabled)
        assertEquals(0, on.writes)
    }

    @Test
    fun itsControllerIsTurnedOffAgainOnlyOnceItIsAControllerAgain() {
        val left = Holder(isController = false, on = true)
        val right = Holder(isController = true, on = false)
        update(Stylus.RIGHT_HAND, left, right)
        // The stylus set off while the right hand reads as a tracked hand: its direct touch is the hand's, left alone.
        right.isController = false
        update(Stylus.OFF, left, right)
        assertTrue(right.directTouchEnabled)
        assertEquals(1, right.writes)
        // The controller back: off again, as it was before the stylus.
        right.isController = true
        update(Stylus.OFF, left, right)
        assertFalse(right.directTouchEnabled)
        assertEquals(2, right.writes)
    }

    @Test
    fun aStylusMovedToTheOtherHandHandsEachControllerBackAsItWas() {
        val left = Holder(isController = true, on = false)
        val right = Holder(isController = true, on = false)
        update(Stylus.RIGHT_HAND, left, right)
        assertTrue(right.directTouchEnabled)
        // To the left hand: the panel goes over the right controller, which is turned off, as it was before.
        update(Stylus.LEFT_HAND, left, right)
        assertTrue(left.directTouchEnabled)
        assertFalse(right.directTouchEnabled)
        // Off: the left controller off again, and the right one, off before it all, left off.
        update(Stylus.OFF, left, right)
        repeat(2) { update(Stylus.OFF, left, right) }
        assertFalse(left.directTouchEnabled)
        assertFalse(right.directTouchEnabled)
        assertEquals(listOf(2, 2), listOf(left.writes, right.writes))
    }

    @Test
    fun pokeGivenBackGoesToTheHandItWasTakenFromNotToAControllerPickedUpInItsPlace() {
        frame(Stylus.OFF)
        frame(Stylus.LEFT_HAND)
        assertFalse("the panel over the right hand: its poke off", rightHand.directTouchEnabled)
        // A Touch controller picked up in the right hand, then the setting back off: the panel leaves the right side.
        rightSlot = rightController
        frame(Stylus.LEFT_HAND)
        val changes = frame(Stylus.OFF)
        assertFalse("the controller left as it was: $rightController", rightController.directTouchEnabled)
        assertEquals(0, rightController.writes)
        assertTrue(changes.toString(), changes.none { it.startsWith("right") })
        // The controller put down: the hand is back in the slot, and gets its poke back.
        rightSlot = rightHand
        val back = frame(Stylus.OFF)
        assertTrue(back.toString(), "right hand poke back on: the panel is no longer over it" in back)
        repeat(3) { frame(Stylus.OFF) }
        assertEquals(listOf(true, false), listOf(rightHand.directTouchEnabled, rightController.directTouchEnabled))
    }

    @Test
    fun aStylusMovedFromTheLeftHandToTheRightLeavesEachEntityAsItWasOnceTheSettingIsOff() {
        frame(Stylus.OFF)
        // MX Ink picked up in the left hand, and set for it: on, and the panel over the right hand, whose poke goes off.
        leftSlot = leftController
        frame(Stylus.LEFT_HAND)
        assertTrue(leftController.directTouchEnabled)
        assertFalse(rightHand.directTouchEnabled)
        // The stylus moved to the right hand: the left hand back in its slot gets the poke the panel took from it.
        leftSlot = leftHand
        rightSlot = rightController
        frame(Stylus.LEFT_HAND)
        assertTrue("$leftHand", leftHand.directTouchEnabled)
        // The setting follows the stylus, and later goes off.
        frame(Stylus.RIGHT_HAND)
        assertTrue(rightController.directTouchEnabled)
        frame(Stylus.OFF)
        assertFalse("off again: no stylus is set for it", rightController.directTouchEnabled)
        // The stylus put down: the right hand gets its poke back.
        rightSlot = rightHand
        repeat(3) { frame(Stylus.OFF) }
        assertTrue("$rightHand", rightHand.directTouchEnabled)
        assertFalse("the panel's hand", leftHand.directTouchEnabled)
        // The left controller, out of its slot since, keeps what the app turned on until it is back: then it is off.
        assertTrue(leftController.directTouchEnabled)
        leftSlot = leftController
        frame(Stylus.OFF)
        assertFalse(leftController.directTouchEnabled)
    }

    @Test
    fun aHandOutOfTrackingIsLeftAloneMarksAndAllAndGetsItsPokeBackWhenTracked() {
        frame(Stylus.OFF)
        assertFalse("the panel over the left hand: its poke off", leftHand.directTouchEnabled)
        // The left hand leaves tracking with its slot still holding it, and what it reports meanwhile is not its own.
        leftHand.isActive = false
        leftHand.changedElsewhere(true)
        repeat(3) { frame(Stylus.LEFT_HAND) }
        assertEquals("nothing written to it while untracked", 1, leftHand.writes)
        // Tracked again, with the poke the app turned off: the panel is over the right hand now, so it is given back.
        leftHand.changedElsewhere(false)
        leftHand.isActive = true
        frame(Stylus.LEFT_HAND)
        assertTrue("$leftHand", leftHand.directTouchEnabled)
        assertEquals(2, leftHand.writes)
    }

    @Test
    fun anUntrackedControllerIsNotTurnedOnUntilItIsTracked() {
        leftSlot = leftController
        leftController.isActive = false
        repeat(2) { frame(Stylus.LEFT_HAND) }
        assertEquals(0, leftController.writes)
        leftController.isActive = true
        frame(Stylus.LEFT_HAND)
        assertTrue(leftController.directTouchEnabled)
    }

    @Test
    fun aHandWithNoControllerIsSkipped() {
        val right = Holder(isController = true, on = false)
        assertEquals(1, update(Stylus.RIGHT_HAND, null, right).size)
        assertTrue(right.directTouchEnabled)
    }
}
