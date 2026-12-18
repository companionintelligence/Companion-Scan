package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test
import kotlin.math.PI

class BoxEditorTest {
    private val editor = BoxEditor().apply { reset(3) }
    private val chair = SceneAnchor(10, "Chair", .9f, true, Vec3(0.0, .5, 2.0), Quat.IDENTITY, Vec3(.4, .5, .3))
    private val floor = RoomPlane(-1L, "Floor", listOf(
        Vec3(-2.0, .0, -4.0), Vec3(-2.0, .0, 4.0), Vec3(2.0, .0, 4.0), Vec3(2.0, .0, -4.0),
    ))
    private val ceiling = RoomPlane(-2L, "Ceiling", floor.corners.map { it + Vec3.Y * 2.4 })
    private val room = listOf(floor, ceiling)
    private val wall = RoomPlane(-3L, "Wall", listOf(
        Vec3(-3.0, .0, 1.0), Vec3(-3.0, 2.4, 1.0), Vec3(3.0, 2.4, 1.0), Vec3(3.0, .0, 1.0),
    ))
    private fun ray(x: Double, y: Double, z: Double = .0) = RigidPose(Vec3(x, y, z), Quat.IDENTITY)
    private val aim = ray(.1, .5)
    private fun tick(down: Boolean, at: RigidPose? = aim, planes: List<RoomPlane> = emptyList(), point: Vec3? = null) =
        editor.update(3, at, down, planes, point = point)
    private fun near(expected: Vec3, actual: Vec3) = assertEquals(expected.toString(), .0, (expected - actual).length(), 1e-8)

    @Test fun manualCreatePreviewRenameDeleteAndUndoDoNotAlterDetectedBoxes() {
        val detected = listOf(chair)
        assertTrue(editor.create("Desk"))
        val a = Vec3(-.5, .02, 1.4)
        val b = Vec3(.6, .82, 2.0)
        tick(true, point = a) // inherited press from the panel
        assertNull(editor.firstCorner)
        tick(false, point = a)
        tick(true, point = a)
        assertEquals(a, editor.firstCorner)
        assertFalse(tick(true, point = b))
        assertFalse(editor.canUndo)
        val preview = editor.preview!!
        near((a + b) * .5, preview.center)
        near((b - a) * .5, preview.halfSize)
        assertEquals(listOf(preview, chair), editor.merged(detected))
        assertTrue(editor.edits.isEmpty())
        tick(false, point = b)
        assertTrue(tick(true, point = b))
        assertFalse(editor.active)
        assertEquals(preview.id, editor.selectedId)
        assertEquals(preview, editor.edits.single())
        assertTrue(preview.id in 1..9_007_199_254_740_990L)
        assertTrue(editor.rename(preview, "  Work table  "))
        val renamed = editor.edits.single()
        assertEquals("Work table", renamed.label)
        assertTrue(editor.delete(renamed))
        assertEquals(detected, editor.merged(detected))
        assertTrue(editor.originals.isEmpty() && editor.deleted.isEmpty())
        assertTrue(editor.undo())
        assertEquals(renamed, editor.edits.single())
        assertTrue(editor.undo())
        assertEquals(preview, editor.edits.single())
        assertTrue(editor.undo())
        assertFalse(editor.undo())
        assertEquals(detected, editor.merged(detected))
    }

    @Test fun renamingAGuideRequiresPositioningBeforeAnyReviewedBoxCanBeSaved() {
        val guide = chair.copy(estimated = false)
        for (move in listOf(false, true)) {
            editor.reset(3)
            assertFalse(editor.rename(guide, "Seat"))
            assertTrue(editor.prompt.orEmpty().contains("Move or Fit box"))
            assertTrue(editor.edits.isEmpty() && editor.originals.isEmpty() && editor.deleted.isEmpty())
            assertFalse(editor.canUndo || editor.active)
            assertEquals(listOf(guide), editor.merged(listOf(guide)))
            if (move) {
                assertTrue(editor.move(guide))
                tick(false)
                tick(true)
                tick(true, ray(.6, .5))
                assertTrue(tick(false))
            } else {
                assertTrue(editor.fit(guide))
                tick(false)
                tick(true, ray(-.5, .1))
                tick(false, ray(.4, .9))
                assertTrue(tick(true, ray(.4, .9)))
            }
            val placed = editor.edits.single()
            assertTrue(placed.estimated)
            // A new detector observation must not replace the edited geometry.
            assertTrue(editor.rename(guide, "Seat"))
            assertEquals(placed.copy(label = "Seat"), editor.edits.single())
            assertNull(editor.prompt)
        }
    }

