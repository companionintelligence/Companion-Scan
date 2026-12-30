package com.companionintelligence.scan

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONArray
import java.io.File
import java.nio.FloatBuffer
import kotlin.math.roundToInt

/** Optional raw YOLOE ONNX profile for side-by-side evaluation. No weights in the app or download API. */
internal class LocalSegmenter private constructor(private val session: OrtSession, private val labels: List<String>) {
    companion object {
        private const val SIDE = 640
        private const val GRID = 160
        private const val N = 8400
        private const val MASK = 32
        private const val MIN = .15f

        fun open(context: Context): LocalSegmenter? {
            if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0 ||
                !context.packageName.endsWith(".modestest")) return null
            val weights = File(context.noBackupFilesDir, "detector.onnx")
            if (!weights.exists()) return null
            require(weights.length() in 1..64_000_000L)
            val names = JSONArray(File(context.noBackupFilesDir, "labels.json").readText())
            require(names.length() in 1..128)
            val labels = List(names.length()) { names.getString(it) }
            val env = OrtEnvironment.getEnvironment()
            env.setTelemetry(false)
            return OrtSession.SessionOptions().use { opt ->
                opt.setIntraOpNumThreads(3)
                LocalSegmenter(env.createSession(weights.path, opt), labels)
            }
        }
    }

    fun close() = session.close()

    fun detect(frame: Bitmap, includeMasks: Boolean): JSObject {
        val scale = SIDE.toDouble() / maxOf(frame.width, frame.height)
        val w = (frame.width * scale).roundToInt().coerceAtLeast(1)
        val h = (frame.height * scale).roundToInt().coerceAtLeast(1)
        val dx = (SIDE - w) / 2
        val dy = (SIDE - h) / 2
        val resized = Bitmap.createScaledBitmap(frame, w, h, true)
        val pixels = IntArray(SIDE * SIDE) { 0x727272 }
        resized.getPixels(pixels, dy * SIDE + dx, SIDE, 0, 0, w, h)
        if (frame !== resized) resized.recycle()
        val input = FloatArray(3 * pixels.size)
        for ((i, v) in pixels.withIndex()) {
            input[i] = ((v ushr 16) and 255) / 255f
            input[i + pixels.size] = ((v ushr 8) and 255) / 255f
            input[i + pixels.size * 2] = (v and 255) / 255f
        }
        val env = OrtEnvironment.getEnvironment()
        val shape = longArrayOf(1, 3, SIDE.toLong(), SIDE.toLong())
        return OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape).use { tensor ->
            session.run(mapOf(session.inputNames.single() to tensor)).use { result ->
                fun read(index: Int, length: Int): FloatArray {
                    val buf = (result[index] as OnnxTensor).floatBuffer
                    require(buf.remaining() == length)
                    return FloatArray(length).also { buf.get(it) }
                }
                val rows = read(0, N * (4 + labels.size + MASK))
                val proto = read(1, MASK * GRID * GRID)
                val output = JSArray()
                val kept = mutableListOf<Proposal>()
                for (p in proposals(rows)) {
                    if (kept.any { it.label == p.label && it.iou(p) > .55f }) continue
                    val b = p.box.mapIndexed { i, value ->
                        (if (i % 2 == 0) (value - dx) / w else (value - dy) / h).coerceIn(0f, 1f)
                    }
                    if (b[0] >= b[2] || b[1] >= b[3]) continue
                    if (!includeMasks && p.confidence < .45f) break
                    val bits = if (includeMasks) mask(rows, proto, p, 0, 0, SIDE, SIDE)
                               else mask(rows, proto, p, dx, dy, w, h)
                    kept.add(p)
                    val row = JSObject().put("label", p.label).put("confidence", p.confidence.toDouble())
                        .put("bbox", JSArray(b)).put("description", "")
                    if (includeMasks) {
                        row.put("maskBits", Base64.encodeToString(bits, Base64.NO_WRAP))
                    } else {
                        val point = MaskAnchor.find(bits, GRID) ?: continue
                        row.put("maskPoint", JSArray(listOf((4 * point.first - dx) / w, (4 * point.second - dy) / h)))
                    }
                    output.put(row)
                    if (kept.size == (if (includeMasks) 40 else 12)) break
                }
                JSObject().put("detections", output).put("profile", "seg640")
            }
        }
    }

    private data class Proposal(val index: Int, val label: String, val confidence: Float, val box: FloatArray) {
        fun iou(other: Proposal): Float {
            fun area(b: FloatArray) = (b[2] - b[0]) * (b[3] - b[1])
            val a = box
            val b = other.box
            val overlap = maxOf(0f, minOf(a[2], b[2]) - maxOf(a[0], b[0])) *
                maxOf(0f, minOf(a[3], b[3]) - maxOf(a[1], b[1]))
            return overlap / (area(a) + area(b) - overlap)
        }
    }

    private fun proposals(rows: FloatArray): List<Proposal> {
        val found = mutableListOf<Proposal>()
        for (i in 0 until N) {
            var best = -1
            var score = MIN
            for (k in labels.indices) {
                val value = rows[(4 + k) * N + i]
                if (value > score) { score = value; best = k }
            }
            if (best < 0 || labels[best] == "person") continue
            val x = rows[i]
            val y = rows[i + N]
            val w = rows[i + 2 * N] * .5f
            val h = rows[i + 3 * N] * .5f
            if (w > 0 && h > 0) found.add(Proposal(i, labels[best], score, floatArrayOf(x-w, y-h, x+w, y+h)))
        }
        return found.sortedByDescending { it.confidence }
    }

    // Only the QA collector requests the bitset. It is never attached to live uploads.
    private fun mask(rows: FloatArray, proto: FloatArray, p: Proposal, dx: Int, dy: Int, w: Int, h: Int): ByteArray {
        val bits = ByteArray(GRID * GRID / 8)
        val b = p.box.map { (it / 4).roundToInt().coerceIn(0, GRID) }
        val coeff = FloatArray(MASK) { rows[(4 + labels.size + it) * N + p.index] }
        for (y in b[1] until b[3]) for (x in b[0] until b[2]) {
            if (4*x + 2 !in dx until dx+w || 4*y + 2 !in dy until dy+h) continue
            val pixel = y * GRID + x
            var sum = 0f
            for (k in 0 until MASK) sum += coeff[k] * proto[k * GRID * GRID + pixel]
            if (sum > 0f) bits[pixel/8] = (bits[pixel/8].toInt() or (1 shl (pixel%8))).toByte()
        }
        return bits
    }
}
