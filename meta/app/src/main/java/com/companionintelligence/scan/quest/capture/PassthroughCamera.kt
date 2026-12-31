package com.companionintelligence.scan.quest.capture

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.util.Size
import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CameraTimestampSource
import com.companionintelligence.scan.quest.pose.ClockOffsets
import com.companionintelligence.scan.quest.pose.PixelRect
import java.util.concurrent.Executor
import kotlin.math.abs

/** Camera2 closes asynchronously. Retire readiness synchronously on pause or
 * retry, so a late first frame cannot make a closed camera look ready again.
 * No Camera2 calls or frame processing take place under this lock. */
internal class CameraLifetime(private val onClosed: (String?) -> Unit) {
    @Volatile var generation = 0L
        private set

    private var readyGeneration: Long? = null

    @Synchronized
    fun firstFrame(expected: Long, ready: () -> Unit) {
        if (expected != generation || readyGeneration == expected) return
        ready()
        readyGeneration = expected
    }

    /** A camera can open without ever producing an image. Allow an explicit retry in that case. */
    @Synchronized
    fun expireOpening(expected: Long): Boolean {
        if (expected != generation || readyGeneration == expected) return false
        close(expected, "Camera sent no images. Retry camera.")
        return true
    }

    @Synchronized
    fun close(expected: Long? = null, error: String? = null) {
        if (expected != null && expected != generation) return
        generation++
        onClosed(error)
    }
}

/**
 * The left passthrough camera through Camera2, delivering YUV_420_888 frames from an ImageReader.
 *
 * What Meta documents and this follows: the Passthrough Camera API is Camera2 on Horizon OS v74+, Quest 3 and
 * 3S, behind the runtime permission horizonos.permission.HEADSET_CAMERA. Passthrough cameras are told apart by the
 * vendor characteristics com.meta.extra_metadata.camera_source (0 = passthrough) and
 * com.meta.extra_metadata.position (0 = left, 1 = right, from the wearer's view). They offer 1280×960 among
 * other sizes, at about 60 Hz with 20–40 ms latency; Meta warns against always taking the largest size, so the
 * app asks for 1280×960 and, if that is missing, takes the offered size closest to it. Head pose does not come
 * from Camera2.
 *
 * The vendor keys are found by name among CameraCharacteristics.getKeys() and read whatever type the camera
 * hands back (OpenQuestCapture gets a byte array and takes its first byte), so no key type is assumed.
 *
 * Everything runs on one HandlerThread. [Listener.onCameraFrame] is called on it with an Image that is closed
 * as soon as the listener returns, so the listener must copy what it keeps.
 */
class PassthroughCamera(private val context: Context, private val listener: Listener) {

    interface Listener {
        fun onCameraOpened(calibration: CameraCalibration, clock: CameraClock)

        /** On the camera thread. The image is closed when this returns. */
        fun onCameraFrame(image: Image, clock: CameraClock)

        /** Immediate on pause or retry, or on the camera thread after an error. */
        fun onCameraClosed(error: String?)
    }

    private val thread = HandlerThread("passthrough-camera").apply { start() }
    private val handler = Handler(thread.looper)
    private val executor = Executor { handler.post(it) }
    private val lifetime = CameraLifetime(listener::onCameraClosed)

    // Touched on the camera thread only.
    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var opening = false

    /** The last attempt to open was refused for a missing permission, although HEADSET_CAMERA was granted. */
    @Volatile
    var openRefused = false
        private set

