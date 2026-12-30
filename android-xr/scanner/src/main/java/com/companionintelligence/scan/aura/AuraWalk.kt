package com.companionintelligence.scan.aura

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.Image
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.companionintelligence.scan.androidxr.probe.*
import com.companionintelligence.scan.quest.capture.CaptureSweep
import com.companionintelligence.scan.quest.capture.RateGate
import com.companionintelligence.scan.quest.capture.YuvFrame
import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.upload.KeyframeMeta
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** One native room walk. The Activity owns permission prompts and calls stop when leaving the foreground. */
class AuraWalk(
    private val activity: ComponentActivity,
    private val directory: File,
    private val listener: Listener,
) : AuraCamera.Listener {
    interface Listener {
        fun onProgress(frames: Int, tracked: Boolean, epoch: Int, guidance: String, x: Float, z: Float)
        fun onPreview(image: Bitmap)
        fun onFinished(frames: Int, error: String?)
    }

    private val main = Handler(Looper.getMainLooper())
    private val poses = PoseRingBuffer()
    private val epochs = EpochTracker()
    private val pairing = PosePairing(poses)
    private val sampler = XrPoseSampler(activity, poses, epochs)
    private val gate = RateGate(500_000_000L)
    private val writer = Executors.newSingleThreadExecutor { Thread(it, "aura-keyframes") }
    private val busy = AtomicBoolean()
    private var startup: Job? = null
    private var camera: AuraCamera? = null
    private var started = false
    @Volatile private var stopping = false
    @Volatile private var lastFrameAt = 0L

    // Camera handler only. Each admitted frame passes its camera facts to the writer.
    private var lens: CameraFacts? = null

    // Confined to the writer. Stop is a barrier behind any frame already admitted.
    private var journal: WalkJournal? = null
    private var sweep = CaptureSweep()
    private var failure: String? = null
    private var segment: Int? = null
    private var x = 0f
    private var z = 0f

    private val timeout = object : Runnable {
        override fun run() {
            if (stopping) return
            if (SystemClock.elapsedRealtime() - lastFrameAt > 10_000) {
                end("The glasses stopped sending photos. Check the cable and try again.")
            } else main.postDelayed(this, 2000)
        }
    }

    fun start() {
        check(Looper.myLooper() == Looper.getMainLooper())
        if (started || stopping) return
        started = true
        lastFrameAt = SystemClock.elapsedRealtime()
        main.postDelayed(timeout, 12_000)
        listener.onProgress(0, false, 0, "Starting camera and head tracking…", 0f, 0f)
        startup = activity.lifecycleScope.launch {
            try {
                val result = sampler.start()
                if (stopping) {
                    sampler.stop()
                    return@launch
                }
                if (!result.sampling) {
                    end("Head tracking unavailable. Check tracking permission and try again.")
                    return@launch
                }
                camera = AuraCamera(activity, this@AuraWalk).also { it.open(CameraChoice.DEFAULT_SIZE) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                end("Could not start the glasses. Check camera and tracking permissions.")
            }
        }
    }

    fun stop() = end(null)

    private fun end(message: String?) {
        check(Looper.myLooper() == Looper.getMainLooper())
        if (stopping) return
        stopping = true
        main.removeCallbacks(timeout)
        startup?.cancel()
        camera?.shutdown()
        sampler.stop()
        writer.execute {
            val count = journal?.count ?: 0
            val issue = failure ?: message ?: if (count == 0) "No tracked photos. Hold still and try again." else null
            main.post { listener.onFinished(count, issue) }
        }
        writer.shutdown()
    }

    override fun onCameraOpened(facts: CameraFacts, clock: CameraClock) {
        lens = facts
        if (facts.streamIntrinsics() == null) main.post { end("This camera has no usable lens information.") }
    }

    override fun onCaptureTiming(timing: CaptureTiming) = Unit

    override fun onCameraState(message: String, isError: Boolean) {
        if (isError) main.post { end("Camera unavailable. Close other camera apps and try again.") }
    }

    override fun onCameraFrame(image: Image, frameRealtimeNs: Long, arrivalRealtimeNs: Long) {
        if (stopping) return
        lastFrameAt = SystemClock.elapsedRealtime()
        val facts = lens ?: return
        if (!gate.due(frameRealtimeNs) || !busy.compareAndSet(false, true)) return
        try {
            val frame = image.copyToYuvFrame(frameRealtimeNs)
            writer.execute {
                try {
                    process(frame, facts)
                } catch (_: Exception) {
                    failure = "Could not save this photo. Check free space before the next walk."
                    main.post { end(failure) }
                } finally {
                    busy.set(false)
                }
            }
        } catch (_: RejectedExecutionException) {
            // A stop completed during the YUV copy.
        } catch (_: RuntimeException) {
            main.post { end("Could not read the camera image. Please restart the walk.") }
        }
    }

    private fun process(frame: YuvFrame, facts: CameraFacts) {
        val t = frame.realtimeNs
        val sample = pairing.poseAt(t) as? PosePairing.Result.Paired
        val epoch = epochs.epochAt(t)
        if (segment != null && segment != epoch) {
            main.post { end("Tracking origin changed. Start another walk to continue.") }
            return
        }
        if (sample == null || epoch != epochs.current() || epoch != epochs.epochAt(t - 50_000_000L)) {
            progress(false, epoch, "Hold still and look at a well-lit edge to recover tracking.")
            return
        }
        val pose = AndroidXrConversions.keyframePose(sample.pose, facts.headFromCamera)
        val optics = facts.streamIntrinsics() ?: return
        val grid = optics.intrinsics.let {
            if (it.width == frame.width && it.height == frame.height) it else it.scaledTo(frame.width, frame.height)
        }
        val sink = journal ?: WalkJournal(directory).also {
            // Preserve the lens estimate and device-pose fallback without claiming measured calibration.
            File(directory, "camera.json").writeText(buildJsonObject {
                put("intrinsics", ProbeJson.intrinsics(optics))
                put("cameraInDevice", ProbeJson.cameraInDevice(facts))
            }.toString())
            journal = it
        }
        val meta = KeyframeMeta(
            index = sink.count, timestampMs = t / 1e6,
            capturedAtUnixMs = System.currentTimeMillis() - (SystemClock.elapsedRealtimeNanos() - t) / 1_000_000,
            pose = pose, epoch = epoch, intrinsics = grid,
            sourceWidth = facts.stream.width, sourceHeight = facts.stream.height, distortion = facts.distortion,
        )
        val bytes = ByteArrayOutputStream(512 * 1024).use { out ->
            val image = YuvImage(frame.toNv21(), ImageFormat.NV21, frame.width, frame.height, null)
            if (!image.compressToJpeg(Rect(0, 0, frame.width, frame.height), 82, out)) throw IOException()
            out.toByteArray()
        }
        sink.append(meta, bytes)
        segment = epoch
        x = pose.position.x.toFloat()
        z = pose.position.z.toFloat()
        sweep = sweep.including(CoordinateConversions.companionScanToSpatial(pose), epoch, t / 1e6, grid)
        progress(true, epoch, sweep.nextView())
        if (sink.count > KeyframeMeta.MAX_INDEX) {
            main.post { end("Photo limit reached. Start another walk to continue.") }
            return
        }
        if (stopping) return
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = 4 })
        if (bitmap != null) main.post {
            if (stopping) bitmap.recycle() else listener.onPreview(bitmap)
        }
    }

    private fun progress(tracked: Boolean, epoch: Int, guide: String) {
        val count = journal?.count ?: 0
        val px = x
        val pz = z
        main.post { if (!stopping) listener.onProgress(count, tracked, epoch, guide, px, pz) }
    }
}

