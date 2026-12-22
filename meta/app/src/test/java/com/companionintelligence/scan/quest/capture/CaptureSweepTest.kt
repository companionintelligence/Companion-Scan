package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureSweepTest {
    private fun pose(yaw: Double, x: Double = 0.0, height: Double = 1.6, pitch: Double = 0.0): RigidPose {
        val q = Quat.fromAxisAngle(Vec3.Y, Math.toRadians(yaw)) * Quat.fromAxisAngle(Vec3.X, Math.toRadians(pitch))
        return RigidPose(Vec3(x, height, 0.0), q)
    }

    @Test
    fun stationarySweepTracksEightHeadingsThenRequestsParallax() {
        var sweep = CaptureSweep().including(pose(0.0, pitch = 50.0), 1)
        assertEquals(0, sweep.directions)
        sweep = sweep.including(pose(179.0), 1).including(pose(-179.0), 1)
        assertEquals(1, sweep.directions)
        assertTrue(sweep.guide().contains("1/8"))
        for (n in 1..7) sweep = sweep.including(pose(179.0 + n * 45, height = 1.0), 1)
        assertEquals(8, sweep.directions)
        assertTrue(sweep.guide().contains("sideways"))
        assertFalse(sweep.including(pose(0.0, .2), 1).translated)
        sweep = sweep.including(pose(0.0, .4), 1)
        assertTrue(sweep.translated)
        assertTrue(sweep.guide().contains("starting corner"))
    }

    @Test
    fun delayedAndDuplicateExposuresCannotAdvanceOrInterruptTheCurrentSweep() {
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        val current = CaptureSweep().including(pose(0.0), 1, 1100.0, lens)
        for (ms in listOf(1000.0, 1100.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals(current, current.including(pose(90.0, .5), 1, ms, lens))
            assertEquals(current, current.including(pose(0.0, pitch = 55.0), 1, ms, lens))
        }
        assertEquals(2, current.including(pose(90.0), 1, 1200.0, lens).directions)
        assertTrue(current.including(pose(0.0, pitch = 55.0), 2, 800.0, lens).angles.down)
    }

    @Test
    fun trackingChangesResetBaselineAndRejectDelayedPoses() {
        val two = CaptureSweep().including(pose(0.0), 1).including(pose(180.0, 1.0), 1)
        assertTrue(two.translated)
        val current = two.including(pose(90.0), 2)
        assertEquals(1, current.directions)
        assertFalse(current.translated)
        assertEquals(current, current.including(pose(180.0, 1.0), 1))
        assertEquals(current, current.including(pose(0.0, Double.NaN), 2))
    }

    @Test
    fun returnToHighAndLowEdgesFromNewLocationsBeforeClosingTheLoop() {
        var s = CaptureSweep()
        assertTrue(s.nextView().contains("floor"))
        s = s.including(pose(0.0, pitch = 55.0), 1)
        assertTrue(s.nextView().contains("ceiling"))
        s = s.including(pose(0.0, pitch = -50.0), 1)
        for (i in 0..7) s = s.including(pose(45.0 * i), 1)
        assertTrue(s.nextView().contains("sideways"))
        s = s.including(pose(0.0, x = .45), 1)
        s = s.including(pose(180.0, height = 1.1, pitch = 45.0), 1)
        assertFalse(s.secondDown)
        assertTrue(s.nextView().contains("table tops"))
        s = s.including(pose(0.0, x = .45, pitch = 45.0), 1)
        assertTrue(s.nextView().contains("ceiling"))
        s = s.including(pose(0.0, x = .45, pitch = -45.0), 1)
        assertTrue(s.nextView().contains("waist-high"))
        s = s.including(pose(0.0, x = .45, pitch = 18.0), 1)
        assertTrue(s.nextView().contains("starting corner"))
        s = s.including(pose(0.0), 2).including(pose(0.0, pitch = 50.0), 1)
        assertFalse(s.angles.down || s.angles.up || s.secondDown || s.secondUp)
    }

    @Test
    fun aGapOnTheLeftWinsOverRevisitingTheRight() {
        val initial = CaptureSweep().including(pose(179.0), 0)
        assertTrue(initial.guide().contains("right"))
        val s = initial.including(pose(-136.0), 0).including(pose(179.0), 0)
        assertTrue(s.guide().contains("left"))
        assertEquals(s, s.including(RigidPose(Vec3.X, Quat(0.0, 0.0, 0.0, 0.0)), 0))
    }

    @Test
    fun arcRequiresContiguousConvergingViewsInOneCameraAndEpoch() {
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        fun centered(i: Int) = pose(-Math.toDegrees(kotlin.math.atan2(.08 * i, 2.0)), .08 * i)
        val seven = (0..6).fold(CaptureSweep()) { s, i -> s.including(centered(i), 2, i * 500.0, lens) }
        assertEquals(7, seven.arc!!.count)
        val done = seven.including(centered(7), 2, 3500.0, lens)
        assertTrue(done.arc!!.complete)
        assertTrue(done.including(pose(90.0), 2, 9000.0, lens).arc!!.complete)
        assertEquals(1, done.including(centered(7), 3, 3500.0, lens).arc!!.count)
        assertEquals(1, seven.including(centered(7), 2, 6000.0, lens).arc!!.count)
        assertEquals(1, seven.including(centered(7), 2, 3500.0, lens.copy(cx = 500.0)).arc!!.count)
        assertEquals(0, seven.including(centered(7), 2, 3500.0, lens.copy(fx = Double.NaN)).arc!!.count)
        val pan = (0..10).fold(CaptureSweep()) { s, i -> s.including(pose(i * 5.0), 2, i * 500.0, lens) }
        assertFalse(pan.arc!!.complete)
        val slide = (0..10).fold(CaptureSweep()) { s, i -> s.including(pose(0.0, .08 * i), 2, i * 500.0, lens) }
        assertFalse(slide.arc!!.complete)
    }

    @Test
    fun arcCenterMustFitTheActualImageIncludingRollAndPrincipalPoint() {
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        fun step(i: Int, roll: Boolean, drift: Boolean): RigidPose {
            val x = i * .08
            val yaw = -Math.toDegrees(kotlin.math.atan2(x, 2.0))
            val camera = pose(yaw + if (drift && i == 4) 8.0 else 0.0, x)
            return if (roll) camera.copy(rotation = camera.rotation * Quat.fromAxisAngle(Vec3.Z, Math.PI / 2)) else camera
        }
        fun arc(k: PinholeIntrinsics, roll: Boolean = false) = (0..7).fold(CaptureSweep()) { s, i ->
            s.including(step(i, roll, true), 2, i * 500.0, k)
        }
        // The same eight-degree deviation fits a wide lens. With a narrow
        // horizontal crop it fits only when the sensor is turned on its side.
        assertTrue(arc(lens).arc!!.complete)
        val narrow = lens.copy(fx = 4000.0)
        assertTrue(arc(narrow, roll = true).arc!!.complete)
        assertFalse(arc(lens.copy(cx = 60.0)).arc!!.complete)
        var cropped = arc(narrow)
        assertFalse(cropped.arc!!.complete)
        assertTrue(cropped.arc!!.hint.contains("same spot centered"))
        for (i in 8..15) cropped = cropped.including(step(i, false, false), 2, i * 500.0, narrow)
        assertTrue(cropped.arc!!.complete)
    }

    @Test
    fun arcCorrectsShortBaselineAndFastMotionWithoutRequestingSmallerSteps() {
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        fun cue(stride: Double, interval: Double): String {
            val sweep = (0..7).fold(CaptureSweep()) { s, i ->
                val x = i * stride
                s.including(pose(-Math.toDegrees(kotlin.math.atan2(x, 2.0)), x), 2, i * interval, lens)
            }
            assertFalse(sweep.arc!!.complete)
            return sweep.arc!!.hint
        }
        assertTrue(cue(.02, 500.0).contains("farther sideways"))
        assertTrue(cue(.08, 200.0).contains("Slow down"))
    }

    @Test
    fun translationNeedsLateralMovementAcrossOverlappingLevelViews() {
        var sweep = CaptureSweep()
        for (i in 0..7) sweep = sweep.including(pose(45.0 * i), 1)
        for (p in listOf(
            pose(0.0).copy(position = Vec3(.4, 1.6, .8)),
            pose(0.0, 4.0), pose(0.0, .4, height = 2.6), pose(22.5, .4), pose(0.0, .4, pitch = 55.0),
        )) {
            assertTrue(sweep.including(p, 1).guide().contains("sideways"))
        }
        val moved = sweep.including(pose(0.0, .4), 1)
        assertTrue(moved.guide().contains("starting corner"))
        assertEquals(CaptureSweep(epoch = 2).including(pose(0.0), 2), moved.including(pose(0.0), 2))
    }

    @Test
    fun twoClustersOfPhotosDoNotMakeAnObjectArc() {
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        fun centered(i: Int) = pose(-Math.toDegrees(kotlin.math.atan2(.08 * i, 2.0)), .08 * i)
        for (path in listOf(
            listOf(0, 1, 2, 3, 4, 5, 6, 12),
            listOf(0, 1, 2, 6, 7, 8, 9, 10),
        )) {
            var s = CaptureSweep()
            path.forEachIndexed { i, offset -> s = s.including(centered(offset), 2, i * 500.0, lens) }
            assertFalse(s.arc!!.complete)
            assertTrue(s.arc!!.hint.contains("smaller steps"))
            for (i in 1..8) s = s.including(centered(path.last() + i), 2, (i + 7) * 500.0, lens)
            assertTrue(s.arc!!.complete)
        }
    }
}
