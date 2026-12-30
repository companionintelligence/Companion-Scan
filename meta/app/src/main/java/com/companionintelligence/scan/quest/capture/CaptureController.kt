package com.companionintelligence.scan.quest.capture

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.Image
import android.os.SystemClock
import android.util.Log
import com.companionintelligence.scan.quest.dataset.Mq3dreconDatasetWriter
import com.companionintelligence.scan.quest.pose.CameraClock
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.UnixMsMapper
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.CaptureTrail
import com.companionintelligence.scan.quest.scene.PinnedRescan
import com.companionintelligence.scan.quest.scene.SceneGraph
import com.companionintelligence.scan.quest.scene.SceneSnapshot
import com.companionintelligence.scan.quest.upload.KeyframeMeta
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.vision.FrameTag
import com.companionintelligence.scan.quest.vision.VisionModel
import com.companionintelligence.scan.quest.vision.VisionStatus
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Joins camera frames to head poses and hands them on: JPEG keyframes to the uploader, raw frames to the local
 * mq3drecon dataset, and, while a capture runs, an occasional frame to the vision hook.
 *
 * Threads: [onCameraFrame] runs on the camera thread and only decides whether a frame is wanted ([FramePlan]) and
 * copies it; the JPEG encode and pose lookup run on a processing thread, file writes on a dataset thread, the model on a
 * vision thread and HTTP on the uploader's thread. The render thread only writes head poses into the ring buffer
 * (ImmersiveActivity.onSceneTick). Each worker has a short queue and drops frames rather than pile them up: the
 * keyframe and vision executors hold 2 and 1, and the dataset thread, a scheduled executor whose queue cannot be
 * bounded, is handed at most [DATASET_QUEUE] frames at a time. Its pose drain and its open and close are not frames,
 * and are never dropped.
 *
 * The bundled detector labels a frame locally. Only that same frame can carry its tags to the server.
 */
