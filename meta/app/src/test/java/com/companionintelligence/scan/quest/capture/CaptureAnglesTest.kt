package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureAnglesTest {
    /** OpenXR looks down −Z, with positive pitch looking up. The controller sees Spatial SDK poses. */
    private fun view(pitch: Double, yaw: Double = 0.0): RigidPose {
        val q = Quat.fromAxisAngle(Vec3.Y, Math.toRadians(yaw)) * Quat.fromAxisAngle(Vec3.X, Math.toRadians(pitch))
        return CoordinateConversions.companionScanToSpatial(RigidPose(Vec3.ZERO, q))
    }

    @Test
    fun levelTurnAndSmallNodsDoNotDismissEitherCue() {
        val start = CaptureAngles()
        for (yaw in 0 until 360 step 20) {
            for (pitch in listOf(-34.0, 0.0, 34.0)) {
                assertEquals(start, start.including(view(pitch, yaw.toDouble()), 0))
            }
        }
    }

    @Test
    fun pitchedViewsWorkAtAnyYawAndInEitherOrder() {
        for (yaw in 0 until 360 step 20) {
            val floor = view(-42.0, yaw.toDouble() + 6.0)
            val ceiling = view(41.0, yaw.toDouble() - 6.0)
            val down = CaptureAngles().including(floor, 0)
            val up = CaptureAngles().including(ceiling, 0)
            assertEquals(CaptureAngles(down = true), down)
            assertEquals(CaptureAngles(up = true), up)
            val both = CaptureAngles(down = true, up = true)
            assertEquals(both, down.including(ceiling, 0))
            assertEquals(both, up.including(floor, 0))
        }
    }

    @Test
    fun recenteringForgetsEarlierDirectionsAndRejectsLateSamples() {
        val previous = CaptureAngles(down = true, up = true, epoch = 3)
        assertEquals(CaptureAngles(epoch = 4), previous.including(view(0.0), 4))
        val current = previous.including(view(-42.0), 4)
        assertEquals(CaptureAngles(down = true, epoch = 4), current)
        assertEquals(current, current.including(view(41.0), 3))
    }
}
