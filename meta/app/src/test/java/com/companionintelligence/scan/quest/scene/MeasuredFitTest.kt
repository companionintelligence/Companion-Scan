package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag
import org.junit.Assert.*
import org.junit.Test

class MeasuredFitTest {
    private val floor = RoomPlane(-1, "Floor", listOf(
        Vec3(-3.0, 0.0, -1.0), Vec3(-3.0, 0.0, 4.0),
        Vec3(3.0, 0.0, 4.0), Vec3(3.0, 0.0, -1.0),
    ))
    private val eye = Vec3(0.0, .5, 0.0)
    private val wall = RoomPlane(-2, "Wall", listOf(
        Vec3(-2.0, 0.0, 2.0), Vec3(-2.0, 3.0, 2.0),
        Vec3(2.0, 3.0, 2.0), Vec3(2.0, 0.0, 2.0),
    ))
    private val room = listOf(floor, wall)
    private val k = PinholeIntrinsics(500.0, 500.0, 500.0, 500.0, 1000, 1000)
    private val graph = SceneGraph().apply { begin(1) }
    private val chair = FrameTag("chair", .8f, listOf(.35f, .25f, .65f, .75f))
    private val box = SceneAnchor(1, "chair", .8f, true, eye + Vec3.Z * 1.85, Quat.IDENTITY, Vec3(.3, .5, .3))

    private fun frame(t: Long, tag: FrameTag = chair, e: Int = 0, x: Double = .0): SceneSnapshot {
        graph.observe(1, t, e, RigidPose(eye + Vec3.X * x, Quat.IDENTITY), RigidPose.IDENTITY, k, listOf(tag))
        return graph.snapshot(t)!!
    }

    private fun panel(z: Double, w: Float = .30f, reversed: Boolean = false): RoomMesh {
        val local = floatArrayOf(-w, 0f, 0f, w, 0f, 0f, w, 1f, 0f, -w, 1f, 0f)
        val order = intArrayOf(0, 1, 2, 0, 2, 3)
        if (reversed) order.reverse()
        return RoomMesh.freeze(local, order, RigidPose(Vec3.Z * z, Quat.IDENTITY))!!
    }

    @Test fun translatedMeshQueriesAreTwoSidedAndStayInStage() {
        for (back in listOf(false, true)) {
            val mesh = panel(1.25, reversed = back)
            assertEquals(1.25, mesh.hit(eye, Vec3.Z)!!, 1e-6)
            assertEquals(.75, mesh.hit(eye + Vec3.Z * 2.0, -Vec3.Z)!!, 1e-6)
            assertNull(mesh.hit(eye, -Vec3.Z))
            assertNull(mesh.hit(eye + Vec3.X * .5, Vec3.Z))
            assertNull(mesh.hit(eye, Vec3.X))
        }
    }

    @Test fun meshBoundsPreferClosestSurfaceWithoutReorderingExport() {
        val vertices = mutableListOf<Float>()
        val indices = mutableListOf<Int>()
        for (n in 1..40) {
            val first = vertices.size / 3
            val z = if (n == 37) .7f else n / 10f + 1
            vertices += listOf(-1f, 0f, z, 1f, 0f, z, 0f, 1f, z)
            indices += listOf(first, first + 1, first + 2)
        }
        val mesh = RoomMesh.freeze(vertices.toFloatArray(), indices.toIntArray(), RigidPose.IDENTITY)!!
        val before = mesh.document(1)
        assertEquals(.7, mesh.hit(eye, Vec3.Z)!!, 1e-6)
        assertEquals(before, mesh.document(1))
    }

    @Test fun onePhotoOrRepeatedWeakScoresNeverMakeAnObjectEvenWithMeasuredSupport() {
        graph.room(0, room, panel(1.0))
        repeat(8) {
            val snap = frame(it + 1L, chair.copy(confidence = .41f))
            assertTrue(snap.anchors.isEmpty())
            assertEquals(1, snap.nodes.size)
        }
        graph.begin(1)
        graph.room(0, room, panel(1.0))
        assertTrue(frame(10).anchors.isEmpty())
        val anchored = frame(11).anchors.single()
        assertEquals(1, graph.fitCounts().surfaces)
        assertTrue(anchored.estimated)
        assertEquals(.6, anchored.halfSize.x * 2, 1e-5)
        assertEquals(1.0, anchored.center.z - anchored.halfSize.z, 1e-5)
        assertEquals(0.0, anchored.center.y - anchored.halfSize.y, 1e-5)
    }

