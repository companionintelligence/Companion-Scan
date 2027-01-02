package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test

class PinnedRescanTest {
    private val guide = PinnedRescan()
    private val lens = PinholeIntrinsics(500.0, 500.0, 500.0, 250.0, 1000, 500)
    private val start = RigidPose.IDENTITY
    private val side = RigidPose(Vec3.X * .35, Quat.IDENTITY)
    private val box = SceneAnchor(1L, "Cabinet", 1f, true, Vec3.Z * 2.0, Quat.IDENTITY, Vec3.X)
    private val boxes = listOf(box, box.copy(id = 2L, center = Vec3(.5, .0, 2.0)))
    private val wall = RoomPlane(-1, "Wall", listOf(Vec3(-2.0,-1.0,3.0), Vec3(-2.0,1.0,3.0),
        Vec3(2.0,1.0,3.0), Vec3(2.0,-1.0,3.0)))
    private fun ask(text: String, id: Long? = 1, head: RigidPose? = start, epoch: Int = 4,
                    items: List<SceneAnchor> = boxes, planes: List<RoomPlane> = listOf(wall)) =
        guide.answer(requireNotNull(rescanCommand(text)), 100L, epoch, head, id, items, planes).text

    @Test fun wristGuidanceRequiresThePinnedBoxAndResumesTheSweepAfterTheReceipt() {
        fun cue(now: Long, pose: RigidPose?, items: List<SceneAnchor> = boxes) =
            guide.liveCue(now, 4, pose, items, listOf(wall))
        assertNull(cue(105, start))
        ask("Rescan this cabinet")
        assertTrue(cue(110, start)!!.contains("sideways"))
        assertTrue(cue(120, null)!!.contains("tracking"))
        assertTrue(cue(130, side, boxes.drop(1))!!.contains("back into view"))
        assertTrue(cue(140, side)!!.contains("steady"))
        guide.accept(160, 4, side, lens)
        assertTrue(cue(170, side)!!.contains("Depth unverified"))
        assertNull(cue(5_000_000_000L, side))
        assertTrue(ask("Did you get it?").contains("Photo saved"))
    }

    @Test fun sideHintFollowsTheUserAndNeverConfirmsFromTheCueItself() {
        ask("Rescan this cabinet")
        fun cue(x: Double) = guide.liveCue(110, 4, RigidPose(Vec3.X * x, Quat.IDENTITY), boxes, listOf(wall))!!
        assertTrue(cue(.0).contains("right"))
        assertTrue(cue(-.04).contains("left"))
        assertTrue(cue(-.35).contains("steady"))
        assertFalse(ask("Did you get it?").contains("Photo saved"))
        guide.accept(200L, 4, RigidPose(Vec3.X * -.35, Quat.IDENTITY), lens)
        assertTrue(ask("Did you get it?").contains("unverified"))
    }

    @Test fun sideHintRespectsMappedObstructionsOnEitherSide() {
        fun divider(id: Long, x: Double) = RoomPlane(id, "Wall", listOf(
            Vec3(x, -1.0, -.5), Vec3(x, 1.0, -.5), Vec3(x, 1.0, .5), Vec3(x, -1.0, .5)))
        val rightBlocked = listOf(wall, divider(-2, .09))
        ask("Rescan this cabinet", planes = rightBlocked)
        assertTrue(guide.liveCue(110, 4, start, boxes, rightBlocked)!!.contains("left"))
        val both = rightBlocked + divider(-3, -.09)
        ask("Rescan this cabinet", planes = both)
        assertTrue(guide.liveCue(110, 4, start, boxes, both)!!.contains("No clear side"))
        assertFalse(ask("Did you get it?", planes = both).contains("Photo saved"))
    }

    @Test fun distantBoxesDoNotReverseTheCueBeforeFiveDegrees() {
        val far = listOf(box.copy(center = Vec3.Z * 8.0))
        ask("Rescan this cabinet", items = far, planes = emptyList())
        fun cue(x: Double) = guide.liveCue(110, 4, RigidPose(Vec3.X * x, Quat.IDENTITY), far, emptyList())!!
        assertTrue(cue(.55).contains("right"))
        assertTrue(cue(.75).contains("steady"))
        assertFalse(ask("Did you get it?", items = far, planes = emptyList()).contains("Photo saved"))
    }

    @Test fun wristDropsThePinIfTheMapOrTrackingSegmentChanges() {
        ask("Rescan this wall", -1)
        assertTrue(guide.liveCue(110, 4, side, boxes, emptyList())!!.contains("changed"))
        assertFalse(guide.active)
        ask("Rescan this cabinet")
        assertTrue(guide.liveCue(120, 5, side, boxes, listOf(wall))!!.contains("changed"))
        assertFalse(guide.active)
    }

