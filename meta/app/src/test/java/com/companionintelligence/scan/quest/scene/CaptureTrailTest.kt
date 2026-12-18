package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureTrailTest {
    private val trail = CaptureTrail().apply { begin(3) }
    private val view = TrailView()
    private val lens = PinholeIntrinsics(100.0, 100.0, 100.0, 50.0, 200, 100)
    private val tag = FrameTag("label", .8f, listOf(.5f, 0f, 1f, .5f))
    private val away = Vec3(0.0, 1.5, -1.0)

    private fun wall(id: Long, z: Double) = RoomPlane(id, "Wall", listOf(
        Vec3(-2.0, -1.0, z), Vec3(2.0, -1.0, z), Vec3(2.0, 1.0, z), Vec3(-2.0, 1.0, z),
    ))

    private fun add(t: Long, x: Double = 0.0, epoch: Int = 0, generation: Int = 3) {
        val pose = RigidPose(Vec3.X * x, Quat.IDENTITY)
        trail.accept(generation, t, epoch, pose, lens, listOf(tag), true)
    }

    @Test fun everyEdgeStartsInTheCapturedCameraFrameAndTagsLandOnItsMiniatureImage() {
        val camera = RigidPose(Vec3(1.4, 1.6, -3.0), Quat.fromAxisAngle(Vec3.Y, Math.PI / 2))
        trail.accept(3, 12L, 0, camera, lens, listOf(tag), true)
        val frame = trail.snapshot(0).single()
        assertEquals(camera.position, frame.outline.first())
        assertEquals(camera.position, frame.outline.last())
        assertEquals(8, frame.outline.zipWithNext().map { (a, b) -> setOf(a, b) }.distinct().size)
        val points = frame.outline.distinct().drop(1).map(camera.inverse()::transformPoint)
        assertEquals(4, points.size)
        assertTrue(points.all { it.z in .001..0.06 })
        assertTrue(points[0].x < 0 && points[0].y > 0)
        val dot = camera.inverse().transformPoint(frame.imageDots.single())
        assertEquals(points[0].z, dot.z, 1e-8)
        assertEquals(.5, dot.x / dot.z, 1e-8)
        assertEquals(.25, dot.y / dot.z, 1e-8)
        val draw = view.draw(trail.snapshot(0), emptyList(), away)
        assertEquals(frame.imageDots, draw.imageDots)
        assertTrue(draw.surfaceDots.isEmpty())
    }

    @Test fun onlyActualRoomPolygonsProduceSurfaceHitsAndRevocationRemovesThem() {
        add(1)
        val boundaries = listOf(wall(-1, 2.0), wall(-2, 1.0), wall(-3, .8).copy(extentOnly = true))
        val frames = trail.snapshot(0)
        val dot = view.draw(frames, boundaries, away).surfaceDots.single()
        assertEquals(0.0, (dot - Vec3(.5, .25, 1.0)).length(), 1e-8)
        assertTrue(view.draw(frames, emptyList(), away).surfaceDots.isEmpty())
        assertTrue(view.draw(frames, listOf(wall(-7, -1.0)), away).surfaceDots.isEmpty())
    }

    @Test fun noCalibrationProducesOnlyAPositionMarkerEvenWithTaggedImagesAndALoadedRoom() {
        trail.accept(3, 1L, 0, RigidPose.IDENTITY, lens, listOf(tag), false)
        trail.accept(3, 2L, 0, RigidPose.IDENTITY, lens.copy(fx = Double.NaN), listOf(tag), true)
        trail.accept(3, 3L, 0, RigidPose.IDENTITY, null, emptyList(), true)
        val frames = trail.snapshot(0)
        assertEquals(3, frames.size)
        assertTrue(frames.all { it.imageDots.isEmpty() && it.rays.isEmpty() })
        val drawing = view.draw(frames, listOf(wall(-1L, 1.0)), away)
        assertTrue(drawing.paths.isNotEmpty())
        assertTrue(drawing.surfaceDots.isEmpty())
    }

    @Test fun recenterStopAndRestartRejectInFlightResults() {
        add(2)
        add(1)
        add(2)
        assertEquals(1, trail.snapshot(0).size)
        assertTrue(trail.snapshot(1).isEmpty())
        add(3)
        assertTrue(trail.snapshot(1).isEmpty())
        add(4, epoch = 1)
        assertEquals(4L, trail.snapshot(1).single().timestampNs)
        trail.stop()
        add(5, epoch = 1)
        assertTrue(trail.snapshot(1).isEmpty())
        trail.begin(4)
        add(6, epoch = 1)
        assertTrue(trail.snapshot(1).isEmpty())
        add(7, epoch = 1, generation = 4)
        assertEquals(7L, trail.snapshot(1).single().timestampNs)
    }

    @Test fun markersAppearAfterMovingAwayAndLinksNeverCrossTheWearersEyesOrTrackingGaps() {
        add(1, -.5)
        add(2, .5)
        val frames = trail.snapshot(0)
        assertEquals(1, view.draw(frames, emptyList(), away).paths.size)
        assertEquals(2, view.draw(frames, emptyList(), Vec3.ZERO).paths.size)
        val close = view.draw(frames, emptyList(), Vec3.X * .5)
        assertEquals(frames.first().outline, close.paths.single())
        add(4_000_000_000L, .8)
        assertEquals(2, view.draw(trail.snapshot(0), emptyList(), away).paths.size)
    }

    @Test fun fixedBudgetAndUntaggedCameraCentreRay() {
        val wall = listOf(wall(-1, 1.0))
        trail.accept(3, 0L, 0, RigidPose.IDENTITY, lens, emptyList(), true)
        assertEquals(Vec3.Z, view.draw(trail.snapshot(0), wall, Vec3.ZERO).surfaceDots.single())
        repeat(200) { i ->
            add(i + 1L, x = i * .15)
            view.draw(trail.snapshot(0), wall, away)
        }
        val frames = trail.snapshot(0)
        assertEquals(CaptureTrail.MAX_FRAMES, frames.size)
        assertEquals(200L, frames.last().timestampNs)
        val drawing = view.draw(frames, wall, away)
        assertEquals(TrailView.MAX_DOTS, drawing.imageDots.size)
        assertTrue(drawing.surfaceDots.isEmpty())
        assertTrue(drawing.paths.size <= TrailView.MAX_PATHS)
        assertTrue(drawing.paths.flatten().all { it.isFinite() })
    }
}