    /** Opens the camera once the HEADSET_CAMERA permission is granted. Does nothing if it is open or opening. */
    @SuppressLint("MissingPermission")
    fun open() {
        val generation = lifetime.generation
        handler.post {
            if (generation != lifetime.generation || device != null || opening) return@post
            try {
                val manager = context.getSystemService(CameraManager::class.java)
                val found = findLeftPassthrough(manager)
                if (found == null) {
                    fail(generation,
                        "No left passthrough camera found. The Passthrough Camera API needs a Quest 3 or 3S on Horizon OS v74 or later.",
                    )
                    return@post
                }
                val (id, characteristics) = found
                val size = chooseSize(characteristics)
                if (size == null) {
                    fail(generation, "Camera $id offers no YUV_420_888 output")
                    return@post
                }
                val calibration = readCalibration(id, characteristics, size)
                val clock = CameraClock(calibration.timestampSource, ANDROID_CLOCK_OFFSETS)
                val imageReader = ImageReader.newInstance(size.width, size.height, ImageFormat.YUV_420_888, MAX_IMAGES)
                reader = imageReader
                var firstFrame = true
                imageReader.setOnImageAvailableListener({ r ->
                    if (generation != lifetime.generation || reader !== r) return@setOnImageAvailableListener
                    val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        if (firstFrame) {
                            lifetime.firstFrame(generation) { listener.onCameraOpened(calibration, clock) }
                            firstFrame = false
                        }
                        listener.onCameraFrame(image, clock)
                    } catch (e: RuntimeException) {
                        Log.w(TAG, "frame handler failed", e)
                    } finally {
                        image.close()
                    }
                }, handler)
                opening = true
                handler.postDelayed({
                    if (lifetime.expireOpening(generation)) closeOnThread()
                }, FIRST_IMAGE_TIMEOUT_MS)
                manager.openCamera(id, object : CameraDevice.StateCallback() {
                    /**
                     * True when this open is no longer wanted: close() ran while the camera was opening (the app went
                     * to the background), so [imageReader] is closed and its surface abandoned, or a newer open()
                     * replaced it. On 2026-12-05 a camera that opened after close() made the session's
                     * OutputConfiguration throw "Surface was abandoned" and crashed the app.
                     */
                    private fun stale() = generation != lifetime.generation || reader !== imageReader

                    override fun onOpened(camera: CameraDevice) {
                        if (stale()) {
                            Log.i(TAG, "camera $id opened after it was closed; closing it again")
                            camera.close()
                            return
                        }
                        opening = false
                        openRefused = false
                        device = camera
                        startSession(camera, imageReader, generation)
                    }

                    override fun onDisconnected(camera: CameraDevice) {
                        camera.close()
                        if (stale()) return
                        fail(generation, "Camera disconnected")
                    }

                    override fun onError(camera: CameraDevice, error: Int) {
                        camera.close()
                        if (stale()) return
                        fail(generation, "Camera error $error")
                    }
                }, handler)
            } catch (e: SecurityException) {
                openRefused = true
                fail(generation, "Camera permission missing: ${e.message}")
            } catch (e: CameraAccessException) {
                fail(generation, "Camera not available: ${e.message}")
            } catch (e: IllegalArgumentException) {
                fail(generation, "Camera could not be opened: ${e.message}")
            }
        }
    }

    fun close() {
        lifetime.close()
        handler.post { closeOnThread() }
    }

    fun shutdown() {
        lifetime.close()
        handler.post {
            closeOnThread()
            thread.quitSafely()
        }
    }

    private fun fail(generation: Long, error: String) {
        if (generation != lifetime.generation) return
        lifetime.close(generation, error)
        closeOnThread()
    }

    /** Configuring a repeating request alone does not mean any images have arrived. */
    private fun startSession(camera: CameraDevice, imageReader: ImageReader, generation: Long) {
        val callback = object : CameraCaptureSession.StateCallback() {
            private fun stale() = generation != lifetime.generation || reader !== imageReader || device !== camera

            override fun onConfigured(s: CameraCaptureSession) {
                if (stale()) {
                    s.close()
                    return
                }
                session = s
                try {
                    val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                        addTarget(imageReader.surface)
                    }.build()
                    s.setRepeatingRequest(request, null, handler)
                } catch (e: CameraAccessException) {
                    fail(generation, "Camera request failed: ${e.message}")
                } catch (e: IllegalStateException) {
                    fail(generation, "Camera request failed: ${e.message}")
                } catch (e: IllegalArgumentException) {
                    fail(generation, "Camera request failed: ${e.message}")
                }
            }

            override fun onConfigureFailed(s: CameraCaptureSession) {
                if (!stale()) fail(generation, "Camera session could not be configured")
            }
        }
        try {
            camera.createCaptureSession(
                SessionConfiguration(
                    SessionConfiguration.SESSION_REGULAR,
                    listOf(OutputConfiguration(imageReader.surface)),
                    executor,
                    callback,
                ),
            )
        } catch (e: CameraAccessException) {
            fail(generation, "Camera session failed: ${e.message}")
        } catch (e: IllegalArgumentException) {
            // The reader's surface is gone ("Surface was abandoned"): report it instead of crashing the camera thread.
            fail(generation, "Camera session failed: ${e.message}")
        } catch (e: IllegalStateException) {
            fail(generation, "Camera session failed: ${e.message}")
        }
    }

    private fun closeOnThread() {
        try {
            session?.close()
        } catch (_: IllegalStateException) {
        }
        session = null
        device?.close()
        device = null
        reader?.close()
        reader = null
        opening = false
    }

    private fun findLeftPassthrough(manager: CameraManager): Pair<String, CameraCharacteristics>? {
        for (id in manager.cameraIdList) {
            val characteristics = manager.getCameraCharacteristics(id)
            val source = vendorInt(characteristics, KEY_CAMERA_SOURCE)
            val position = vendorInt(characteristics, KEY_CAMERA_POSITION)
            Log.i(TAG, "camera $id: camera_source=$source position=$position")
            if (source == PASSTHROUGH_SOURCE && position == LEFT_POSITION) return id to characteristics
        }
        return null
    }

    private fun chooseSize(characteristics: CameraCharacteristics): Size? {
        val sizes = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            ?.getOutputSizes(ImageFormat.YUV_420_888)
            ?: return null
        val chosen = selectPassthroughSize(sizes.map { it.width to it.height }) ?: return null
        return sizes.first { it.width == chosen.first && it.height == chosen.second }
    }

    private fun readCalibration(id: String, c: CameraCharacteristics, size: Size): CameraCalibration {
        val pre = c.get(CameraCharacteristics.SENSOR_INFO_PRE_CORRECTION_ACTIVE_ARRAY_SIZE)
        val active = c.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
        val pixelArray = c.get(CameraCharacteristics.SENSOR_INFO_PIXEL_ARRAY_SIZE)
        val physical = c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE)
        return CameraCalibration(
            cameraId = id,
            cameraSource = vendorInt(c, KEY_CAMERA_SOURCE),
            cameraPosition = vendorInt(c, KEY_CAMERA_POSITION),
            lensFacing = when (c.get(CameraCharacteristics.LENS_FACING)) {
                CameraMetadata.LENS_FACING_FRONT -> "FRONT"
                CameraMetadata.LENS_FACING_BACK -> "BACK"
                CameraMetadata.LENS_FACING_EXTERNAL -> "EXTERNAL"
                else -> "UNKNOWN"
            },
            hardwareLevel = when (c.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL)) {
                CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LEGACY -> "LEGACY"
                CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED -> "LIMITED"
                CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_FULL -> "FULL"
                CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_3 -> "LEVEL_3"
                CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_EXTERNAL -> "EXTERNAL"
                else -> "UNKNOWN"
            },
            lensPoseTranslation = c.get(CameraCharacteristics.LENS_POSE_TRANSLATION),
            lensPoseRotation = c.get(CameraCharacteristics.LENS_POSE_ROTATION),
            lensPoseReference = when (c.get(CameraCharacteristics.LENS_POSE_REFERENCE)) {
                CameraMetadata.LENS_POSE_REFERENCE_PRIMARY_CAMERA -> "PRIMARY_CAMERA"
                CameraMetadata.LENS_POSE_REFERENCE_GYROSCOPE -> "GYROSCOPE"
                CameraMetadata.LENS_POSE_REFERENCE_UNDEFINED -> "UNDEFINED"
                CameraMetadata.LENS_POSE_REFERENCE_AUTOMOTIVE -> "AUTOMOTIVE"
                else -> "UNKNOWN"
            },
            intrinsicCalibration = c.get(CameraCharacteristics.LENS_INTRINSIC_CALIBRATION),
            distortion = c.get(CameraCharacteristics.LENS_DISTORTION),
            availableFocalLengths = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS) ?: FloatArray(0),
            physicalSizeMm = physical?.let { it.width to it.height },
            pixelArraySize = pixelArray?.let { it.width to it.height },
            preCorrectionActiveArray = pre?.let { PixelRect(it.left, it.top, it.right, it.bottom) },
            activeArray = active?.let { PixelRect(it.left, it.top, it.right, it.bottom) },
            timestampSource = CameraTimestampSource.fromCamera2(c.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE)),
            sensorOrientation = c.get(CameraCharacteristics.SENSOR_ORIENTATION),
            streamWidth = size.width,
            streamHeight = size.height,
            fixedFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) == 0f,
        )
    }

    companion object {
        private const val FIRST_IMAGE_TIMEOUT_MS = 10_000L
        private const val TAG = "PassthroughCamera"
        const val KEY_CAMERA_SOURCE = "com.meta.extra_metadata.camera_source"
        const val KEY_CAMERA_POSITION = "com.meta.extra_metadata.position"
        const val PASSTHROUGH_SOURCE = 0
        const val LEFT_POSITION = 0
        const val WANTED_WIDTH = 1280
        const val WANTED_HEIGHT = 960
        /** Horizon OS v209+ offers 1728×1728 passthrough stills; pick the highest resolution up to this edge. */
        const val PREFERRED_MAX_EDGE = 1728
        private const val MAX_IMAGES = 4

        /**
         * Selects the highest-resolution passthrough YUV size whose long edge does not exceed [maxEdge], falling back
         * to the smallest size over [maxEdge] when every candidate exceeds it. Returns null if no positive size exists.
         */
        internal fun selectPassthroughSize(
            sizes: Collection<Pair<Int, Int>>,
            maxEdge: Int = PREFERRED_MAX_EDGE,
        ): Pair<Int, Int>? {
            val valid = sizes.filter { (w, h) -> w > 0 && h > 0 }
            if (valid.isEmpty()) return null
            val within = valid.filter { (w, h) -> maxOf(w, h) <= maxEdge }
            if (within.isNotEmpty()) {
                return within.maxWith(compareBy<Pair<Int, Int>> { (w, h) -> w.toLong() * h }.thenBy { it.first })
            }
            return valid.minWith(compareBy<Pair<Int, Int>> { (w, h) -> w.toLong() * h }.thenBy { it.first })
        }

        /** realtime − monotonic, read now. */
        val ANDROID_CLOCK_OFFSETS = ClockOffsets { SystemClock.elapsedRealtimeNanos() - System.nanoTime() }

        /** A vendor characteristic as an Int, whatever type the camera reports it as, or null when it is absent. */
        fun vendorInt(characteristics: CameraCharacteristics, name: String): Int? {
            val key = characteristics.keys.firstOrNull { it.name == name } ?: return null
            @Suppress("UNCHECKED_CAST")
            val value = try {
                characteristics.get(key as CameraCharacteristics.Key<Any>)
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "could not read $name", e)
                return null
            }
            return when (value) {
                is Int -> value
                is Byte -> value.toInt()
                is Long -> value.toInt()
                is ByteArray -> value.firstOrNull()?.toInt()
                is IntArray -> value.firstOrNull()
                is LongArray -> value.firstOrNull()?.toInt()
                else -> null
            }
        }
    }
}

/** Copies an Image's three planes out of the camera's buffers (whole buffers, padding included). */
fun Image.toYuvFrame(realtimeNs: Long): YuvFrame {
    val p = planes
    require(p.size == 3) { "expected three YUV planes, got ${p.size}" }
    fun copy(plane: Image.Plane): YuvPlane {
        val buffer = plane.buffer.duplicate()
        buffer.rewind()
        val bytes = ByteArray(buffer.remaining())
        buffer.get(bytes)
        return YuvPlane(bytes, plane.rowStride, plane.pixelStride)
    }
    return YuvFrame(width, height, timestamp, realtimeNs, copy(p[0]), copy(p[1]), copy(p[2]))
}
