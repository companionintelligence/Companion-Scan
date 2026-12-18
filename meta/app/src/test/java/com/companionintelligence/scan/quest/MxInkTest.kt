package com.companionintelligence.scan.quest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The MX Ink layer as the app reads it: the snapshot's parser, the hand that holds the stylus for each state of the
 * layer and each setting of Settings' Stylus row, and the line the row adds. The layer is a fake here ([FakeLayer]);
 * on the JVM the real one never loads.
 */
class MxInkTest {
    /** A layer that reports [state] and, when [reading] is not null, that snapshot. */
    private class FakeLayer(override val state: MxInkState, private val reading: MxInkReading?) : MxInkSource {
        override fun read(): MxInkReading? = reading
    }

    private fun hand(profile: MxInkProfile, docked: Boolean = false) = MxInkHand.NONE.copy(
        profile = profile,
        answeredAsTouch = profile == MxInkProfile.MX_INK,
        active = profile == MxInkProfile.MX_INK && !docked,
        docked = docked,
    )

    private fun reading(left: MxInkHand, right: MxInkHand) = MxInkReading(sequence = 7, ownActionsSynced = true, left = left, right = right)

    /** The five states the layer can leave the stylus in, by name. */
    private val layers = linkedMapOf(
        "active, MX Ink in the right hand" to FakeLayer(MxInkState.ACTIVE, reading(hand(MxInkProfile.HAND), hand(MxInkProfile.MX_INK))),
        "active, MX Ink in the left hand" to FakeLayer(MxInkState.ACTIVE, reading(hand(MxInkProfile.MX_INK), hand(MxInkProfile.HAND))),
        "active, MX Ink docked" to FakeLayer(MxInkState.ACTIVE, reading(hand(MxInkProfile.HAND), hand(MxInkProfile.MX_INK, docked = true))),
        "active, MX Ink in neither hand" to FakeLayer(MxInkState.ACTIVE, reading(hand(MxInkProfile.HAND), hand(MxInkProfile.TOUCH))),
        "not loaded" to FakeLayer(MxInkState.NOT_LOADED, null),
    )

    private fun finding(name: String): MxInkFinding = layers.getValue(name).let { MxInkFinding.of(it.state, it.read()) }

    @Test
    fun theStylusIsInTheHandTheActiveLayerFindsItInAheadOfTheSettingAndInNoneWhileTheSettingIsOff() {
        // For each state of the layer, the hand that holds the stylus with the setting Off, Right hand and Left hand.
        val expected = mapOf(
            "active, MX Ink in the right hand" to listOf(null, Hand.RIGHT, Hand.RIGHT),
            "active, MX Ink in the left hand" to listOf(null, Hand.LEFT, Hand.LEFT),
            "active, MX Ink docked" to listOf(null, null, null),
            "active, MX Ink in neither hand" to listOf(null, null, null),
            // Without the layer, the setting decides, as it did before the layer.
            "not loaded" to listOf(null, Hand.RIGHT, Hand.LEFT),
        )
        for ((name, hands) in expected) {
            val settings = listOf(Stylus.OFF, Stylus.RIGHT_HAND, Stylus.LEFT_HAND)
            assertEquals(name, hands, settings.map { it.heldHand(finding(name)) })
        }
    }

    @Test
    fun thePanelTakesTheHandsItHasWithoutAStylusWhenTheLayerFindsNoneInAHand() {
        val withoutOne = PanelHands(panel = Hand.LEFT, pressing = Hand.RIGHT)
        for (name in listOf("active, MX Ink docked", "active, MX Ink in neither hand")) {
            for (stylus in Stylus.entries) assertEquals("$name, $stylus", withoutOne, PanelHands.holding(stylus.heldHand(finding(name))))
        }
        // Found in the left hand while the setting says right: the panel goes over the right hand, and the stylus presses.
        assertEquals(
            PanelHands(panel = Hand.RIGHT, pressing = Hand.LEFT),
            PanelHands.holding(Stylus.RIGHT_HAND.heldHand(finding("active, MX Ink in the left hand"))),
        )
        for (stylus in Stylus.entries) assertEquals(stylus.name, PanelHands.of(stylus), PanelHands.holding(stylus.heldHand(finding("not loaded"))))
    }

