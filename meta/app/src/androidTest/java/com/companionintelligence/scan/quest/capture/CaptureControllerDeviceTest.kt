package com.companionintelligence.scan.quest.capture

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Paint
import android.graphics.RectF
import android.media.Image
import android.media.ImageReader
import android.media.ImageWriter
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.companionintelligence.scan.quest.CUPS
import com.companionintelligence.scan.quest.bundledDetector
import com.companionintelligence.scan.quest.photo
import com.companionintelligence.scan.quest.picture
import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CameraTimestampSource
import com.companionintelligence.scan.quest.pose.ClockOffsets
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PixelRect
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.pose.PoseTimeSource
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.report
import com.companionintelligence.scan.quest.scene.SceneNode
import com.companionintelligence.scan.quest.scene.SceneSnapshot
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.vision.VisionStatus
import com.companionintelligence.scan.quest.yuvFrame
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.Closeable
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * A pinch's picture from end to end, on frames written through an ImageWriter as the camera would deliver them, with
 * the bundled detector and no upload: cut out while no one is in view, and kept back while someone is.
 */
@RunWith(AndroidJUnit4::class)
class CaptureControllerDeviceTest {
    @Test
    fun aCupWithNoOneInViewIsCutOut() {
        val cup = yuvFrame(cover(photo("coffee.png")))
        Walk().use { walk ->
            val node = walk.findCup(cup)
            val result = walk.pinch(node.id, cup, seconds = 20)
            assertTrue("expected a picture, got $result", result is CropResult.Picture)
            val jpeg = (result as CropResult.Picture).jpeg
            val cut = requireNotNull(BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size))
            report("picture ${cut.width}×${cut.height}, ${jpeg.size} bytes")
            // Every frame is the same, so the frame it was cut from has the box found above.
            val region = requireNotNull(ObjectCrop.region(node.bbox, WIDTH, HEIGHT))
            assertEquals(region.width to region.height, cut.width to cut.height)
        }
    }

    @Test
    fun someoneInViewKeepsThePictureBack() {
        val table = cover(photo("coffee.png"))
        val astronaut = photo("astronaut.png")
        val cup = yuvFrame(table)
        Walk().use { walk ->
            val node = walk.findCup(cup)
            val person = yuvFrame(heldUp(astronaut, table, node.bbox))
            walk.show(person)
            val result = walk.pinch(node.id, person, seconds = 8)
            assertEquals(CropResult.Refused(CropRefusal.PERSON), result)
        }
    }

    @Test
    fun aHandByTheCupKeepsThePictureBack() {
        val cup = yuvFrame(cover(photo("coffee.png")))
        Walk().use { walk ->
            val node = walk.findCup(cup)
            walk.reachFor(node)
            // No one is in the picture: only the tracked hand can keep it back.
            val result = walk.pinch(node.id, cup, seconds = 8)
            assertEquals(CropResult.Refused(CropRefusal.PERSON), result)
        }
    }

    /** [photo] scaled to cover a camera frame, losing as much from one side as from the other. */
    private fun cover(photo: Bitmap): Bitmap = picture(WIDTH, HEIGHT) {
        val scale = maxOf(WIDTH.toFloat() / photo.width, HEIGHT.toFloat() / photo.height)
        val left = (WIDTH - photo.width * scale) / 2
        val top = (HEIGHT - photo.height * scale) / 2
        val target = RectF(left, top, left + photo.width * scale, top + photo.height * scale)
        drawBitmap(photo, null, target, Paint(Paint.FILTER_BITMAP_FLAG))
    }

    /** [table] with a picture of the [astronaut] held up over the middle of [box] (normalized XYXY). */
    private fun heldUp(astronaut: Bitmap, table: Bitmap, box: List<Float>): Bitmap {
        val (left, top, right, bottom) = box
        val side = (0.6f * minOf((right - left) * WIDTH, (bottom - top) * HEIGHT)).coerceIn(320f, HEIGHT.toFloat())
        val x = ((left + right) / 2 * WIDTH - side / 2).coerceIn(0f, WIDTH - side)
        val y = ((top + bottom) / 2 * HEIGHT - side / 2).coerceIn(0f, HEIGHT - side)
        return picture(WIDTH, HEIGHT) {
            drawBitmap(table, 0f, 0f, null)
            drawBitmap(astronaut, null, RectF(x, y, x + side, y + side), Paint(Paint.FILTER_BITMAP_FLAG))
        }
    }

    /**
     * A capture with no upload, with the head held still and no hand tracked until [reachFor], fed frames through an
     * ImageWriter and ImageReader as Camera2 would.
     */
    private class Walk : Closeable {
        private val poses = PoseRingBuffer()
        private val epochs = EpochTracker()
        private val uploader = KeyframeUploader()
        private val vision = bundledDetector()
        private val capture = CaptureController(poses, epochs, uploader, vision)
        private val clock = CameraClock(CameraTimestampSource.REALTIME, ClockOffsets { 0L })
        private val reader = ImageReader.newInstance(WIDTH, HEIGHT, ImageFormat.YUV_420_888, 2)
        private val writer = ImageWriter.newInstance(reader.surface, 2)
        /** When the latest frames were taken, newest last. */
        private val sent = ArrayDeque<Long>()
        private val running = AtomicBoolean(true)
        /** Where the right hand is tracked, in the scene; null while it is not. */
        @Volatile private var hand: Vec3? = null
        /** What the app's render loop records: head poses and hands. */
        private val tracking = thread(name = "tracking") {
            val head = RigidPose(Vec3(0.0, 1.5, 0.0), Quat.IDENTITY)
            while (running.get()) {
                val now = SystemClock.elapsedRealtimeNanos()
                poses.add(now, head, null, PoseTimeSource.READ_TIME)
                capture.handsSeen(epochs.current(), now, null, hand)
                Thread.sleep(10)
            }
        }

        init {
            val deadline = SystemClock.elapsedRealtime() + 60_000
            while (vision.status !is VisionStatus.Ready) {
                if (vision.status is VisionStatus.Failed || SystemClock.elapsedRealtime() > deadline) {
                    close()
                    throw AssertionError("the detector did not load: ${vision.status}")
                }
                Thread.sleep(50)
            }
            capture.onCameraOpened(calibration(), clock)
            assertNull(capture.start(upload = false, datasetDir = null))
        }

        /** Holds the right hand half a metre from the camera, over the middle of [node]'s box. */
        fun reachFor(node: SceneNode) {
            val seen = requireNotNull(detected())
            val (left, top, right, bottom) = node.bbox
            val lens = seen.intrinsics
            // In the camera's own frame: +X right, +Y up, +Z forward.
            val x = ((left + right) / 2 * lens.width - lens.cx) / lens.fx * REACH_M
            val y = (lens.cy - (top + bottom) / 2 * lens.height) / lens.fy * REACH_M
            hand = seen.cameraPose.transformPoint(Vec3(x, y, REACH_M))
        }

        /** Sends [scene] as one camera frame taken now. */
        private fun frame(scene: YuvFrame) {
            val input = writer.dequeueInputImage()
            write(scene, input)
            val now = SystemClock.elapsedRealtimeNanos()
            input.timestamp = now
            writer.queueInputImage(input)
            val image = next()
            try {
                capture.onCameraFrame(image, clock)
            } finally {
                image.close()
            }
            sent.addLast(now)
            if (sent.size > 200) sent.removeFirst()
        }

        /** Writes [scene]'s samples into [image] at the strides this device gives its planes. */
        private fun write(scene: YuvFrame, image: Image) {
            for ((index, plane) in image.planes.withIndex()) {
                val from = scene.planes[index]
                val width = if (index == 0) scene.width else scene.width / 2
                val height = if (index == 0) scene.height else scene.height / 2
                val buffer = plane.buffer
                for (row in 0 until height) {
                    if (plane.pixelStride == 1 && from.pixelStride == 1) {
                        buffer.position(row * plane.rowStride)
                        buffer.put(from.bytes, row * from.rowStride, width)
                    } else {
                        for (col in 0 until width) {
                            buffer.put(row * plane.rowStride + col * plane.pixelStride, from.sample(col, row).toByte())
                        }
                    }
                }
            }
        }

        private fun next(): Image {
            val deadline = SystemClock.elapsedRealtime() + 5_000
            while (true) {
                reader.acquireNextImage()?.let { return it }
                check(SystemClock.elapsedRealtime() < deadline) { "the ImageReader delivered no frame" }
                Thread.sleep(2)
            }
        }

        /** The newest frame sent whose detections have been published, or null. */
        private fun detected(): SceneSnapshot? = sent.asReversed().firstNotNullOfOrNull { at ->
            capture.sceneGraph.snapshot(at)?.takeIf { it.timestampNs == at }
        }

        /** Streams [scene] until a cup-like object keeps its id over two detections, and returns it. */
        fun findCup(scene: YuvFrame): SceneNode {
            var previous: SceneSnapshot? = null
            val deadline = SystemClock.elapsedRealtime() + 60_000
            while (SystemClock.elapsedRealtime() < deadline) {
                frame(scene)
                Thread.sleep(200)
                val latest = detected() ?: continue
                if (latest.timestampNs == previous?.timestampNs) continue
                val seen = latest.nodes.joinToString { "${it.label} %.2f".format(it.confidence) }
                report("detected: ${seen.ifEmpty { "nothing" }}")
                val cup = latest.nodes.filter { it.label in CUPS }.maxByOrNull { it.confidence }
                if (cup != null && previous?.nodes?.any { it.id == cup.id } == true) return cup
                previous = latest
            }
            throw AssertionError("no cup-like object kept one id over two detections")
        }

        /** Streams [scene] until detections of it are published. */
        fun show(scene: YuvFrame) {
            val since = SystemClock.elapsedRealtimeNanos()
            val deadline = SystemClock.elapsedRealtime() + 60_000
            do {
                check(SystemClock.elapsedRealtime() < deadline) { "no detections of the new frames" }
                frame(scene)
                Thread.sleep(200)
            } while ((detected()?.timestampNs ?: 0L) < since)
        }

        /** Pinches object [id] with [seconds] to wait, streaming [scene] until the answer. */
        fun pinch(id: Long, scene: YuvFrame, seconds: Int): CropResult {
            val answer = ArrayBlockingQueue<CropResult>(1)
            val started = SystemClock.elapsedRealtimeNanos()
            val deadlineNs = started + seconds * 1_000_000_000L
            capture.requestCrop(CropRequest(objectId = id, deadlineNs = deadlineNs, done = { answer.offer(it) }))
            val giveUp = SystemClock.elapsedRealtime() + (seconds + 30) * 1000L
            while (SystemClock.elapsedRealtime() < giveUp) {
                frame(scene)
                val result = answer.poll(200, TimeUnit.MILLISECONDS) ?: continue
                report("the pinch was answered after ${(SystemClock.elapsedRealtimeNanos() - started) / 1_000_000} ms")
                return result
            }
            throw AssertionError("no answer to the pinch")
        }

        override fun close() {
            running.set(false)
            tracking.join()
            capture.shutdown()
            uploader.close()
            // Waits for a detection still running.
            vision.close()
            writer.close()
            reader.close()
        }

        /** A 1280×960 camera looking where the head looks. */
        private fun calibration() = CameraCalibration(
            cameraId = "emulator", cameraSource = 0, cameraPosition = 0, lensFacing = "BACK", hardwareLevel = "FULL",
            lensPoseTranslation = floatArrayOf(0f, 0f, 0f), lensPoseRotation = floatArrayOf(1f, 0f, 0f, 0f),
            lensPoseReference = "GYROSCOPE",
            intrinsicCalibration = floatArrayOf(850f, 850f, WIDTH / 2f, HEIGHT / 2f, 0f), distortion = null,
            availableFocalLengths = floatArrayOf(2f), physicalSizeMm = null, pixelArraySize = WIDTH to HEIGHT,
            preCorrectionActiveArray = PixelRect(0, 0, WIDTH, HEIGHT), activeArray = PixelRect(0, 0, WIDTH, HEIGHT),
            timestampSource = CameraTimestampSource.REALTIME, sensorOrientation = 0,
            streamWidth = WIDTH, streamHeight = HEIGHT,
        )
    }

    private companion object {
        const val REACH_M = 0.5
        /** The size the app asks its passthrough camera for. */
        const val WIDTH = 1280
        const val HEIGHT = 960
    }
}