class CaptureController(
    private val poses: PoseRingBuffer,
    private val epochs: EpochTracker,
    private val uploader: KeyframeUploader,
    private val vision: VisionModel,
    private val signInFrame: (Image) -> Unit = {},
) : PassthroughCamera.Listener {

    data class Status(
        val camera: String,
        val cameraError: Boolean,
        val clock: String?,
        val capturing: Boolean,
        val uploading: Boolean,
        val framesSeen: Int,
        val keyframesTaken: Int,
        val framesWithoutPose: Int,
        val framesDropped: Int,
        /** Dataset frames dropped because the writer had [DATASET_QUEUE] frames waiting. */
        val datasetFramesDropped: Int,
        val epoch: Int,
        val dataset: String?,
        val vision: String,
        val warnings: List<String>,
        val angles: CaptureAngles = CaptureAngles(),
        val sweep: CaptureSweep = CaptureSweep(),
        val liveTags: List<String> = emptyList(),
        val tagState: String? = null,
    )

    /** A start must never combine a retired lens with a newly opened camera clock. */
    private class CameraState(
        val message: String, val calibration: CameraCalibration? = null, val clock: CameraClock? = null, val error: Boolean = false,
    )
    @Volatile private var camera = CameraState("Camera not opened yet")
    val calibration: CameraCalibration? get() = camera.calibration
    @Volatile private var capturing = false
    @Volatile private var reviewPaused = false

    /** Leave the session, approved geometry and pending uploads intact. */
    internal fun pauseForReview(paused: Boolean) {
        if (capturing) reviewPaused = paused
    }

    @Volatile private var uploading = false
    private class Recording(val generation: Int, val writer: Mq3dreconDatasetWriter, val lens: CameraCalibration)
    @Volatile private var dataset: Recording? = null
    @Volatile private var lastVision: String? = null
    private data class Preview(
        val generation: Int, val epoch: Int, val timestamp: Long,
        val quality: CaptureQuality?, val warning: String?,
    )
    @Volatile private var preview: Preview? = null
    private val taggedFrames = AtomicInteger()
    @Volatile private var tagError = false

    val sceneGraph = SceneGraph()
    internal val trail = CaptureTrail()
    internal val rescan = PinnedRescan()
    internal val isCapturing get() = capturing

    /** Only observations in the current tracking space may be drawn into the live room. */
    fun sceneSnapshot(nowNs: Long): SceneSnapshot? =
        sceneGraph.snapshot(nowNs)?.takeIf { capturing && calibration != null && it.epoch == epochs.current() }

    @Volatile private var sweep = CaptureSweep()
    private val sweepLock = Any()
    private val selector = KeyframeSelector()
    private val datasetGate = RateGate(DATASET_PERIOD_NS)
    private val visionGate = RateGate(VISION_PERIOD_NS)
    private val visionIdle = AtomicBoolean(true)

    /** The one picture a pinch asked for, served from the vision thread; null when none is wanted. */
    private val cropRequest = AtomicReference<CropRequest?>(null)

    /** Takes the pinched object's picture from coming frames ([CropRequest]); replaces any request still waiting. */
    internal fun requestCrop(request: CropRequest) = cropRequest.set(request)

    internal fun cancelCrop() = cropRequest.set(null)

    private val hands = HandTrace()

    /** Where the wearer's hands are now, in the scene: a pinched object's picture is kept back while one shows in it. */
    internal fun handsSeen(epoch: Int, timeNs: Long, left: Vec3?, right: Vec3?) = hands.add(epoch, timeNs, left, right)

    private val framesSeen = AtomicInteger()
    private val keyframesTaken = AtomicInteger()
    private val framesWithoutPose = AtomicInteger()
    private val framesDropped = AtomicInteger()
    @Volatile private var jpegFailed = false
    private val datasetFramesDropped = AtomicInteger()

    /** Frames handed to the dataset thread and not yet written. */
    private val datasetBacklog = AtomicInteger()

    private val processing = singleThread("keyframe-processing", 2)
    /** Owned only by processing. YuvImage consumes the bytes synchronously, the uploader gets a JPEG copy. */
    private var jpegScratch: ByteArray? = null
    private val visionThread = singleThread("vision", 1)
    private val datasetThread = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "dataset-writer") }

    init {
        // Opening a model can take seconds, so it happens here rather than on the main thread.
        visionThread.execute { vision.load() }
    }

    // ── Camera callbacks ────────────────────────────────────────────────────────────────────────────────────

    override fun onCameraOpened(calibration: CameraCalibration, clock: CameraClock) {
        val message = "Left passthrough camera ${calibration.cameraId}, ${calibration.streamWidth}×${calibration.streamHeight} YUV_420_888"
        camera = CameraState(message, calibration, clock)
        rescan.clear()
        Log.i(TAG, "opened: $message; timestamps ${clock.label}; lens pose reported=${calibration.hasLensPose}")
    }

    override fun onCameraClosed(error: String?) {
        camera = CameraState(error ?: "Camera closed", error = error != null)
        rescan.clear()
        preview = null
        if (error != null) Log.w(TAG, error)
    }

    override fun onCameraFrame(image: Image, clock: CameraClock) {
        // The clock and calibration belong to one Camera2 open. Never use a new lens or
        // stream size to project a queued frame from a camera that has just closed.
        val cal = camera.takeIf { it.clock === clock }?.calibration ?: return
        framesSeen.incrementAndGet()
        if (!capturing) {
            signInFrame(image)
            return
        }
        val realtime = clock.toRealtimeNs(image.timestamp)
        val generation = captureGeneration
        val recording = dataset?.takeIf { it.generation == generation }
        if (recording != null && recording.lens !== cal) {
            datasetError = "Camera reopened. Restart the local recording to use its new calibration."
        }
        val writer = recording?.takeIf { it.lens === cal }?.writer
        val plan = FramePlan.of(
            capturing = capturing,
            uploading = uploading,
            keyframeDue = { keyframeDue(realtime, cal) },
            hasWriter = writer != null,
            datasetDue = { datasetGate.due(realtime) },
            datasetBacklog = datasetBacklog.get(),
            visionReady = vision.status is VisionStatus.Ready && visionIdle.get(),
            visionDue = { visionGate.due(realtime) },
            reviewPaused = reviewPaused,
        )
        if (plan.datasetDropped) datasetFramesDropped.incrementAndGet()
        if (!plan.any) return

        val frame = image.toYuvFrame(realtime)
        if (plan.dataset && writer != null) handToDataset(writer, frame)
        val previewTask = if (plan.vision && visionIdle.compareAndSet(true, false)) {
            handToVision(frame, generation, cal) { visionIdle.set(true) }.also { if (it == null) visionIdle.set(true) }
        } else null
        if (plan.keyframe && !submit(processing) { processKeyframe(frame, generation, previewTask, cal) }) framesDropped.incrementAndGet()
    }

    /** No waiting on Camera2. A still wearer used to trigger a full copy on every
     * callback after the minimum interval, only to be discarded on processing. */
    private fun keyframeDue(realtimeNs: Long, cal: CameraCalibration): Boolean {
        val dense = KeyframeSelector.denseForRoom(keyframesTaken.get())
        if (!selector.intervalElapsed(realtimeNs, dense) || processing.queue.remainingCapacity() == 0 || !uploader.hasRoom()) return false
        val pose = poses.interpolate(realtimeNs)?.let { CoordinateConversions.cameraPoseInScene(it, cal.headFromCamera) }
        return selector.shouldCopy(realtimeNs, pose, dense)
    }

    /** Hands one frame to the dataset thread, counted until it is written, so the backlog bound holds. */
    private fun handToDataset(writer: Mq3dreconDatasetWriter, frame: YuvFrame) {
        datasetBacklog.incrementAndGet()
        try {
            datasetThread.execute {
                try {
                    writeDatasetFrame(writer, frame)
                } finally {
                    datasetBacklog.decrementAndGet()
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            datasetBacklog.decrementAndGet() // shutting down
        }
    }

    /**
     * Hands one frame to the vision thread, which finishes its tags before it takes the pinched object's picture from it
     * ([serveCrop]): that takes a second look, a JPEG and a face check, which a keyframe waiting for the tags must not
     * wait for. [done] runs there after both. Null when the thread has no room.
     */
    internal fun handToVision(
        frame: YuvFrame, generation: Int, cal: CameraCalibration, done: () -> Unit = {},
    ): FutureTask<List<FrameTag>>? {
        var crop: (() -> Unit)? = null
        val tags = FutureTask { runVision(frame, generation, cal) { people -> crop = { serveCrop(frame, people) } } }
        return tags.takeIf {
            submit(visionThread) {
                try {
                    tags.run()
                    crop?.invoke()
                } catch (_: Exception) {
                    // The task keeps its own failures, so this is the crop's: its request waits for a later frame.
                    Log.w(TAG, "pinched object's picture failed")
                } finally {
                    done()
                }
            }
        }
    }

    // ── Capture control (main thread) ───────────────────────────────────────────────────────────────────────

    /**
     * Starts a capture. [upload] says whether keyframes go to the uploader (whose session the caller has
     * started); [datasetDir], when not null, is where the local mq3drecon dataset is written.
     */
    fun start(upload: Boolean, datasetDir: File?): String? {
        refusal(upload)?.let { return it }
        val stream = camera
        val cal = stream.calibration ?: return "The camera is not open yet"
        val camClock = stream.clock ?: return "The camera is not open yet"
        selector.reset()
        datasetGate.reset()
        keyframesTaken.set(0)
        framesWithoutPose.set(0)
        framesDropped.set(0)
        jpegFailed = false
        datasetFramesDropped.set(0)
        val generation = ++captureGeneration
        sceneGraph.begin(generation)
        trail.begin(generation)
        rescan.clear()
        synchronized(sweepLock) { sweep = CaptureSweep() }
        visionGate.reset()
        preview = null
        taggedFrames.set(0)
        tagError = false
        lastVision = null
        uploading = upload
        reviewPaused = false
        capturing = true
        if (datasetDir != null) {
            val baseRealtime = SystemClock.elapsedRealtimeNanos()
            val mapper = UnixMsMapper(baseRealtime, System.currentTimeMillis())
            val baseCamera = camClock.fromRealtimeNs(baseRealtime)
            // Start a little before now so the first frame has a pose row before it (mq3drecon wants one
            // within 30 ms on each side).
            val firstPose = maxOf(0L, (poses.latest()?.sequence ?: 0L) - POSE_ROWS_BEFORE_START)
            datasetError = null
            // The folder and the first files are written on the dataset thread, like every later write.
            datasetThread.execute { openDataset(generation, datasetDir, cal, mapper, baseCamera, firstPose) }
        }
        return null
    }

    /** On the dataset thread. */
    private fun openDataset(generation: Int, dir: File, cal: CameraCalibration, mapper: UnixMsMapper, baseCamera: Long, firstPose: Long) {
        val writer = try {
            Mq3dreconDatasetWriter(dir, cal, mapper, baseCamera, firstPose)
        } catch (e: IllegalStateException) {
            datasetError = "Could not create the local dataset: ${e.message}"
            return
        } catch (e: IOException) {
            datasetError = "Could not create the local dataset: ${e.message}"
            return
        }
        if (!capturing || generation != captureGeneration) {
            writer.close() // stopped (or restarted) before the folder was ready
            return
        }
        dataset = Recording(generation, writer, cal)
        poseDrain = datasetThread.scheduleWithFixedDelay({ drainPoses(writer) }, 250, 250, TimeUnit.MILLISECONDS)
    }

    /** Why a capture could not start now, or null when it can. Checked before a server session is opened. */
    fun refusal(upload: Boolean): String? {
        val cal = calibration ?: return "The camera is not open yet"
        if (capturing) return "A capture is already running"
        if (upload && cal.streamIntrinsics() == null) {
            return "The camera reported no intrinsic calibration, so keyframes cannot carry intrinsics"
        }
        return null
    }

    fun stop() {
        if (!capturing) return
        capturing = false
        uploading = false
        cancelCrop()
        hands.clear()
        sceneGraph.stop()
        trail.stop()
        rescan.clear()
        datasetThread.execute(::closeDataset)
    }

    /** On the dataset thread, where the writer was opened. */
    private fun closeDataset() {
        val writer = dataset?.writer ?: return
        dataset = null
        lastDataset = writer
        poseDrain?.cancel(false)
        poseDrain = null
        val finish = Runnable {
            drainPoses(writer)
            try {
                writer.close()
            } catch (e: IOException) {
                Log.w(TAG, "dataset close failed", e)
            }
            Log.i(TAG, "dataset closed: ${writer.directory} (${writer.framesWritten} frames, ${writer.poseRowsWritten} pose rows)")
        }
        // The last pose rows after the last frame arrive with the next few rendered frames. When the app is
        // shutting down there is no waiting: the file is closed now.
        try {
            datasetThread.schedule(finish, 200, TimeUnit.MILLISECONDS)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            finish.run()
        }
    }

    @Volatile private var lastDataset: Mq3dreconDatasetWriter? = null
    @Volatile private var datasetError: String? = null
    // A generation is local to this controller. The nonce prevents joins across restarts.
    private val runPrefix = UUID.randomUUID().toString()
    @Volatile private var captureGeneration = 0

    // Touched on the dataset thread only.
    private var poseDrain: ScheduledFuture<*>? = null

    fun status(): Status {
        val views = sweep.takeIf { it.epoch == epochs.current() } ?: CaptureSweep()
        val stream = camera
        val cal = stream.calibration
        val writer = dataset?.writer ?: lastDataset
        val current = preview?.takeIf {
            capturing && cal != null && it.generation == captureGeneration && it.epoch == epochs.current() &&
                SystemClock.elapsedRealtimeNanos() - it.timestamp in 0L..2_500_000_000L
        }
        val warnings = buildList {
            if (jpegFailed) add("Could not encode a JPEG. The keyframe was skipped.")
            if (cal != null && !cal.hasLensPose) add("The camera reported no lens pose; the camera is assumed to sit at the head origin, looking forward")
            if (cal != null && cal.streamIntrinsics() == null) add("The camera reported no intrinsic calibration")
            if (cal != null && (cal.streamWidth < PassthroughCamera.WANTED_WIDTH || cal.streamHeight < PassthroughCamera.WANTED_HEIGHT)) {
                add("Resolution below 1280×960; using ${cal.streamWidth}×${cal.streamHeight}")
            }
            current?.warning?.let { add(it) }
        }
        val visionText = when (val s = vision.status) {
            is VisionStatus.NotInstalled -> "No model installed (put a .onnx file at ${s.expectedPath})"
            is VisionStatus.Failed -> "Model not usable: ${s.reason}"
            is VisionStatus.Ready -> "${s.modelName}: ${lastVision ?: "waiting for a frame"}"
        }
        return Status(
            camera = stream.message,
            cameraError = stream.error,
            clock = stream.clock?.label,
            capturing = capturing,
            uploading = uploading,
            framesSeen = framesSeen.get(),
            keyframesTaken = keyframesTaken.get(),
            framesWithoutPose = framesWithoutPose.get(),
            framesDropped = framesDropped.get(),
            datasetFramesDropped = datasetFramesDropped.get(),
            epoch = epochs.current(),
            dataset = datasetError ?: writer?.let {
                "${it.directory.name}: ${it.framesWritten} frames, ${it.bytesWritten / 1_000_000} MB, ${it.poseRowsWritten} pose rows" +
                    if (it === dataset?.writer) "" else " (closed)"
            },
            vision = visionText,
            warnings = warnings,
            tagState = when {
                captureGeneration == 0 -> null
                !capturing -> taggedFrames.get().takeIf { it > 0 }?.let { if (it == 1) "1 tagged frame" else "$it tagged frames" }
                tagError || vision.status is VisionStatus.Failed -> "Tags unavailable"
                vision.tagsFrames -> "Looking for objects…"
                else -> null
            },
            sweep = views,
            angles = views.angles,
        )
    }

    fun shutdown() {
        stop()
        sceneGraph.clear()
        processing.shutdownNow()
        visionThread.shutdownNow()
        datasetThread.shutdown()
    }

    // ── Workers ─────────────────────────────────────────────────────────────────────────────────────────────

    private fun CameraCalibration.intrinsicsAt(frame: YuvFrame): PinholeIntrinsics? = streamIntrinsics()?.let {
        if (it.width == frame.width && it.height == frame.height) it else it.scaledTo(frame.width, frame.height)
    }

    private fun processKeyframe(
        frame: YuvFrame,
        generation: Int,
        previewTask: FutureTask<List<FrameTag>>?,
        cal: CameraCalibration,
    ) {
        if (calibration !== cal) return
        val head = awaitHeadPose(frame.realtimeNs)
        val epoch = stableEpoch(frame.realtimeNs)
        // A pose interpolated across a recenter could project the photo onto the wrong wall.
        if (head == null || epoch == null) {
            framesWithoutPose.incrementAndGet()
            return
        }
        val cameraInScene = CoordinateConversions.cameraPoseInScene(head, cal.headFromCamera)
        // Checked before the selector remembers this frame, so a frame the uploader cannot take does not count
        // as the last keyframe.
        if (generation != captureGeneration || !uploader.hasRoom()) return
        val intrinsics = cal.intrinsicsAt(frame) ?: return
        if (!selector.take(frame.realtimeNs, cameraInScene, KeyframeSelector.denseForRoom(keyframesTaken.get()))) return
        // Reuse a preview only if it is the exact camera frame. Never wait on the camera or UI thread.
        val task = if (vision.tagsFrames) previewTask ?: handToVision(frame, generation, cal) else null
        val jpeg = encodeJpeg(frame)
        jpegFailed = jpeg == null
        if (jpeg == null || jpeg.size > MAX_JPEG_BYTES) {
            selector.retryAfterEncodingFailure(frame.realtimeNs)
            framesDropped.incrementAndGet()
            return
        }
        val pose = CoordinateConversions.spatialToCompanionScan(cameraInScene)
        val capturedAt = System.currentTimeMillis() - (SystemClock.elapsedRealtimeNanos() - frame.realtimeNs) / 1_000_000
        val tags = try {
            task?.get(500, TimeUnit.MILLISECONDS).orEmpty()
        } catch (_: java.util.concurrent.TimeoutException) {
            emptyList() // Keep the photo and pose even if the detector falls behind.
        } catch (_: java.util.concurrent.ExecutionException) {
            emptyList()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return
        }
        if (!capturing || generation != captureGeneration) return
        if (calibration !== cal || epoch != epochs.current()) {
            selector.retryAfterEncodingFailure(frame.realtimeNs)
            return
        }
        // Keep the exposure metadata only. Do not retain a YUV frame while waiting for HTTP.
        val exposureNs = frame.realtimeNs
        val timeMs = exposureNs / 1e6
        val queued = uploader.offer(jpeg, onAcknowledged = {
            creditView(generation, cal, cameraInScene, epoch, exposureNs, intrinsics)
        }) { index ->
            KeyframeMeta(
                index = index,
                timestampMs = timeMs,
                capturedAtUnixMs = capturedAt,
                pose = pose,
                epoch = epoch,
                intrinsics = intrinsics,
                sourceWidth = cal.streamWidth,
                sourceHeight = cal.streamHeight,
                distortion = cal.distortion,
                arRunId = "$runPrefix-$generation",
                fixedLensPose = cal.fixedFocus && cal.hasLensPose,
            ).toJson(tags)
        }
        if (!queued && generation == captureGeneration) selector.retryAfterEncodingFailure(frame.realtimeNs)
        if (queued && generation == captureGeneration) {
            if (tags.isNotEmpty()) taggedFrames.incrementAndGet()
            keyframesTaken.incrementAndGet()
            trail.accept(generation, frame.realtimeNs, epoch, cameraInScene, intrinsics, tags, cal.hasLensPose)
        }
    }

    /** Waits (on a worker thread) until the ring buffer has a sample after [realtimeNs], then interpolates. */
    private fun awaitHeadPose(realtimeNs: Long): RigidPose? {
        val deadline = System.nanoTime() + KeyframeSelector.POSE_WAIT_NS
        while (true) {
            val newest = poses.newestTimeNs()
            if (newest != null && newest >= realtimeNs) return poses.interpolate(realtimeNs)
            if (System.nanoTime() > deadline) return null
            try {
                Thread.sleep(4)
            } catch (_: InterruptedException) {
                return null
            }
        }
    }

    // A late reply must never advance a new walk, a reopened camera or a new tracking frame.
    private fun creditView(
        generation: Int, cal: CameraCalibration, pose: RigidPose, epoch: Int, exposureNs: Long, lens: PinholeIntrinsics?,
    ) {
        synchronized(sweepLock) {
            if (generation != captureGeneration || calibration !== cal || epoch != epochs.current()) return
            sweep = sweep.including(pose, epoch, exposureNs / 1e6, lens)
            if (capturing && cal.hasLensPose && lens != null) rescan.accept(exposureNs, epoch, pose, lens)
        }
    }

    private fun writeDatasetFrame(writer: Mq3dreconDatasetWriter, frame: YuvFrame) {
        try {
            // During an upload, only accepted keyframes advance the hint. For a local recording, use
            // a written frame with a matching head pose. Never delay a write while waiting for tracking.
            if (writer.writeFrame(frame) == null) return
            val current = dataset ?: return
            if (capturing && !uploading && current.writer === writer && current.generation == captureGeneration) {
                val head = poses.interpolate(frame.realtimeNs) ?: return
                val epoch = stableEpoch(frame.realtimeNs) ?: return
                val camera = CoordinateConversions.cameraPoseInScene(head, current.lens.headFromCamera)
                val intrinsics = current.lens.intrinsicsAt(frame)
                creditView(current.generation, current.lens, camera, epoch, frame.realtimeNs, intrinsics)
                trail.accept(current.generation, frame.realtimeNs, epoch, camera, intrinsics, emptyList(), current.lens.hasLensPose)
            }
        } catch (e: IOException) {
            Log.w(TAG, "dataset frame not written", e)
        } catch (e: IllegalStateException) {
            // The writer closed between the frame being taken and written.
        }
    }

    private fun drainPoses(writer: Mq3dreconDatasetWriter) {
        try {
            writer.drainHeadPoses(poses)
            writer.flush()
        } catch (e: IOException) {
            Log.w(TAG, "pose rows not written", e)
        } catch (e: IllegalStateException) {
            // Closed.
        }
    }

    /** PoseRingBuffer interpolates over at most 50 ms. Avoid even one sample across a recenter. */
    private fun stableEpoch(timestamp: Long): Int? =
        epochs.epochAt(timestamp).takeIf { it == epochs.current() && it == epochs.epochAt(timestamp - 50_000_000L) }

    /** Attach only the pose sampled for this exact frame. A dropout still allows ordinary photo tags. */
    private fun projectFrame(frame: YuvFrame, generation: Int, cal: CameraCalibration, tags: List<FrameTag>) {
        if (!cal.hasLensPose || calibration !== cal) return
        val timestamp = frame.realtimeNs
        val head = awaitHeadPose(timestamp) ?: return
        val epoch = stableEpoch(timestamp) ?: return
        val intrinsics = cal.intrinsicsAt(frame) ?: return
        sceneGraph.observe(generation, timestamp, epoch, head, cal.headFromCamera, intrinsics, tags)
    }

    /** [crop] is given where a person may be in a frame a pinched object's picture can be taken from. */
    private fun runVision(
        frame: YuvFrame, generation: Int, cal: CameraCalibration, crop: (List<List<Float>>?) -> Unit,
    ): List<FrameTag> {
        if (!capturing || generation != captureGeneration || calibration !== cal) return emptyList()
        try {
            val result = vision.analyze(frame) ?: return emptyList()
            if (!capturing || generation != captureGeneration || calibration !== cal) return emptyList()
            lastVision = "${result.summary} (${result.elapsedMs} ms)"
            val tags = result.tags
            if (vision.tagsFrames) {
                tagError = false
                val previous = preview
                if (previous == null || frame.realtimeNs >= previous.timestamp) {
                    val epoch = epochs.epochAt(frame.realtimeNs)
                    val quality = CaptureQuality.check(frame)
                    val repeated = previous != null && previous.quality == quality && previous.generation == generation &&
                        previous.epoch == epoch && frame.realtimeNs - previous.timestamp in 1L..1_500_000_000L
                    try {
                        projectFrame(frame, generation, cal, tags)
                    } catch (_: IllegalArgumentException) {
                        // Missing or invalid lens data must not drop a valid detector result.
                    }
                    preview = Preview(generation, epoch, frame.realtimeNs, quality,
                        if (repeated) quality?.tip else null)
                }
                crop(result.people)
            }
            Log.i(TAG, "vision: ${tags.size} suggestions in ${result.elapsedMs} ms")
            return tags
        } catch (_: Exception) {
            if (generation == captureGeneration) {
                lastVision = "Could not label this frame"
                tagError = true
            }
            Log.w(TAG, "vision model failed")
            return emptyList()
        }
    }

    /** Only the detection made on this very frame says where in it the object is. */
    private fun serveCrop(frame: YuvFrame, people: List<List<Float>>?) {
        val request = cropRequest.get() ?: return
        val seen = sceneGraph.snapshot(frame.realtimeNs)?.takeIf { it.timestampNs == frame.realtimeNs }
        val box = seen?.nodes?.firstOrNull { it.id == request.objectId }?.bbox
        val result = request.step(frame, box, people, vision, ObjectCrop::encode, ObjectCrop::faceIn) { region ->
            // Unknown without the frame's camera pose or without the hands of its moment.
            seen?.let { hands.shows(frame.realtimeNs, it.cameraPose, it.intrinsics, region) }
        } ?: return
        // Cancelled or replaced meanwhile: the picture goes nowhere.
        if (cropRequest.compareAndSet(request, null)) request.finish(result)
    }

    private fun encodeJpeg(frame: YuvFrame): ByteArray? = encodeJpegBytes { out ->
        val bytes = frame.toNv21(jpegScratch)
        jpegScratch = bytes
        YuvImage(bytes, ImageFormat.NV21, frame.width, frame.height, null)
            .compressToJpeg(Rect(0, 0, frame.width, frame.height), JPEG_QUALITY, out)
    }

    /**
     * What one camera frame is wanted for. Pure, so the gates are tested on the JVM (CaptureGatesTest). Each `due` gate is
     * asked only when the frame could be used for it, so a rate gate is not spent on a frame no worker takes.
     */
    class FramePlan(val keyframe: Boolean, val dataset: Boolean, val datasetDropped: Boolean, val vision: Boolean) {
        val any: Boolean get() = keyframe || dataset || vision

        companion object {
            fun of(
                capturing: Boolean,
                uploading: Boolean,
                keyframeDue: () -> Boolean,
                hasWriter: Boolean,
                datasetDue: () -> Boolean,
                datasetBacklog: Int,
                visionReady: Boolean,
                visionDue: () -> Boolean,
                reviewPaused: Boolean = false,
            ): FramePlan {
                if (reviewPaused) return FramePlan(false, false, false, false)
                val keyframe = capturing && uploading && keyframeDue()
                val datasetIsDue = capturing && hasWriter && datasetDue()
                val dataset = datasetIsDue && datasetBacklog < DATASET_QUEUE
                // Only a capture's frames: outside one the hook would analyse the room with nothing asked of it (FN-176).
                val vision = capturing && visionReady && visionDue()
                return FramePlan(keyframe, dataset, datasetIsDue && !dataset, vision)
            }
        }
    }

    companion object {
        /**
         * Frames waiting for the dataset writer, at most. A frame is a full YUV copy, about 1.8 MB at 1280×960, so this
         * holds about 7 MB, and at the dataset's 3 frames a second the writer is more than a second behind before one drops.
         */
        const val DATASET_QUEUE = 4

        private const val TAG = "CaptureController"

        /** 3 frames a second, OpenQuestCapture's default capture rate. */
        private const val DATASET_PERIOD_NS = 333_333_333L
        /** A busy detector drops previews. Keyframe selection and recording keep their independent rates. */
        private const val VISION_PERIOD_NS = 333_333_333L
        private const val POSE_ROWS_BEFORE_START = 30L

        /** The web client sends quality 0.8 (src/capture/keyframes.ts). */
        internal const val JPEG_QUALITY = 80

        /** Under server/main.ts UPLOAD_MAX_FRAME_BYTES (12 MB by default) with room for the multipart envelope. */
        private const val MAX_JPEG_BYTES = 11_000_000

        private fun singleThread(name: String, queue: Int) = ThreadPoolExecutor(
            1, 1, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue(queue),
            { r -> Thread(r, name) },
            ThreadPoolExecutor.AbortPolicy(),
        )

        private fun submit(executor: ThreadPoolExecutor, work: () -> Unit): Boolean = try {
            executor.execute { work() }
            true
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            false
        }
    }
}

/** A failed compression can leave partial bytes. Neither those nor an empty JPEG should consume an upload index. */
internal fun encodeJpegBytes(compress: (ByteArrayOutputStream) -> Boolean): ByteArray? {
    val out = ByteArrayOutputStream(256 * 1024)
    val encoded = try {
        compress(out)
    } catch (_: RuntimeException) {
        return null
    }
    return if (encoded && out.size() > 0) out.toByteArray() else null
}