    @Test fun singleTriangleSliverCannotPromoteAndBareWallCannotConfirmAChair() {
        graph.room(0, room, panel(1.0, .025f))
        frame(1)
        assertFalse(frame(2).anchors.single().estimated)
        graph.room(0, room, panel(2.0, 1f))
        assertNull(graph.snapshot(2))
        repeat(5) { assertTrue(frame(it + 3L).anchors.isEmpty()) }
        assertEquals("chair", graph.history().first().nodes.single().label)
        assertEquals(5, graph.fitCounts().rejected)
        graph.stop()
        assertEquals(SceneGraph.FitCounts(0, 0, 0), graph.fitCounts())
    }

    @Test fun cabinetIsNotAChairButMayHaveACupInFrontOfIt() {
        val cabinet = wall.copy(label = "Storage")
        graph.room(0, listOf(floor, cabinet), panel(2.0, 1f))
        repeat(3) { assertTrue(frame(it + 1L).anchors.isEmpty()) }
        graph.room(0, listOf(floor, cabinet), panel(1.0))
        val cup = FrameTag("cup", .82f, listOf(.47f, .45f, .53f, .55f))
        frame(10, cup)
        val actual = frame(11, cup).anchors.single()
        assertTrue(actual.estimated)
        assertEquals(.5, actual.center.y, .001)
        assertEquals("cup", actual.label)
    }

    @Test fun flatPanelContinuingBeyondDetectionIsNotASeat() {
        val full = RoomMesh.freeze(floatArrayOf(
            -1f, -1f, 1f, 1f, -1f, 1f, 1f, 2f, 1f, -1f, 2f, 1f,
        ), intArrayOf(0, 1, 2, 0, 2, 3), RigidPose.IDENTITY)!!
        graph.room(0, room, full)
        repeat(4) { assertTrue(frame(it + 1L).anchors.isEmpty()) }
    }

    @Test fun aLowCounterEndsBelowTheTopProbeButExtendsWellBeyondBothSides() {
        graph.room(0, room, panel(1.0, 1f))
        repeat(3) { assertTrue(frame(it + 1L).anchors.isEmpty()) }
        graph.room(0, room, panel(1.0, .4f))
        frame(5)
        assertTrue(frame(6).anchors.single().estimated)
    }

    @Test fun floorDoesNotExtendAcrossANotchAndPartialFloorIsNotAWall() {
        val notch = floor.copy(corners = listOf(
            Vec3(-2.0, 0.0, -1.0), Vec3(-2.0, 0.0, 3.0), Vec3(-.5, 0.0, 3.0),
            Vec3(-.5, 0.0, .7), Vec3(2.0, 0.0, .7), Vec3(2.0, 0.0, -1.0),
        ))
        val evidence = RoomEvidence(0, listOf(notch, wall), panel(1.0))
        assertNull(evidence.fit(box, eye))
        assertNotNull(evidence.fit(box, eye, measuredFace = true))
        assertNull(evidence.fit(box.copy(center = eye + Vec3.Z * 2.4), eye, measuredFace = true))
        assertNull(evidence.fit(box.copy(center = box.center + Vec3.Y), eye, measuredFace = true))
        assertEquals(6, notch.corners.size)
    }

    @Test fun shortWallClipsOneSideOnlyAndColliderMovesWithIt() {
        val evidence = RoomEvidence(0, room, null)
        val result = evidence.fit(box, eye)!!
        assertEquals(1.995, result.center.z + result.halfSize.z, 1e-6)
        assertEquals(1.55, result.intersect(eye, Vec3.Z)!!, 1e-6)
        assertTrue(result.wireframe().all { it.z < 2.0 })
        assertFalse(box.copy(halfSize = Vec3(.6, .96, .3)).plausible())
        assertFalse(box.copy(label = "cup").plausible())
        assertTrue(box.plausible())
    }