    @Test fun updatesOverrideDriftingDetectionsAndDeletionKeepsExactlyOneOriginal() {
        val desk = chair.copy(id = 11, label = "Desk")
        val drifting = chair.copy(center = Vec3(1.0, 1.0, 1.0))
        assertTrue(editor.rename(chair, "Seat"))
        assertTrue(editor.rename(drifting, "Stool"))
        val edited = editor.edits.single()
        assertEquals("Stool", edited.label)
        assertEquals(chair.center, edited.center)
        assertEquals(listOf(edited, desk), editor.merged(listOf(desk, drifting)))
        assertTrue(editor.delete(drifting))
        assertEquals(mapOf(chair.id to chair), editor.originals)
        assertEquals(setOf(chair.id), editor.deleted)
        assertFalse(editor.delete(chair))
        assertEquals(listOf(desk), editor.merged(listOf(drifting, desk)))
        assertTrue(editor.undo())
        assertEquals(listOf(edited, desk), editor.merged(listOf(desk)))
        assertTrue(editor.deleted.isEmpty())
    }

    @Test fun tightlyMatchedReplacementTracksStayHiddenOnlyForTheEditedWalk() {
        val replacement = chair.copy(id = 20, center = chair.center + Vec3.X * .035)
        val neighbor = chair.copy(id = 21, center = chair.center + Vec3.X * .11)
        val otherLabel = replacement.copy(id = 22, label = "Table")
        val tracked = listOf(replacement, neighbor, otherLabel)
        assertTrue(editor.delete(chair))
        assertEquals(listOf(neighbor, otherLabel), editor.merged(tracked))
        // The new tracker ID must never be turned into a persistent delete.
        assertEquals(setOf(chair.id), editor.deleted)
        assertEquals(mapOf(chair.id to chair), editor.originals)
        editor.undo()
        assertEquals(tracked, editor.merged(tracked))
        editor.move(chair)
        tick(false)
        tick(true)
        tick(true, ray(1.0, .5))
        assertTrue(tick(false))
        val moved = editor.edits.single()
        assertEquals(listOf(moved, neighbor, otherLabel), editor.merged(tracked))
        editor.reset(4)
        assertEquals(tracked, editor.merged(tracked))
    }

    @Test fun nearbySmallItemsAreDistinctBeyondTheirNarrowestRadius() {
        val cup = chair.copy(label = "Cup", halfSize = Vec3(.04, .07, .04))
        val other = cup.copy(id = 40, center = cup.center + Vec3.X * .06)
        assertTrue(editor.delete(cup))
        assertEquals(listOf(other), editor.merged(listOf(cup, other)))
    }

    @Test fun rayDragPreservesGrabOffsetDimensionsAndGravityAndClampsHeight() {
        assertTrue(editor.move(chair))
        tick(false, ray(.1, 1.2), room)
        tick(true, ray(.1, 1.2), room)
        near(chair.center, editor.preview!!.center)
        tick(true, ray(.5, .3, .3), room)
        val low = editor.preview!!
        near(Vec3(.4, .5, 2.3), low.center)
        near(chair.halfSize, low.halfSize)
        assertTrue(editor.edits.isEmpty())
        tick(true, RigidPose(Vec3(.5, 1.5, .3), Quat.fromAxisAngle(Vec3.X, -PI / 3)), room)
        val high = editor.preview!!
        near(Vec3(.4, 1.9, 1.3), high.center)
        near(Vec3.Y, high.rotation.rotate(Vec3.Y))
        assertTrue(tick(false, ray(.7, 2.0), room))
        // The first released frame can have a pinch flick. Commit the last held sample.
        assertEquals(high, editor.edits.single())
        assertEquals(chair, editor.originals[chair.id])
        assertTrue(editor.undo())
        assertFalse(editor.canUndo)
    }

