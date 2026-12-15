package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    @Test fun bearingsStayOnTheirOriginalCameraRaysAndOnlyThePickedBoxHighlights() {
        val (box, plane) = overlayMarks(snapshot, 1L, listOf(wall))
        assertEquals("2D · chair", box.text)
        assertTrue(box.selected)
        assertEquals(5, box.path.size)
        assertEquals(box.path.first(), box.path.last())
        for (i in rectangle.indices) {
            val local = camera.inverse().transformPoint(box.path[i])
            assertEquals(0.0, (local - rectangle[i] * 1.5).length(), 1e-8)
        }
        assertTrue(camera.inverse().transformPoint(box.caption).y > 0.375)
        assertFalse(plane.selected)
        assertEquals(rectangle + rectangle.first(), plane.path)
        assertEquals("Wall", plane.text)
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
        val bad = node.copy(cornerRays = listOf(Vec3.ZERO) + node.cornerRays.drop(1))
        val missingCorner = wall.copy(corners = rectangle.take(2))
        val nonFinite = wall.copy(corners = rectangle + Vec3(Double.NaN, 0.0, 0.0))
        val closed = wall.copy(corners = rectangle + rectangle.first())
        val result = overlayMarks(snapshot.copy(nodes = listOf(bad)), null, listOf(missingCorner, nonFinite, closed))
        assertEquals(closed.corners, result.single().path)
    }
}