    @Test fun coincidentDetectionsStayInPhotoHistoryButUseOnlyOneMarker() {
        graph.room(0, room, panel(1.0))
        val head = RigidPose(eye, Quat.IDENTITY)
        for (t in 1L..3L) graph.observe(1, t, 0, head, RigidPose.IDENTITY, k, listOf(chair, chair))
        val snap = graph.snapshot(3)!!
        assertEquals(2, snap.nodes.size)
        assertEquals(1, snap.anchors.size)
        assertEquals(1, graph.fitCounts().duplicates)
    }

    @Test fun aSelectedGuideCannotBypassRoomOrSizeChecks() {
        graph.room(0, room, null)
        val giant = chair.copy(bbox = listOf(0f, 0f, 1f, 1f))
        frame(1, giant)
        assertTrue(frame(2, giant).anchors.isEmpty())
        val storage = wall.copy(label = "Storage", corners = wall.corners.map { it - Vec3.Z })
        graph.room(0, listOf(floor, storage), null)
        frame(3)
        assertTrue(frame(4).anchors.isEmpty())
        assertFalse(box.copy(label = "phone", estimated = false).plausible())
    }

    @Test fun aRefinedWallClipsHeldBoxesEvenWhenThereAreNoDetections() {
        val mesh = panel(1.0)
        graph.room(0, room, mesh)
        frame(1)
        val first = frame(2).anchors.single()
        val closer = wall.copy(corners = wall.corners.map { it - Vec3.Z * .75 })
        graph.room(0, listOf(floor, closer), mesh)
        graph.observe(1, 3, 0, RigidPose(eye, Quat.IDENTITY), RigidPose.IDENTITY, k, emptyList())
        val updated = graph.snapshot(3)!!.anchors.single()
        assertEquals(first.id, updated.id)
        assertTrue(first.center.z + first.halfSize.z > 1.25)
        assertEquals(1.245, updated.center.z + updated.halfSize.z, 1e-6)
    }

    @Test fun movingAlongAPanelDoesNotPullItsFrontTowardsTheWearer() {
        graph.room(0, room, panel(1.0))
        frame(1, chair.copy(bbox = listOf(.375f, .25f, .625f, .75f)))
        val snapshot = frame(2, chair.copy(bbox = listOf(.3125f, .25f, .5625f, .75f)), x = .125)
        val actual = snapshot.anchors.single()
        assertEquals(1.0, actual.center.z - actual.halfSize.z, 1e-5)
        val editor = BoxEditor().apply { reset(0) }
        assertEquals(listOf("chair"), snapshot.liveLabels(editor))
        assertTrue(editor.rename(actual, "Seat"))
        assertEquals(listOf("Seat"), snapshot.liveLabels(editor))
        assertTrue(editor.delete(editor.edits.single()))
        assertTrue(snapshot.liveLabels(editor).isEmpty())
        assertEquals("chair", snapshot.nodes.single().label)
    }

    @Test fun aBriefLossCanRestoreTheSameMeshButNotAReplacementOrWithdrawnMesh() {
        val original = panel(1.0)
        for (next in listOf(original, panel(1.0), null)) {
            graph.begin(1)
            graph.room(0, room, original)
            frame(1)
            val held = frame(2).anchors.single()
            assertTrue(held.estimated)
            graph.room(0, emptyList(), null)
            graph.room(0, room, next)
            graph.observe(1, 3, 0, RigidPose(eye, Quat.IDENTITY), RigidPose.IDENTITY, k, emptyList())
            val restored = graph.snapshot(3)!!.anchors
            if (next === original) assertEquals(held.id, restored.single().id)
            else assertTrue(restored.isEmpty())
        }
    }

    @Test fun meshIsUsedOnlyForTheMatchingRoomAndInterval() {
        val offer = RoomOffer("https://example.org", null to "test", 0, room, mesh = { panel(1.0) })
        assertNull(offer.approve(0, room, true, false)!!.fittingMesh)
        val approved = offer.approve(0, room, true, true)!!
        graph.room(0, room, approved.fittingMesh)
        frame(1)
        assertTrue(frame(2).anchors.single().estimated)
        graph.room(1, room, null)
        assertNull(graph.snapshot(2))
        frame(3, e = 1)
        assertFalse(frame(4, e = 1).anchors.single().estimated)
        graph.room(1, listOf(floor.copy(id = -10L)), null)
        assertNull(graph.snapshot(4))
        graph.stop()
        graph.room(1, room, approved.fittingMesh)
        assertNull(graph.snapshot(5))
    }
}