    @Test
    fun theStylusRowSaysWhereTheLayerFoundTheStylusOnlyWhenItDid() {
        val found = "MX Ink found in your right hand"
        val foundLeft = "MX Ink found in your left hand"
        // For each state of the layer, the line with the setting Off, Right hand and Left hand. With the setting Off, a
        // stylus in the right hand already presses the panel over the left, and one in the left hand is in its way.
        val expected = mapOf(
            "active, MX Ink in the right hand" to listOf("$found.", found, found),
            "active, MX Ink in the left hand" to listOf("$foundLeft. Turn Stylus on to move the panel to your right wrist.", foundLeft, foundLeft),
            "active, MX Ink docked" to listOf(null, null, null),
            "active, MX Ink in neither hand" to listOf(null, null, null),
            "not loaded" to listOf(null, null, null),
        )
        for ((name, lines) in expected) {
            val shown = listOf(Stylus.OFF, Stylus.RIGHT_HAND, Stylus.LEFT_HAND).map { stylus ->
                val snapshot = PanelStatus.snapshot(PanelFixtures.inputs(stylus = stylus, mxInk = finding(name)))
                ControlPanel.mxInkLine(snapshot.stylus, snapshot.mxInkFound)
            }
            assertEquals(name, lines, shown)
        }
        assertEquals("$foundLeft.", ControlPanel.mxInkLine(Stylus.OFF, Hand.LEFT, Hand.RIGHT))
        assertEquals("$found. Turn Stylus on to move the panel to your left wrist.",
            ControlPanel.mxInkLine(Stylus.OFF, Hand.RIGHT, Hand.RIGHT))
        // Status names the hand, without pressure or level readouts.
        for (line in expected.values.flatten().filterNotNull()) {
            for (words in listOf("pressure", "level", "force")) assertFalse("\"$words\" in: $line", words in line.lowercase())
        }
    }

    @Test
    fun theHelpLineNamesThePanelsHandFromTheHandThatHoldsTheStylus() {
        fun help(stylus: Stylus, name: String): String {
            val snapshot = PanelStatus.snapshot(PanelFixtures.inputs(stylus = stylus, mxInk = finding(name)))
            return ControlPanel.help(snapshot.stylus, snapshot.stylusHand)
        }
        val followsRight = "${ControlPanel.STYLUS_PRESS} The panel follows your right wrist, or waits in front of you."
        val followsLeft = "${ControlPanel.STYLUS_PRESS} The panel follows your left wrist, or waits in front of you."
        assertEquals(followsRight, help(Stylus.RIGHT_HAND, "active, MX Ink in the left hand"))
        assertEquals(followsLeft, help(Stylus.LEFT_HAND, "active, MX Ink in the right hand"))
        assertEquals("docked: no stylus in a hand", "Raise your left wrist. ${ControlPanel.HELP}", help(Stylus.LEFT_HAND, "active, MX Ink docked"))
        assertEquals("Raise your left wrist. ${ControlPanel.HELP}", help(Stylus.RIGHT_HAND, "active, MX Ink in neither hand"))
        assertEquals("Raise your left wrist. ${ControlPanel.HELP}", help(Stylus.OFF, "active, MX Ink in the right hand"))
        assertEquals("the setting alone, as before the layer", followsRight, help(Stylus.LEFT_HAND, "not loaded"))
        assertEquals(ControlPanel.help(Stylus.LEFT_HAND), help(Stylus.LEFT_HAND, "not loaded"))
    }

    @Test
    fun withMxInkInBothHandsTheSettingsHandHoldsItAndWithTheSettingOffTheRightIsNamed() {
        val both = MxInkFinding.of(MxInkState.ACTIVE, reading(hand(MxInkProfile.MX_INK), hand(MxInkProfile.MX_INK)))
        assertEquals(Hand.LEFT, Stylus.LEFT_HAND.heldHand(both))
        assertEquals(Hand.RIGHT, Stylus.RIGHT_HAND.heldHand(both))
        assertNull(Stylus.OFF.heldHand(both))
        assertEquals(Hand.RIGHT, both.found(null))
        assertEquals(Hand.LEFT, both.found(Hand.LEFT))
    }

    @Test
    fun aLayerThatOnlyForwardsLeavesTheSettingToDecideWhateverItsSnapshotSays() {
        val mxInkInTheLeft = reading(hand(MxInkProfile.MX_INK), hand(MxInkProfile.HAND))
        for (state in MxInkState.entries.filter { !it.active }) {
            val finding = MxInkFinding.of(state, mxInkInTheLeft)
            assertEquals(state.name, MxInkFinding.NONE, finding)
            assertEquals(state.name, Hand.RIGHT, Stylus.RIGHT_HAND.heldHand(finding))
            assertNull(state.name, finding.found(Hand.LEFT))
        }
        // Active, but with no snapshot yet: no stylus found.
        assertEquals(MxInkFinding(active = true, left = false, right = false), MxInkFinding.of(MxInkState.ACTIVE, null))
    }

