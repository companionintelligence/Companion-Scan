package com.companionintelligence.scan.quest.capture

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
    fun trackingChangesResetBaselineAndRejectDelayedPoses() {
        val two = CaptureSweep().including(pose(0.0), 1).including(pose(180.0, 1.0), 1)
        assertTrue(two.translated)
        val current = two.including(pose(90.0), 2)
        assertEquals(1, current.directions)
        assertFalse(current.translated)
        assertEquals(current, current.including(pose(180.0, 1.0), 1))
        assertEquals(current, current.including(pose(0.0, Double.NaN), 2))
    }
}
