package com.companionintelligence.scan.quest.vision

import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtException
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.util.Log
import com.companionintelligence.scan.quest.capture.YuvFrame
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.Locale

/**
 * On-device inference with two CPU threads. Custom models in internal storage retain the diagnostic path.
 * Only the packaged NanoDet model uses the object decoder. There are no model downloads at runtime.
 * The hook handles the common image-model shape, one float input of [1, 3, H, W] (RGB, 0…1); a dynamic H or W
 * is read as [DEFAULT_SIDE]. Anything else is reported as unsupported rather than guessed at. The CPU execution
 * provider with two threads is used; ONNX Runtime's NNAPI and XNNPACK providers exist but are untried here.
 */
class OnnxVisionModel(private val modelDir: File, private val bundled: (() -> ByteArray)? = null) : VisionModel {
    @Volatile override var tagsFrames = false
        private set
    private var env: OrtEnvironment? = null
    private var session: OrtSession? = null
    private var inputName = ""
    private var inputWidth = 0
    private var inputHeight = 0
    // Only the fixed-size packaged model uses this scratch storage. analyze and
    // close share a lock, and the returned FrameTags contain no tensor storage.
    private class DetectorBuffers {
        val pixels = FloatArray(3 * NanoDet.SIDE * NanoDet.SIDE)
        val input = ByteBuffer.allocateDirect(pixels.size * Float.SIZE_BYTES).order(ByteOrder.nativeOrder()).asFloatBuffer()
        val layers = mutableMapOf<Int, FloatArray>()
    }
    private var detector: DetectorBuffers? = null

    @Volatile
    override var status: VisionStatus = VisionStatus.NotInstalled(File(modelDir, "<name>.onnx").path)
        private set

    @Synchronized
    override fun load() {
        if (session != null) return
        val file = modelDir.listFiles { f -> f.isFile && f.name.endsWith(".onnx", ignoreCase = true) }
            ?.minByOrNull { it.name }
        if (file == null && bundled == null) {
            status = VisionStatus.NotInstalled(File(modelDir, "<name>.onnx").path)
            return
        }
        val name = file?.name ?: "NanoDet"
        try {
            val environment = OrtEnvironment.getEnvironment()
            // 1.32.0 ships a telemetry client; the manifest removes its start-up provider and this turns the
            // runtime's telemetry events off too. The detector runs locally. During an upload, a keyframe may include its tags.
            try {
                environment.setTelemetry(false)
            } catch (e: OrtException) {
                Log.w(TAG, "could not turn ONNX Runtime telemetry off", e)
            }
            val opened = OrtSession.SessionOptions().use { options ->
                options.setIntraOpNumThreads(2)
                options.setInterOpNumThreads(1)
                if (file == null) environment.createSession(requireNotNull(bundled).invoke(), options)
                else environment.createSession(file.absolutePath, options)
            }
            val inputs = opened.inputInfo
            val outputs = opened.outputInfo
            val describe = { m: Map<String, ai.onnxruntime.NodeInfo> ->
                m.entries.joinToString("; ") { (name, info) ->
                    val tensor = info.info as? TensorInfo
                    if (tensor == null) name else "$name ${tensor.type} ${tensor.shape.contentToString()}"
                }
            }
            val single = inputs.entries.singleOrNull()
            val tensor = single?.value?.info as? TensorInfo
            val shape = tensor?.shape
            if (single == null || tensor == null || tensor.type != OnnxJavaType.FLOAT || shape == null ||
                shape.size != 4 || (shape[0] != 1L && shape[0] != -1L) || shape[1] != 3L
            ) {
                opened.close()
                status = VisionStatus.Failed(
                    "$name: the hook needs one float input shaped [1, 3, H, W]; this model has ${describe(inputs)}",
                )
                return
            }
            env = environment
            session = opened
            inputName = single.key
            inputHeight = if (shape[2] > 0) shape[2].toInt() else DEFAULT_SIDE
            inputWidth = if (shape[3] > 0) shape[3].toInt() else DEFAULT_SIDE
            tagsFrames = file == null
            status = VisionStatus.Ready(name, describe(inputs), describe(outputs))
        } catch (e: Exception) {
            status = VisionStatus.Failed("$name: ${e.message ?: e.javaClass.simpleName}")
        } catch (e: UnsatisfiedLinkError) {
            status = VisionStatus.Failed("ONNX Runtime's native library did not load: ${e.message}")
        }
    }

