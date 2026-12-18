package com.companionintelligence.scan.quest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** Settings' Stylus row as kept, and the hands it gives the panel: which one it floats over, and which one presses it. */
class StylusTest {
    @Test fun theOtherHandPressesAndAnActiveStylusTemporarilyOverridesTheWrist() {
        for (wrist in Hand.entries) {
            assertEquals(PanelHands(wrist, wrist.opposite), PanelHands.holding(null, wrist))
            for (held in Hand.entries) {
                assertEquals(PanelHands(held.opposite, held), PanelHands.holding(held, wrist))
            }
        }
    }

    @Test
    fun withoutAStylusThePanelStaysOverTheLeftHandAndTheRightHandPressesIt() {
        assertEquals(PanelHands(panel = Hand.LEFT, pressing = Hand.RIGHT), PanelHands.of(Stylus.OFF))
    }

    @Test
    fun aStylusInTheRightHandLeavesThePanelOverTheLeftHand() {
        assertEquals(PanelHands(panel = Hand.LEFT, pressing = Hand.RIGHT), PanelHands.of(Stylus.RIGHT_HAND))
    }

    @Test
    fun aStylusInTheLeftHandMovesThePanelOverTheRightHandAndPressesIt() {
        assertEquals(PanelHands(panel = Hand.RIGHT, pressing = Hand.LEFT), PanelHands.of(Stylus.LEFT_HAND))
    }

    @Test
    fun thePanelIsNeverOverTheHandThatPressesItAndTheStylusAlwaysPresses() {
        for (stylus in Stylus.entries) {
            val hands = PanelHands.of(stylus)
            assertNotEquals(stylus.name, hands.panel, hands.pressing)
            stylus.hand?.let { assertEquals(stylus.name, it, hands.pressing) }
        }
    }

    @Test
    fun eachSettingIsKeptByItsOwnNameAndOneThisBuildDoesNotKnowIsOff() {
        assertEquals(listOf("off", "right", "left"), Stylus.entries.map { it.stored })
        for (stylus in Stylus.entries) assertEquals(stylus, Stylus.stored(stylus.stored))
        assertEquals("none kept", Stylus.OFF, Stylus.stored(null))
        for (unknown in listOf("", "Left", "both", "right hand")) assertEquals(unknown, Stylus.OFF, Stylus.stored(unknown))
    }

    @Test
    fun aHandTakesItsOwnOfAPairAndIsNamedInLowerCase() {
        assertEquals("l", Hand.LEFT.of("l", "r"))
        assertEquals("r", Hand.RIGHT.of("l", "r"))
        assertEquals(listOf("left", "right"), Hand.entries.map { it.word })
    }
}