/** A complete JPEG must exist before its metadata line can be observed. Never truncate a previous take. */
internal class WalkJournal(private val directory: File) {
    private val index = File(directory, "keyframes.jsonl")
    private var last: KeyframeMeta? = null
    var count = 0
        private set

    init {
        if ((!directory.isDirectory && !directory.mkdirs()) || !index.createNewFile()) throw IOException()
    }

    fun append(meta: KeyframeMeta, bytes: ByteArray) {
        require(meta.index == count && bytes.isNotEmpty())
        last?.let { require(it.epoch == meta.epoch && it.timestampMs < meta.timestampMs) }
        val name = RecordingFormat.keyframeFileName(count)
        val line = RecordingFormat.keyframeLine(meta.toJson(), name, bytes.size, System.currentTimeMillis())
        val photo = File(directory, name)
        val pending = File(directory, "$name.tmp")
        if (photo.exists() || !pending.createNewFile()) throw IOException()
        try {
            pending.outputStream().use { it.write(bytes); it.fd.sync() }
            if (!pending.renameTo(photo)) throw IOException()
            java.io.RandomAccessFile(index, "rw").use { journal ->
                val end = journal.length()
                journal.seek(end)
                try {
                    journal.write((line + "\n").toByteArray())
                    journal.fd.sync()
                } catch (e: IOException) {
                    // A short write must not spoil the already saved part of the walk.
                    journal.setLength(end)
                    photo.delete()
                    throw e
                }
            }
            last = meta
            count++
        } finally {
            pending.delete()
        }
    }
}