    @Synchronized
    override fun analyze(frame: YuvFrame): VisionResult? {
        val environment = env ?: return null
        val opened = session ?: return null
        val started = System.nanoTime()
        if (tagsFrames) {
            val grid = NanoDet.Grid(frame.width, frame.height)
            val layers = detect(environment, opened, frame, null)
            val tags = NanoDet.decode(grid, layers)
            val people = NanoDet.people(grid, layers)
            return VisionResult("${tags.size} tags", (System.nanoTime() - started) / 1_000_000, tags, people)
        }
        val pixels = FloatBuffer.wrap(yuvToPlanarRgb(frame, inputWidth, inputHeight))
        return run(environment, opened, pixels) { result ->
            val parts = result.take(MAX_OUTPUTS_REPORTED).map { (name, value) ->
                val out = value as? OnnxTensor
                if (out == null) {
                    name
                } else {
                    "$name ${out.info.shape.contentToString()}${floatStats(out)}"
                }
            }
            VisionResult(parts.joinToString("; "), (System.nanoTime() - started) / 1_000_000)
        }
    }

    /** Only the packaged detector knows a person from anything else. */
    @Synchronized
    override fun peopleIn(frame: YuvFrame, region: PixelRegion): List<List<Float>>? {
        val environment = env ?: return null
        val opened = session ?: return null
        if (!tagsFrames) return null
        return NanoDet.people(NanoDet.Grid(region.width, region.height), detect(environment, opened, frame, region))
    }

    /** The packaged detector's output for [frame], or a region of it, in scratch arrays the next call reuses. */
    private fun detect(
        environment: OrtEnvironment, opened: OrtSession, frame: YuvFrame, region: PixelRegion?,
    ): Map<Int, FloatArray> {
        val buffers = detector ?: DetectorBuffers().also { detector = it }
        val pixels = buffers.input.apply {
            clear()
            put(NanoDet.input(frame, buffers.pixels, region))
            flip()
        }
        return run(environment, opened, pixels) { result ->
            result.associate { (_, output) ->
                val floats = (output as OnnxTensor).floatBuffer
                val count = floats.remaining()
                count to buffers.layers.getOrPut(count) { FloatArray(count) }.also { floats.get(it) }
            }
        }
    }

    private fun <T> run(
        environment: OrtEnvironment, opened: OrtSession, pixels: FloatBuffer, read: (OrtSession.Result) -> T,
    ): T {
        val shape = longArrayOf(1, 3, inputHeight.toLong(), inputWidth.toLong())
        return OnnxTensor.createTensor(environment, pixels, shape).use { input ->
            opened.run(mapOf(inputName to input)).use(read)
        }
    }

    private fun floatStats(tensor: OnnxTensor): String {
        if (tensor.info.type != OnnxJavaType.FLOAT) return ""
        val buffer = tensor.floatBuffer ?: return ""
        val n = minOf(buffer.remaining(), MAX_VALUES_SUMMARISED)
        if (n == 0) return ""
        var min = Float.POSITIVE_INFINITY
        var max = Float.NEGATIVE_INFINITY
        var sum = 0.0
        for (i in 0 until n) {
            val v = buffer.get(i)
            if (v < min) min = v
            if (v > max) max = v
            sum += v
        }
        return String.format(Locale.ROOT, " min %.3g max %.3g mean %.3g", min, max, sum / n)
    }

    @Synchronized
    override fun close() {
        session?.close()
        session = null
        env = null
        detector = null
    }

    companion object {
        private const val TAG = "OnnxVisionModel"
        const val DEFAULT_SIDE = 256
        private const val MAX_OUTPUTS_REPORTED = 3
        private const val MAX_VALUES_SUMMARISED = 1_000_000
    }
}