    @Test fun onlyExplicitRescanTurnsStayLocal() {
        for (text in listOf("Rescan selected", "Rescan this one", "Did you get it?", "Stop guiding!",
                            "Rescan status", "Cancel rescan", "Rescan this wall")) assertNotNull(rescanCommand(text))
        for (text in listOf("Is this a cabinet?", "Did you get the photo of that dog?",
                            "Stop recording", "Do not rescan this", "Should I rescan the garden?"))
            assertNull(rescanCommand(text))
    }

    @Test fun spokenRequestsStillRequireAMatchingSelection() {
        for (text in listOf("Rescan the cabinet", "Could you please re-scan my cabinet?",
            "Please, help me re scan that cabinet!", "Take another look at the cabinet, please.")) {
            assertEquals(RescanCommand.Pin("cabinet"), rescanCommand(text))
            assertTrue(ask(text, null).contains("Select"))
            assertTrue(ask(text, -1).contains("Select"))
            assertFalse(guide.active)
            assertTrue(ask(text, 2).contains("pinned"))
            guide.clear()
        }
        val question = "Can you please   rescan this WALL?"
        assertTrue(ask(question, 1).contains("Select"))
        assertTrue(ask(question, -1).contains("pinned"))
        assertTrue(ask("Did we capture the wall yet?").contains("pinned wall"))
        assertTrue(ask("Is that cabinet confirmed now?").contains("different target"))
    }

    @Test fun privateAndMixedSubjectsAreNeverRepeatedAndCannotReplaceThePin() {
        ask("Rescan the cabinet")
        for (text in listOf("Rescan my private nickname", "Rescan the cabinet and private nickname",
            "Please re-scan private nickname!", "Could you please check again my private nickname?",
            "Did you get my private nickname?", "Guide me to rescan this private nickname")) {
            assertEquals(RescanCommand.Clarify, rescanCommand(text))
            assertFalse(ask(text, 2).contains("private"))
            assertTrue(ask("How about now?", 2, items = boxes.drop(1)).contains("original"))
        }
    }

    @Test fun punctuationAfterTheVerbCannotSendAPrivateNameOrCreateAPin() {
        for (text in listOf("Rescan: my fixture-label", "Rescan, please, my fixture-label",
            "Please, re-scan:my fixture-label", "Would you please rescan. My fixture-label?")) {
            assertEquals(RescanCommand.Clarify, rescanCommand(text))
            assertFalse(ask(text).contains("fixture-label"))
            assertFalse(guide.active)
        }
        assertEquals(RescanCommand.Pin("cabinet"), rescanCommand("Rescan, please, the cabinet"))
        assertEquals(RescanCommand.Pin("wall"), rescanCommand("Rescan: this wall."))
        assertNull(rescanCommand("Please do not rescan: my cabinet"))
    }

    @Test fun pointingElsewhereCannotCreditAnotherCabinetWithThePinnedPhoto() {
        ask("Rescan selected", 1)
        guide.accept(150L, 4, side, lens)
        for (text in listOf("Did you get this one?", "Did you capture that cabinet?",
            "Did we get this cabinet yet?", "Is this one verified?", "Is that confirmed?")) {
            assertTrue(ask(text, 1).contains("Photo saved"))
            assertTrue(ask(text, 2).contains("different target"))
            assertFalse(ask(text, null).contains("Photo saved"))
            assertTrue(guide.active)
        }
        assertTrue(ask("Did you get it?", 2).contains("Photo saved"))
        assertTrue(ask("Did that work?", 2).contains("Photo saved"))
        ask("Rescan selected", 2)
        assertFalse(ask("Did you get this one?", 2).contains("Photo saved"))
    }

    @Test fun followUpsAndStopsAcceptDictationWithoutConfusingStoppingCapture() {
        ask("Rescan selected")
        guide.accept(150L, 4, side, lens)
        for (text in listOf("How about now?", "Did we get this one yet?", "Is it verified?",
            "Is the cabinet confirmed?", "Did that work?", "What else do you need?", "What about now?")) {
            assertTrue(ask(text).contains("Photo saved"))
            assertTrue(ask(text).contains("unverified"))
        }
        for (text in listOf("Stop guiding me", "Stop guide", "Cancel the rescan, please!",
            "Please close the guide", "Would you dismiss the guide?", "Stop the rescan")) {
            ask("Rescan selected")
            assertTrue(ask(text, head = null).contains("still running"))
            assertFalse(guide.active)
        }
        assertNull(rescanCommand("Stop and save"))
        assertNull(rescanCommand("Please do not stop guiding me"))
    }

