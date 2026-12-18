package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SceneOverlayTest {
    private val rectangle = listOf(
        Vec3(-0.5, 0.25, 1.0), Vec3(0.5, 0.25, 1.0),
        Vec3(0.5, -0.25, 1.0), Vec3(-0.5, -0.25, 1.0),
    )
    private val wall = RoomPlane(-1L, "Wall", rectangle)
    private val camera = RigidPose(Vec3(2.0, 1.2, -1.0), Quat.fromAxisAngle(Vec3.Y, Math.PI / 2))
    private val node = SceneNode(
        1L, "chair", 0.8f, listOf(0.25f, 0.375f, 0.75f, 0.625f),
        camera.rotation.rotate(Vec3.Z), rectangle.map { camera.rotation.rotate(it * (1.0 / it.length())) },
    )
    private val snapshot = SceneSnapshot(
        10L, 0, RigidPose.IDENTITY, camera, PinholeIntrinsics(100.0, 100.0, 100.0, 100.0, 200, 200), listOf(node),
    )

    private val anchor = Bearing(camera.position, node.centerRay).resolve(node, camera, null)!!

    @Test fun oneUnconfirmedPhotoNeverFlashesAndTheRoomStillRenders() {
        assertTrue(overlayMarks(snapshot, null, emptyList()).isEmpty())
        assertEquals(wall.id, overlayMarks(snapshot, node.id, listOf(wall)).single().id)
    }

    @Test fun boxStaysInStageWithTwelveEdgesAndOnlyThePickedBoxHighlights() {
        val held = snapshot.copy(cameraPose = RigidPose.IDENTITY, nodes = emptyList(), anchors = listOf(anchor))
        val (box, plane) = overlayMarks(held, 1L, listOf(wall))
        assertEquals("Guide · chair", box.text)
        assertTrue(box.selected)
        assertEquals(8, box.path.distinct().size)
        assertEquals(box.path.first(), box.path.last())
        val edges = box.path.zipWithNext()
        assertEquals(12, edges.map { setOf(it.first, it.second) }.distinct().size)
        for ((a, b) in edges) {
            val delta = camera.rotation.inverse().rotate(a - b)
            assertEquals(1, listOf(delta.x, delta.y, delta.z).count { kotlin.math.abs(it) > .001 })
        }
        assertTrue(camera.inverse().transformPoint(box.caption).y > .375)
        assertFalse(plane.selected)
        assertEquals(rectangle + rectangle.first(), plane.path)
        assertEquals("Wall", plane.text)
        assertEquals(1.0, plane.intersect(Vec3.ZERO, Vec3.Z)!!, 1e-8)
    }

    @Test fun gazeUsesAllSidesOfTheRotatedCuboidAndRejectsMisses() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), null, emptyList()).single()
        val front = camera.rotation.rotate(Vec3.Z)
        val right = camera.rotation.rotate(Vec3.X)
        assertEquals(1.5 - anchor.halfSize.z, box.intersect(camera.position, front)!!, 1e-8)
        assertEquals(2 - anchor.halfSize.x, box.intersect(box.center + right * 2.0, -right)!!, 1e-8)
        assertNull(box.intersect(camera.position, -front))
        assertNull(box.intersect(camera.position + right * 2.0, front))
        assertNull(box.intersect(camera.position, Vec3.ZERO))
    }

    @Test fun aSelectedSurfaceOutsideTheNormalBudgetStillRendersWhenTheCameraFrameExpires() {
        val planes = (1..20).map { wall.copy(id = -it.toLong()) }
        val result = overlayMarks(null, -20L, planes)
        assertEquals(16, result.size)
        assertEquals(-20L, result.single { it.selected }.id)
        assertEquals(16, result.map { it.id }.toSet().size)
        assertTrue(overlayMarks(null, 1L, emptyList()).isEmpty())
    }

    @Test fun invalidPathsDoNotReachTheRendererAndAnAlreadyClosedLoopClosesOnlyOnce() {
        val bad = anchor.copy(center = Vec3(Double.NaN, .0, .0))
        val missingCorner = wall.copy(corners = rectangle.take(2))
        val nonFinite = wall.copy(corners = rectangle + Vec3(Double.NaN, 0.0, 0.0))
        val closed = wall.copy(corners = rectangle + rectangle.first())
        val result = overlayMarks(snapshot.copy(anchors = listOf(bad)), null, listOf(missingCorner, nonFinite, closed))
        assertEquals(closed.corners, result.single().path)
    }
}
