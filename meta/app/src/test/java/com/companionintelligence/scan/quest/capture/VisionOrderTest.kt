package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CameraTimestampSource
import com.companionintelligence.scan.quest.pose.ClockOffsets
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PixelRect
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.vision.FrameTag
import com.companionintelligence.scan.quest.vision.VisionModel
import com.companionintelligence.scan.quest.vision.VisionResult
import com.companionintelligence.scan.quest.vision.VisionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A keyframe waiting for a frame's tags gets them before the pinched object's picture is taken from that frame. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class VisionOrderTest {
    @Test
    fun theTagsDoNotWaitForThePinchedObjectsPicture() {
        val tag = FrameTag("cup", 0.9f, listOf(0.1f, 0.1f, 0.5f, 0.5f))
        val vision = object : VisionModel {
            override val status = VisionStatus.Ready("test", "image", "boxes")
            override val tagsFrames = true
            override fun load() = Unit
            override fun analyze(frame: YuvFrame) = VisionResult("1 suggestion", 1, listOf(tag), emptyList())
            override fun close() = Unit
        }
        val lens = CameraCalibration(
            cameraId = "left", cameraSource = 0, cameraPosition = 0, lensFacing = "BACK", hardwareLevel = "FULL",
            lensPoseTranslation = null, lensPoseRotation = null, lensPoseReference = "UNDEFINED",
            intrinsicCalibration = floatArrayOf(850f, 850f, 640f, 480f, 0f), distortion = null,
            availableFocalLengths = floatArrayOf(), physicalSizeMm = null, pixelArraySize = 1280 to 960,
            preCorrectionActiveArray = PixelRect(0, 0, 1280, 960), activeArray = PixelRect(0, 0, 1280, 960),
            timestampSource = CameraTimestampSource.REALTIME, sensorOrientation = 0, streamWidth = 1280, streamHeight = 960,
        )
        val taking = CountDownLatch(1)
        val release = CountDownLatch(1)
        KeyframeUploader().use { uploader ->
            val capture = CaptureController(PoseRingBuffer(), EpochTracker(), uploader, vision)
            try {
                capture.onCameraOpened(lens, CameraClock(lens.timestampSource, ClockOffsets { 0L }))
                assertNull(capture.start(upload = false, datasetDir = null))
                // Its deadline has passed, so the next frame ends it, and the answer holds the thread as a slow cut would.
                capture.requestCrop(CropRequest(1, deadlineNs = 0) {
                    taking.countDown()
                    release.await(10, TimeUnit.SECONDS)
                })
                val plane = YuvPlane(ByteArray(1), 1, 1)
                // Generation 1: this is the first walk.
                val tags = capture.handToVision(YuvFrame(640, 480, 0, 1_000, plane, plane, plane), 1, lens)!!
                assertTrue(taking.await(5, TimeUnit.SECONDS))
                assertEquals(listOf(tag), tags.get(1, TimeUnit.SECONDS))
            } finally {
                release.countDown()
                capture.shutdown()
            }
        }
    }
}