    @Test fun trackedStylusTipCanGrabAtTheCentreWithoutAOneFrameSnap() {
        val tip = RigidPose(chair.center, Quat.IDENTITY)
        val shifted = tip.copy(position = chair.center + Vec3(.2, .3, -.1))
        editor.move(chair)
        tick(false, tip, room, tip.position)
        tick(true, tip, room, tip.position)
        assertEquals(chair.center, editor.preview!!.center)
        tick(true, shifted, room, shifted.position)
        assertTrue(tick(false, shifted, room, shifted.position))
        assertEquals(shifted.position, editor.edits.single().center)
    }

    @Test fun panelLossWhileGrabbingCannotCommitAndEpochLossClearsEvenCommittedEdits() {
        assertTrue(editor.rename(chair, "Seat"))
        assertTrue(editor.move(chair))
        tick(false)
        tick(true)
        tick(true, ray(.7, .6))
        assertNotNull(editor.preview)
        assertFalse(tick(true, null))
        assertNull(editor.preview)
        tick(true, ray(.8, .6))
        assertFalse(tick(false))
        assertEquals(chair.center, editor.edits.single().center)
        assertFalse(editor.update(4, aim, true, room))
        assertFalse(editor.active || editor.canUndo)
        assertTrue(editor.edits.isEmpty() && editor.originals.isEmpty() && editor.deleted.isEmpty())
        assertNull(editor.selectedId)
        editor.rename(chair, "Seat")
        editor.reset(4)
        assertTrue(editor.edits.isEmpty())
    }

    @Test fun twoRayPressesFitOppositeDepthsAndPreventSelectionThroughWalls() {
        assertTrue(editor.fit(chair))
        val a = ray(-.5, .2)
        val b = ray(.3, 1.3)
        tick(false, a)
        tick(true, a)
        near(Vec3(-.5, .2, 1.7), editor.firstCorner!!)
        tick(false, b)
        assertTrue(tick(true, b))
        val fitted = editor.edits.single()
        assertEquals(chair.id, fitted.id)
        near(Vec3(-.1, .75, 2.0), fitted.center)
        near(Vec3(.4, .55, .3), fitted.halfSize)
        assertTrue(editor.fit(fitted))
        tick(false, a, listOf(wall))
        tick(true, a, listOf(wall))
        assertNull(editor.firstCorner)
        assertNull(editor.preview)
        assertTrue(editor.cancel())
        assertEquals(fitted, editor.edits.single())
    }

    @Test fun twoHandsFitInTheSelectedYawAndReleaseCommitsOneUndoStep() {
        val yaw = Quat.fromAxisAngle(Vec3.Y, .65)
        val rolled = chair.copy(rotation = yaw * Quat.fromAxisAngle(Vec3.Z, .32))
        val center = Vec3(.2, 1.2, .9)
        val half = Vec3(.33, .21, .14)
        val a = RigidPose(center - yaw.rotate(half), Quat.IDENTITY)
        val b = RigidPose(center + yaw.rotate(half), Quat.IDENTITY)
        assertTrue(editor.fit(rolled))
        editor.update(3, a, false, room, b, false)
        editor.update(3, a, true, room, b, true)
        val fitted = editor.preview!!
        near(half, fitted.halfSize)
        near(center, fitted.center)
        near(Vec3.Y, fitted.rotation.rotate(Vec3.Y))
        near(yaw.rotate(Vec3.Z), fitted.rotation.rotate(Vec3.Z))
        assertTrue(editor.update(3, a, true, room, b, false))
        assertEquals(fitted, editor.edits.single())
        assertEquals(rolled, editor.originals[rolled.id])
        assertTrue(editor.undo())
        assertFalse(editor.canUndo)
    }

    @Test fun trackingLossDuringTwoHandFitNeverCommitsThePreview() {
        val a = ray(-.2, .1, .9)
        val b = ray(.2, .7, 1.2)
        editor.fit(chair)
        editor.update(3, a, false, room, b, false)
        editor.update(3, a, true, room, b, true)
        assertNotNull(editor.preview)
        assertFalse(editor.update(3, a, true, room, null, false))
        assertNull(editor.preview)
        assertFalse(tick(false))
        assertFalse(editor.canUndo)
        assertTrue(editor.edits.isEmpty())
    }