    @Test
    fun theParserReadsEachFieldWhereTheLayoutPutsIt() {
        val values = FloatArray(MxInkSnapshot.LENGTH)
        values[MxInkSnapshot.OWN_ACTIONS_SYNCED] = 1f
        val left = MxInkSnapshot.LEFT_HAND
        values[left + MxInkSnapshot.PROFILE] = MxInkProfile.HAND.code.toFloat()
        val right = MxInkSnapshot.RIGHT_HAND
        values[right + MxInkSnapshot.PROFILE] = MxInkProfile.MX_INK.code.toFloat()
        values[right + MxInkSnapshot.ANSWERED_AS_TOUCH] = 1f
        values[right + MxInkSnapshot.ACTIVE] = 1f
        values[right + MxInkSnapshot.TIP_FORCE] = 0.25f
        values[right + MxInkSnapshot.MIDDLE_FORCE] = 0.75f
        values[right + MxInkSnapshot.FRONT_CLICK] = 1f
        values[right + MxInkSnapshot.BACK_DOUBLE_TAP] = 1f
        val aim = right + MxInkSnapshot.TIP_IN_AIM
        values[aim + MxInkSnapshot.POSE_VALID] = 1f
        values[aim + MxInkSnapshot.POSE_X] = 0.001f
        values[aim + MxInkSnapshot.POSE_Y] = -0.002f
        values[aim + MxInkSnapshot.POSE_Z] = -0.15f
        values[aim + MxInkSnapshot.POSE_QX] = 0.1f
        values[aim + MxInkSnapshot.POSE_QY] = 0.2f
        values[aim + MxInkSnapshot.POSE_QZ] = 0.3f
        values[aim + MxInkSnapshot.POSE_QW] = 0.9f
        // The grip pose stays invalid, whatever its numbers say.
        values[right + MxInkSnapshot.TIP_IN_GRIP + MxInkSnapshot.POSE_X] = 5f

        val reading = MxInkSnapshot.parse(values, sequence = 42)!!
        assertEquals(42L, reading.sequence)
        assertTrue(reading.ownActionsSynced)
        assertEquals(MxInkHand.NONE.copy(profile = MxInkProfile.HAND), reading.left)
        val expected = MxInkHand(
            profile = MxInkProfile.MX_INK,
            answeredAsTouch = true,
            active = true,
            tipForce = 0.25f,
            middleForce = 0.75f,
            frontClick = true,
            frontDoubleTap = false,
            backClick = false,
            backDoubleTap = true,
            docked = false,
            tipInAim = MxInkPose(0.001f, -0.002f, -0.15f, 0.1f, 0.2f, 0.3f, 0.9f),
            tipInGrip = null,
        )
        assertEquals(expected, reading.right)
        assertEquals(reading.right, reading.hand(Hand.RIGHT))
        assertTrue(reading.right.holdsStylus)
        assertFalse(reading.right.copy(docked = true).holdsStylus)
        assertFalse(reading.left.holdsStylus)
    }

    @Test
    fun theLayoutsBlocksFollowEachOtherAndFillTheSnapshot() {
        assertEquals(MxInkSnapshot.TIP_IN_GRIP, MxInkSnapshot.TIP_IN_AIM + MxInkSnapshot.POSE_LENGTH)
        assertEquals(MxInkSnapshot.HAND_LENGTH, MxInkSnapshot.TIP_IN_GRIP + MxInkSnapshot.POSE_LENGTH)
        assertEquals(MxInkSnapshot.RIGHT_HAND, MxInkSnapshot.LEFT_HAND + MxInkSnapshot.HAND_LENGTH)
        assertEquals(MxInkSnapshot.LENGTH, MxInkSnapshot.RIGHT_HAND + MxInkSnapshot.HAND_LENGTH)
    }

    @Test
    fun anArrayTooShortForASnapshotReadsAsNoneAndUnknownCodesReadAsSuch() {
        assertNull(MxInkSnapshot.parse(FloatArray(MxInkSnapshot.LENGTH - 1), sequence = 1))
        assertEquals(MxInkState.UNKNOWN, MxInkState.of(99))
        assertEquals(MxInkState.UNKNOWN, MxInkState.of(Int.MIN_VALUE))
        assertFalse(MxInkState.of(99).active)
        assertEquals(MxInkProfile.OTHER, MxInkProfile.of(99))
        for (state in MxInkState.entries.filter { it != MxInkState.UNKNOWN }) assertEquals(state, MxInkState.of(state.code))
        for (profile in MxInkProfile.entries) assertEquals(profile, MxInkProfile.of(profile.code))
    }

    @Test
    fun onTheJvmTheLayersLibraryIsNotLoadedAndReadsAsNothing() {
        assertEquals(MxInkState.NOT_LOADED, MxInkLayer.state)
        assertNull(MxInkLayer.read())
        assertEquals(MxInkFinding.NONE, MxInkFinding.of(MxInkLayer.state, MxInkLayer.read()))
    }

    @Test
    fun theLogLineGivesTheLayersStateAndEachHandWithTheTipToTheMillimetre() {
        val right = hand(MxInkProfile.MX_INK).copy(
            tipForce = 0.1234f,
            middleForce = 1f,
            frontClick = true,
            backDoubleTap = true,
            tipInAim = MxInkPose(0.0012f, -0.0004f, -0.1499f, 0f, 0f, 0.7071f, 0.7071f),
        )
        val line = mxInkLog(MxInkState.ACTIVE, reading(hand(MxInkProfile.HAND), right))
        assertEquals(
            " layer=active ownActions=synced" +
                " mxInk.left=(hand touch=false active=false tip=0.000 middle=0.000 front=0/0 back=0/0 docked=false tipInAim=none tipInGrip=none)" +
                " mxInk.right=(mx-ink touch=true active=true tip=0.123 middle=1.000 front=1/0 back=0/1 docked=false" +
                " tipInAim=(0.001, -0.000, -0.150 | 0.000, 0.000, 0.707, 0.707) tipInGrip=none)",
            line,
        )
        assertEquals(" layer=extension-missing mxInk=none", mxInkLog(MxInkState.EXTENSION_MISSING, null))
    }
}
