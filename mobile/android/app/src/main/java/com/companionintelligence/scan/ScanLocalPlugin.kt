package com.companionintelligence.scan

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import com.companionintelligence.local.LocalNames
import com.companionintelligence.scan.quest.vision.NanoDet
import com.getcapacitor.*
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.nio.FloatBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Bounded, in-memory inference for the bundled Android app. Shares the headset's decoder and weights. */
@CapacitorPlugin(name = "ScanLocal")
class ScanLocalPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean()
    private var detector: OrtSession? = null
    private val segmenter = lazy { LocalSegmenter.open(context) }
    private val names by lazy { LocalNames.get(context) }

    /** Also clears what a model download left behind when the app ended during it. */
    override fun load() { LocalNames.get(context) }

    @PluginMethod fun state(call: PluginCall) {
        call.resolve(JSObject().put("status", names.status()).put("action", names.action()))
    }

    @PluginMethod fun manage(call: PluginCall) {
        names.manage()
        state(call)
    }

    @PluginMethod fun detect(call: PluginCall) {
        val data = call.getString("jpeg")
        if (data.isNullOrEmpty() || data.length > 16_000_000 || !busy.compareAndSet(false, true)) {
            call.reject("Photo too large or detector busy")
            return
        }
        worker.execute {
            val output = try {
                val bytes = Base64.decode(data, Base64.DEFAULT)
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                require(opts.outWidth in 1..16384 && opts.outHeight in 1..16384)
                opts.inJustDecodeBounds = false
                while (maxOf(opts.outWidth, opts.outHeight) / opts.inSampleSize.coerceAtLeast(1) > 2048)
                    opts.inSampleSize = 2 * opts.inSampleSize.coerceAtLeast(1)
                val frame = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts))
                try { infer(frame, call.getBoolean("name", false) == true, call.getBoolean("masks", false) == true) } finally { frame.recycle() }
            } catch (_: Exception) {
                busy.set(false)
                call.reject("On-device detection unavailable")
                return@execute
            } catch (_: LinkageError) {
                busy.set(false)
                call.reject("Detector unavailable for this device")
                return@execute
            }
            // Release the slot before replying. Capacitor can dispatch the next frame immediately.
            val (response, crop) = output
            if (crop == null) {
                busy.set(false)
                call.resolve(response)
            } else {
                names.suggest(crop) { name ->
                    if (name != null) response.put("suggestion", name)
                    busy.set(false)
                    call.resolve(response)
                }
            }
        }
    }

    private fun infer(frame: Bitmap, manual: Boolean, masks: Boolean): Pair<JSObject, ByteArray?> {
        segmenter.value?.let { return it.detect(frame, masks) to null }
        val env = OrtEnvironment.getEnvironment()
        val session = detector ?: OrtSession.SessionOptions().use { options ->
            env.setTelemetry(false)
            options.setIntraOpNumThreads(2)
            val weights = context.assets.open("nanodet.onnx").use { it.readBytes() }
            env.createSession(weights, options).also { detector = it }
        }
        val grid = NanoDet.Grid(frame.width, frame.height)
        val side = NanoDet.SIDE
        val resized = Bitmap.createScaledBitmap(frame, grid.w, grid.h, true)
        val pixels = IntArray(side * side)
        resized.getPixels(pixels, grid.y * side + grid.x, side, 0, 0, grid.w, grid.h)
        if (frame !== resized) resized.recycle()
        val input = FloatArray(3 * pixels.size)
        for ((i, v) in pixels.withIndex()) {
            input[i] = ((v and 255) - 103.53f) / 57.375f
            input[i + pixels.size] = (((v ushr 8) and 255) - 116.28f) / 57.12f
            input[i + pixels.size * 2] = (((v ushr 16) and 255) - 123.675f) / 58.395f
        }
        val layers = mutableMapOf<Int, FloatArray>()
        val shape = longArrayOf(1, 3, side.toLong(), side.toLong())
        OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape).use { tensor ->
            session.run(mapOf(session.inputNames.first() to tensor)).use { result ->
                for ((_, output) in result) {
                    val buffer = (output as OnnxTensor).floatBuffer
                    layers[buffer.remaining()] = FloatArray(buffer.remaining()).also { buffer.get(it) }
                }
            }
        }
        val tags = NanoDet.decode(grid, layers).filter { it.confidence >= .45f }.take(8)
        val response = JSObject()
        val rows = JSArray()
        for (tag in tags) {
            rows.put(JSObject().put("label", tag.label).put("confidence", tag.confidence.toDouble())
                .put("bbox", JSArray(tag.bbox)).put("description", ""))
        }
        response.put("detections", rows)
        // Explicit shutter tap, optional model and no possible person anywhere in frame.
        if (manual && names.installed() && tags.isNotEmpty() && NanoDet.people(grid, layers).isEmpty()) {
            val b = tags.first().bbox
            val dx = (b[2] - b[0]) * .15f
            val dy = (b[3] - b[1]) * .15f
            val x = ((b[0] - dx).coerceAtLeast(0f) * frame.width).toInt()
            val y = ((b[1] - dy).coerceAtLeast(0f) * frame.height).toInt()
            val w = ((b[2] + dx).coerceAtMost(1f) * frame.width).toInt() - x
            val h = ((b[3] + dy).coerceAtMost(1f) * frame.height).toInt() - y
            if (minOf(w,h) >= 32) {
                val crop = Bitmap.createBitmap(frame, x, y, w, h)
                val jpeg = ByteArrayOutputStream()
                crop.compress(Bitmap.CompressFormat.JPEG, 88, jpeg)
                if (crop !== frame) crop.recycle()
                return response to jpeg.toByteArray()
            }
        }
        return response to null
    }

    override fun handleOnDestroy() {
        worker.execute { detector?.close(); if (segmenter.isInitialized()) segmenter.value?.close() }
        worker.shutdown()
        names.release()
    }
}
