package com.companionintelligence.scan.androidxr.probe

import com.companionintelligence.scan.quest.capture.CaptureSweep
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomGuideTest {
    @Test
    fun openXrCameraPitchHasTheCorrectSignAfterMirroringToSpatial() {
        fun camera(pitch: Double): RigidPose {
            val device = RigidPose(Vec3(0.0, 1.5, 0.0), Quat.fromAxisAngle(Vec3.X, Math.toRadians(pitch)))
            val keyframe = AndroidXrConversions.keyframePose(device, CoordinateConversions.headFromCamera(null, null))
            return CoordinateConversions.companionScanToSpatial(keyframe)
        }
        val up = CaptureSweep().including(camera(45.0), 0)
        assertTrue(up.angles.up && !up.angles.down)
        assertTrue(up.nextView().contains("floor"))
        val both = up.including(camera(-45.0), 0)
        assertTrue(both.angles.up && both.angles.down)
        assertTrue(both.nextView().contains("wall"))
    }
}
