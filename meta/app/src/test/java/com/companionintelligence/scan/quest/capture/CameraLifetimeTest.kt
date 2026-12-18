package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CameraTimestampSource
import com.companionintelligence.scan.quest.pose.ClockOffsets
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PixelRect
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.vision.VisionModel
import com.companionintelligence.scan.quest.vision.VisionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CameraLifetimeTest {
    @Test fun onlyAStalledOpeningCanTimeOutAndALateImageCannotClearTheError() {
        val closed = mutableListOf<String?>()
        val lifetime = CameraLifetime { closed += it }
        val first = lifetime.generation
        assertTrue(lifetime.expireOpening(first))
        assertEquals(1, closed.size)
        assertTrue(closed.single()?.contains("Retry") == true)
        lifetime.firstFrame(first) { error("stale frame") }
        assertFalse(lifetime.expireOpening(first))
        val retry = lifetime.generation
        lifetime.firstFrame(retry) {}
        assertFalse(lifetime.expireOpening(retry))
        assertEquals(1, closed.size)
    }

    @Test
    fun pauseAndRetryRequireFreshFramesAndIgnoreRetiredCameraCallbacks() {
        val vision = object : VisionModel {
            override val status = VisionStatus.NotInstalled("unused")
            override fun load() {}
            override fun analyze(frame: YuvFrame) = null
            override fun close() {}
        }
        val lens = CameraCalibration(
            cameraId = "left", cameraSource = 0, cameraPosition = 0, lensFacing = "BACK", hardwareLevel = "FULL",
            lensPoseTranslation = null, lensPoseRotation = null, lensPoseReference = "UNDEFINED",
            intrinsicCalibration = floatArrayOf(850f, 850f, 640f, 480f, 0f), distortion = null,
            availableFocalLengths = floatArrayOf(), physicalSizeMm = null, pixelArraySize = 1280 to 960,
            preCorrectionActiveArray = PixelRect(0, 0, 1280, 960), activeArray = PixelRect(0, 0, 1280, 960),
            timestampSource = CameraTimestampSource.REALTIME, sensorOrientation = 0, streamWidth = 1280, streamHeight = 960,
        )
        val clock = CameraClock(lens.timestampSource, ClockOffsets { 0L })
        KeyframeUploader().use { uploader ->
            val capture = CaptureController(PoseRingBuffer(), EpochTracker(), uploader, vision)
            try {
                val life = CameraLifetime(capture::onCameraClosed)
                fun assertWaiting() {
                    assertNull(capture.calibration)
                    assertNull(capture.status().clock)
                    assertEquals("The camera is not open yet", capture.refusal(upload = true))
                    assertEquals("The camera is not open yet", capture.start(upload = false, datasetDir = null))
                }
                val first = life.generation
                assertWaiting()
                life.firstFrame(first) { capture.onCameraOpened(lens, clock) }
                assertNull(capture.refusal(upload = true))
                life.close()
                life.firstFrame(first) { capture.onCameraOpened(lens, clock) }
                assertWaiting()
                assertFalse(capture.status().cameraError)

                val resumed = life.generation
                life.firstFrame(resumed) { capture.onCameraOpened(lens, clock) }
                life.close(resumed, "Camera disconnected")
                assertWaiting()
                assertTrue(capture.status().cameraError)
                life.close() // explicit retry
                val fresh = lens.copy()
                life.firstFrame(life.generation) { capture.onCameraOpened(fresh, clock) }
                life.close(resumed, "stale error")
                life.firstFrame(resumed) { capture.onCameraOpened(lens, clock) }
                assertSame(fresh, capture.calibration)
                assertEquals(clock.label, capture.status().clock)
                assertFalse(capture.status().cameraError)
                assertNull(capture.refusal(upload = true))
            } finally {
                capture.shutdown()
            }
        }
    }
}
