package com.companionintelligence.scan.androidxr.probe

import android.graphics.ImageFormat
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.media.Image
import android.os.HandlerThread
import android.util.Size
import com.companionintelligence.scan.quest.pose.CameraClock
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowCameraCharacteristics
import org.robolectric.shadows.ShadowCameraManager
import org.robolectric.shadows.StreamConfigurationMapBuilder
import java.util.Collections
import java.util.concurrent.Executor

/** The camera's lifetime on Robolectric's Camera2, with a camera that opens when the test says so. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [AuraCameraTest.SlowCameraManager::class])
class AuraCameraTest {
    /** Holds what the camera service answers to an open, which on the glasses can come after the person has stopped. */
    @Implements(CameraManager::class)
    class SlowCameraManager : ShadowCameraManager() {
        @Implementation(minSdk = 34, maxSdk = 34)
        public override fun openCameraDeviceUserAsync(
            id: String, callback: CameraDevice.StateCallback, executor: Executor, uid: Int, oomScoreOffset: Int, portrait: Boolean,
        ): CameraDevice = super.openCameraDeviceUserAsync(
            id, callback, { answer -> answers.add { executor.execute(answer) } }, uid, oomScoreOffset, portrait,
        ).also { devices += it }
    }

    private companion object {
        val answers: MutableList<() -> Unit> = Collections.synchronizedList(mutableListOf())
        val devices: MutableList<CameraDevice> = Collections.synchronizedList(mutableListOf())
    }

    private val opened = Collections.synchronizedList(mutableListOf<CameraFacts>())
    private val said = Collections.synchronizedList(mutableListOf<String>())
    private val camera = AuraCamera(RuntimeEnvironment.getApplication(), object : AuraCamera.Listener {
        override fun onCameraOpened(facts: CameraFacts, clock: CameraClock) {
            opened += facts
        }

        override fun onCameraFrame(image: Image, frameRealtimeNs: Long, arrivalRealtimeNs: Long) = Unit

        override fun onCaptureTiming(timing: CaptureTiming) = Unit

        override fun onCameraState(message: String, isError: Boolean) {
            said += message
        }
    })
    private val thread = Thread.getAllStackTraces().keys.filterIsInstance<HandlerThread>().single { it.name == "aura-camera" && it.isAlive }
    private val looper = shadowOf(thread.looper)

    @Before
    fun setUp() {
        answers.clear()
        devices.clear()
        val camera0 = ShadowCameraCharacteristics.newCameraCharacteristics()
        shadowOf(camera0).apply {
            set(CameraCharacteristics.LENS_FACING, CameraMetadata.LENS_FACING_BACK)
            set(
                CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES,
                intArrayOf(CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE),
            )
            set(
                CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP,
                StreamConfigurationMapBuilder.newBuilder().addOutputSize(ImageFormat.YUV_420_888, Size(1920, 1080)).build(),
            )
        }
        shadowOf(RuntimeEnvironment.getApplication().getSystemService(CameraManager::class.java)).addCamera("0", camera0)
        camera.open(CameraChoice.DEFAULT_SIZE)
        looper.idle()
        assertEquals("asked for camera 0, which has not opened yet", 1, answers.size)
    }

    @After
    fun tearDown() {
        camera.shutdown()
        thread.join(5_000)
    }

    /** The camera service's answer to the open. */
    private fun answer() = answers.removeAt(0)()

    /** Whether the app has let go of the camera. */
    private fun closed() =
        runCatching { devices.single().createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW) }.exceptionOrNull() is IllegalStateException

    @Test
    fun aCameraThatOpensInTimeStreams() {
        answer()
        looper.idle()
        assertEquals("0", opened.single().id)
        assertEquals(listOf("Camera 0 streaming 1920x1080"), said)
        assertFalse(closed())
        camera.close()
        looper.idle()
        assertTrue(closed())
    }

    @Test
    fun aCameraThatOpensAfterAStopIsClosedAgain() {
        camera.close()
        looper.idle()
        answer()
        looper.idle()
        assertTrue("left open", closed())
        assertTrue(opened.isEmpty())
        assertTrue(said.toString(), said.isEmpty())
    }

    @Test
    fun aCameraThatOpensAfterItsThreadHasEndedIsClosedAgain() {
        camera.shutdown()
        thread.join(5_000)
        assertFalse(thread.isAlive)
        answer()
        assertTrue("left open", closed())
        assertTrue(opened.isEmpty())
        assertTrue(said.toString(), said.isEmpty())
    }

    @Test
    fun aStopBeforeTheSessionIsReadyIsNotAnError() {
        // In this order: the camera opens and asks for its session, the stop, the session.
        looper.pause()
        answer()
        camera.close()
        looper.idle()
        looper.unPause()
        assertTrue("left open", closed())
        assertTrue(said.toString(), said.isEmpty())
    }

    @Test
    fun aCameraLostAsItOpensIsReported() {
        devices.single().close()
        answer()
        looper.idle()
        assertEquals(listOf("createCaptureSession: IllegalStateException: CameraDevice was already closed"), said)
    }
}
