package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.PixelRegion
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HandTraceTest {
    private val lens = PinholeIntrinsics(600.0, 600.0, 320.0, 240.0, 640, 480)
    private val camera = RigidPose(Vec3(0.0, 0.0, 0.0), Quat.IDENTITY)
    private val cut = PixelRegion(128, 96, 384, 288)

    /** In the middle of the cut; in the picture left of the cut; below the picture. */
    private val ahead = Vec3(0.0, 0.0, 0.5)
    private val beside = Vec3(-0.9, 0.0, 2.0)
    private val below = Vec3(0.0, -0.8, 0.3)

    private val trace = HandTrace()

    private fun add(ms: Long, left: Vec3? = null, right: Vec3? = null, epoch: Int = 1) =
        trace.add(epoch, ms * 1_000_000, left, right)

    private fun shows(ms: Long) = trace.shows(ms * 1_000_000, camera, lens, cut)

    @Test
    fun aTrackedHandCountsWhereItWasAroundTheFrame() {
        assertNull("nothing was recorded", shows(1000))
        add(1000, left = ahead)
        assertEquals(true, shows(1200))
        assertNull("too long after the last sample", shows(1400))
        assertNull("too long before the first", shows(500))
        add(2000, left = beside, right = below)
        assertEquals("both hands are outside the cut", false, shows(2000))
    }

    @Test
    fun aHandLostInThePictureCountsAnywhereInItUntilItIsTrackedAgain() {
        add(1000, right = beside)
        add(2000)
        assertEquals("it may have moved anywhere in the picture", true, shows(2000))
        add(20_000)
        assertEquals(true, shows(20_000))
        add(21_000, right = below)
        assertEquals("tracked again, out of the picture", false, shows(21_000))
    }

    @Test
    fun aHandLostOutOfThePictureDoesNotCount() {
        add(1000, left = below)
        add(1100)
        assertEquals(false, shows(1100))
    }

    @Test
    fun aHandLostLongEnoughIsGoneAndANewOriginForgetsEveryPlace() {
        add(1000, right = beside)
        add(2000)
        add(32_100)
        assertEquals(false, shows(32_100))
        add(33_000, left = ahead)
        add(33_100, epoch = 2)
        assertEquals("the old places are in the old scene", false, shows(33_100))
        trace.clear()
        assertNull(shows(33_100))
    }
}