    @Test fun lostSingleCornerRequiresAFreshPressAndOccludedMoveCannotCommit() {
        editor.create("Box")
        tick(false)
        tick(true)
        tick(false)
        assertNotNull(editor.firstCorner)
        tick(false, null)
        assertNull(editor.firstCorner)
        assertTrue(editor.prompt!!.contains("first corner"))
        tick(true)
        assertNull(editor.firstCorner)
        editor.move(chair)
        tick(false, planes = listOf(wall))
        tick(true, planes = listOf(wall))
        assertNull(editor.preview)
        assertFalse(tick(false, planes = listOf(wall)))
        assertFalse(editor.canUndo)
    }

    @Test fun sameFloorExtrudesAnApproximateBoxAndFreeSpaceKeepsOneFixedPlane() {
        val down = Quat.fromAxisAngle(Vec3.X, PI / 2)
        val a = RigidPose(Vec3(-.3, 1.3, .5), down)
        val b = RigidPose(Vec3(.5, 1.3, 1.1), down)
        editor.create("Rug")
        tick(false, a, room)
        tick(true, a, room)
        near(a.position.copy(y = .0), editor.firstCorner!!)
        tick(false, b, room)
        assertTrue(tick(true, b, room))
        val rug = editor.edits.single()
        assertTrue(rug.estimated)
        assertEquals(.0, rug.center.y - rug.halfSize.y, 1e-8)
        near(Vec3(.4, rug.halfSize.y, .3), rug.halfSize)
        editor.create("Poster")
        tick(false)
        tick(true)
        tick(false, ray(.7, 1.2, .3))
        assertEquals(1.5, editor.cursor!!.z, 1e-8)
        assertTrue(tick(true, ray(.7, 1.2, .3)))
        assertTrue(editor.edits.first().estimated)
    }

    @Test fun invalidGeometryAndControlCharactersCannotChangeTheRoom() {
        assertFalse(editor.create(" "))
        assertFalse(editor.create("Chair\n2"))
        assertFalse(editor.rename(chair, "🪑".repeat(49)))
        assertTrue(editor.rename(chair, "🪑".repeat(48)))
        assertFalse(editor.delete(chair.copy(id = -4)))
        assertFalse(editor.move(chair.copy(id = 9_007_199_254_740_991L)))
        assertFalse(editor.fit(chair.copy(id = 13, center = Vec3(Double.NaN, .4, 2.0))))
        assertTrue(editor.create("Shelf"))
        tick(false)
        tick(true, point = Vec3.ZERO)
        tick(false, point = Vec3(.01, .2, .3))
        assertFalse(tick(true, point = Vec3(.01, .2, .3)))
        tick(false, point = Vec3(20.1, .2, .3))
        assertFalse(tick(true, point = Vec3(20.1, .2, .3)))
        assertNull(editor.preview)
        assertEquals(1, editor.edits.size)
    }

    @Test fun labelsMatchTheRoomUploadUnicodeContract() {
        val forbidden = listOf(
            '\u0000', '\u0009', '\u007F', '\u009F', '\uD800', '\uDC00', '\u2028', '\u2029',
            '\u061C', '\u200E', '\u200F',
        ) + ('\u202A'..'\u202E') + ('\u2066'..'\u2069')
        for (bad in forbidden) {
            val label = "Box" + bad + "1"
            assertFalse("create ${bad.code}", editor.create(label))
            assertFalse("rename ${bad.code}", editor.rename(chair, label))
        }
        assertFalse(editor.create("\uFEFF"))
        assertFalse(editor.canUndo)
        assertTrue(editor.rename(chair, "\uFEFFDesk 🧑‍💻\uFEFF"))
        assertEquals("Desk 🧑‍💻", editor.edits.single().label)
    }

    @Test fun budgetCountsDistinctChangesAndKeepsExistingObjectsEditable() {
        for (id in 1L..32L) assertTrue(editor.rename(chair.copy(id = id), "Seat $id"))
        assertFalse(editor.create("Another"))
        assertFalse(editor.delete(chair.copy(id = 33)))
        assertTrue(editor.rename(chair, "Changed again"))
        assertTrue(editor.delete(chair))
        assertEquals(32, editor.edits.size + editor.deleted.size)
        var undos = 0
        while (editor.undo()) undos++
        assertEquals(32, undos)
    }
}