    @Test fun selectionIsRequiredAndAnotherCabinetCannotReplaceThePin() {
        assertTrue(ask("Rescan this one", null).contains("Select"))
        assertTrue(ask("Rescan this wall", 1).contains("Select"))
        assertFalse(guide.active)
        assertTrue(ask("Rescan selected").contains("pinned"))
        assertTrue(ask("Did you get it?", 2, items = boxes.drop(1)).contains("original"))
        assertTrue(ask("Did you get it?", head = null).contains("tracking"))
        assertTrue(ask("Rescan status", 2).contains("another angle"))
        assertTrue(ask("Did you get it?", epoch = 5).contains("No active"))
        assertFalse(guide.active)
    }

    @Test fun onlyAVisibleLaterSavedAngleCountsAndNeverProvesSize() {
        ask("Rescan this cabinet")
        for ((stamp, epoch, pose) in listOf(Triple(100L, 4, side), Triple(120L, 3, side),
            Triple(130L, 4, start), Triple(140L, 4, side.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 3.14))))) {
            guide.accept(stamp, epoch, pose, lens)
            assertFalse(ask("Did you get it?").contains("Photo saved"))
        }
        guide.accept(150L, 4, side, lens.copy(fx = Double.NaN))
        assertFalse(ask("Did you get it?").contains("Photo saved"))
        guide.accept(160L, 4, side, lens)
        val reply = ask("Did you get it?", 2)
        assertTrue(reply.contains("Photo saved"))
        assertTrue(reply.contains("unverified"))
        assertTrue(ask("Stop guiding", head = null).contains("still running"))
        guide.accept(170L, 4, side, lens)
        assertTrue(ask("Rescan status").contains("No active"))
    }

    @Test fun namedQueriesMustMatchAndClearingRejectsLateReceipts() {
        val reply = ask("Rescan this private nickname")
        assertTrue(reply.contains("Select"))
        assertFalse(reply.contains("nickname"))
        assertTrue(ask("Rescan this chair").contains("Select"))
        assertFalse(guide.active)
        assertTrue(ask("Rescan this cabinet").contains("pinned"))
        assertTrue(ask("Did you get this wall?").contains("different target"))
        assertTrue(guide.active)
        guide.clear()
        guide.accept(170L, 4, side, lens)
        assertTrue(ask("Did you get it?").contains("No active"))
    }

    @Test fun aReplacementPinCannotUseAnEarlierExposure() {
        ask("Rescan this cabinet")
        guide.answer(RescanCommand.Pin(), 200L, 4, start, 2L, boxes, listOf(wall))
        guide.accept(150L, 4, side, lens)
        assertFalse(ask("Did you get this cabinet?", 2).contains("Photo saved"))
        guide.accept(250L, 4, side, lens)
        assertTrue(ask("Did you get this cabinet?", 2).contains("Photo saved"))
    }

    @Test fun sameTargetRetryKeepsTheFirstBoxAndDiscardsOldProof() {
        ask("Rescan selected", 1)
        assertTrue(ask("Where should I point?", 2).contains("sideways"))
        guide.accept(160L, 4, side, lens)
        assertTrue(ask("Did you get it?", 2).contains("Photo saved"))
        val command = requireNotNull(rescanCommand("Please rescan it"))
        assertTrue(guide.answer(command, 200L, 4, start, 2, boxes, listOf(wall)).text.contains("same cabinet"))
        guide.accept(170L, 4, side, lens)
        assertFalse(ask("Did you get it?", 2).contains("Photo saved"))
        guide.accept(250L, 4, side, lens)
        assertTrue(ask("Did you get this cabinet?", 2).contains("different target"))
        assertTrue(ask("Did you get this cabinet?", 1).contains("Photo saved"))
        assertTrue(ask("Try the same spot again", 2, epoch = 5).contains("No active"))
        assertFalse(guide.active)
    }

    @Test fun guidingReportsTheCameraTurnBeforeRequestingASideView() {
        ask("Rescan this wall", -1)
        val turned = start.copy(rotation = Quat.fromAxisAngle(Vec3.Y, 3.14))
        assertTrue(ask("Rescan help", -1, turned).contains("Turn"))
        assertTrue(ask("What do you still need?", -1, side).contains("Pause for a photo"))
        assertFalse(ask("Did you get it?", -1, side).contains("Photo saved"))
    }

    @Test fun aChangedMapOrAnOccluderInvalidatesSurfaceEvidence() {
        assertTrue(ask("Rescan this wall", -1).contains("pinned"))
        guide.accept(160L, 4, side, lens)
        assertTrue(ask("Did you get it?", -1).contains("Photo saved"))
        assertFalse(ask("Did you get it?", -1, planes = listOf(wall.copy(id = -2))).contains("Photo saved"))
        assertFalse(guide.active)
        val blocker = wall.copy(id = -3, corners = wall.corners.map { it - Vec3.Z })
        ask("Rescan this wall", -1, planes = listOf(wall, blocker))
        assertFalse(guide.active)
        ask("Rescan this wall", -1, planes = listOf(wall.copy(extentOnly = true)))
        assertFalse(guide.active)
    }
}
