package com.companionintelligence.scan.quest.capture

import android.content.Context
import android.content.ContextWrapper
import android.media.Image
import com.companionintelligence.scan.quest.pose.CameraClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PassthroughCameraTest {
    /** The app then asks for android.permission.CAMERA as well (CameraAccess). */
    @Test
    fun remembersThatTheCameraRefusedToOpenForAMissingPermission() {
        val refusing = object : ContextWrapper(RuntimeEnvironment.getApplication()) {
            override fun getSystemService(name: String): Any? =
                if (name == Context.CAMERA_SERVICE) throw SecurityException("no camera permission") else super.getSystemService(name)
        }
        val closed = LinkedBlockingQueue<String>()
        val camera = PassthroughCamera(refusing, object : PassthroughCamera.Listener {
            override fun onCameraOpened(calibration: CameraCalibration, clock: CameraClock) = Unit
            override fun onCameraFrame(image: Image, clock: CameraClock) = Unit
            override fun onCameraClosed(error: String?) { closed += error.orEmpty() }
        })
        assertFalse(camera.openRefused)
        camera.open()
        assertEquals("Camera permission missing: no camera permission", closed.poll(30, TimeUnit.SECONDS))
        assertTrue(camera.openRefused)
    }

    @Test
    fun selectsHighestResolutionUpToPreferredMaxEdge() {
        val offered = listOf(640 to 480, 1280 to 960, 1280 to 1280, 1728 to 1728)
        assertEquals(1728 to 1728, PassthroughCamera.selectPassthroughSize(offered))
    }

    @Test
    fun fallsBackToSmallestOversizedResolutionIfAllExceedCap() {
        val offered = listOf(4032 to 3024, 2048 to 2048)
        assertEquals(2048 to 2048, PassthroughCamera.selectPassthroughSize(offered))
    }

    @Test
    fun returnsNullWhenNoPositiveSizesExist() {
        assertNull(PassthroughCamera.selectPassthroughSize(emptyList()))
        assertNull(PassthroughCamera.selectPassthroughSize(listOf(0 to 960, -1 to 480)))
    }
}
