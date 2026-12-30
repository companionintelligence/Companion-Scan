package com.companionintelligence.scan.quest.vision

import com.companionintelligence.scan.quest.capture.YuvFrame
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/** OpenCV Zoo NanoDet-Plus 416, November 2022. Only the packaged model uses this output layout. */
internal object NanoDet {
    const val SIDE = 416
    const val LIMIT = 8
    private const val MIN_SCORE = 0.38f
    /** Lower than a tag's: a person who may be there counts as there ([people]). */
    private const val PERSON_SCORE = 0.25f
    private const val MAX_PEOPLE = 256
    private val labels = (
        "person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign," +
        "parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella," +
        "handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove," +
        "skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple," +
        "sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed," +
        "dining table,toilet,TV,laptop,mouse,remote,keyboard,phone,microwave,oven,toaster,sink," +
        "refrigerator,book,clock,vase,scissors,teddy bear,hair dryer,toothbrush"
    ).split(',')
    // Never turn a user-edited name into a prompt. Class zero (person) is excluded.
    private val nouns = labels.drop(1).map { it.lowercase() }.toSet()
    fun knownKind(label: String): String? = label.trim().lowercase().takeIf { it in nouns }

    // NanoDet trains on OpenCV images, so the model's planes are blue, green, red, and so are these statistics.
    private val mean = floatArrayOf(103.53f, 116.28f, 123.675f)
    private val std = floatArrayOf(57.375f, 57.12f, 58.395f)

    class Grid(width: Int, height: Int) {
        val w = max(1, width * SIDE / max(width, height))
        val h = max(1, height * SIDE / max(width, height))
        val x = (SIDE - w) / 2
        val y = (SIDE - h) / 2
    }

    fun input(frame: YuvFrame, out: FloatArray = FloatArray(3 * SIDE * SIDE), region: PixelRegion? = null): FloatArray {
        require(out.size == 3 * SIDE * SIDE)
        val grid = Grid(region?.width ?: frame.width, region?.height ?: frame.height)
        for (c in 0..2) {
            val start = c * SIDE * SIDE
            out.fill(-mean[c] / std[c], start, start + SIDE * SIDE)
        }
        sampleRgb(frame, grid.w, grid.h, region) { x, y, r, g, b ->
            val i = (y + grid.y) * SIDE + grid.x + x
            out[i] = (b * 255f - mean[0]) / std[0]
            out[i + SIDE * SIDE] = (g * 255f - mean[1]) / std[1]
            out[i + 2 * SIDE * SIDE] = (r * 255f - mean[2]) / std[2]
        }
        return out
    }

    // The four edges are distributions over eight distances in grid units.
    private fun edge(values: FloatArray, offset: Int, stride: Int): Float {
        var high = values[offset]
        for (bin in 1..7) high = max(high, values[offset + bin])
        var sum = 0.0
        var total = 0.0
        for (bin in 0..7) {
            val weight = exp((values[offset + bin] - high).toDouble())
            sum += weight
            total += bin * weight
        }
        return (stride * total / sum).toFloat()
    }

    fun decode(grid: Grid, layers: Map<Int, FloatArray>): List<FrameTag> {
        val candidates = mutableListOf<FrameTag>()
        for (stride in listOf(8, 16, 32)) {
            val side = SIDE / stride
            val n = side * side
            val scores = layers.getValue(n * 80)
            val distances = layers.getValue(n * 32)
            for (i in 0 until n) {
                var best = -1
                var score = MIN_SCORE
                for (k in labels.indices) {
                    val s = scores[i * 80 + k]
                    if (s > score && s <= 1f) { best = k; score = s }
                }
                // Avoid tagging bystanders.
                if (best <= 0) continue
                val box = box(grid, distances, i, side, stride) ?: continue
                candidates += FrameTag(labels[best], score, box)
            }
        }
        val kept = mutableListOf<FrameTag>()
        for (tag in candidates.sortedByDescending { it.confidence }) {
            // A clipped object can produce nearly identical outlines with different
            // labels. Keep one observation for that region, but allow nested objects.
            if (kept.none { overlaps(it.bbox, tag.bbox, if (it.label == tag.label) .5f else .8f) }) kept += tag
            if (kept.size == LIMIT) break
        }
        return kept
    }

    /**
     * Where a person may be, whether or not another class scores higher there: every box, unmerged, for
     * overlap tests only. Never a tag, never drawn and never sent; a pinched object's picture is kept back over these.
     */
    fun people(grid: Grid, layers: Map<Int, FloatArray>): List<List<Float>> {
        val found = mutableListOf<List<Float>>()
        for (stride in listOf(8, 16, 32)) {
            val side = SIDE / stride
            val n = side * side
            val scores = layers.getValue(n * 80)
            val distances = layers.getValue(n * 32)
            for (i in 0 until n) {
                val score = scores[i * 80]
                // A score or a box that is no number cannot clear anyone: it counts as a person, anywhere.
                if (score < PERSON_SCORE) continue
                found += box(grid, distances, i, side, stride)
                    ?: if ((32 * i until 32 * i + 32).all { distances[it].isFinite() }) continue
                    else listOf(0f, 0f, 1f, 1f)
                // Too many to list: anywhere, so that a list cut short never clears anyone.
                if (found.size == MAX_PEOPLE) return listOf(listOf(0f, 0f, 1f, 1f))
            }
        }
        return found
    }

    /** The box anchor [i] points to, normalized to the picture behind [grid]; null when it lies in the padding. */
    private fun box(grid: Grid, distances: FloatArray, i: Int, side: Int, stride: Int): List<Float>? {
        val x = (i % side) * stride + (stride - 1) / 2f - grid.x
        val y = (i / side) * stride + (stride - 1) / 2f - grid.y
        val left = ((x - edge(distances, 32*i, stride)) / grid.w).coerceIn(0f, 1f)
        val top = ((y - edge(distances, 32*i+8, stride)) / grid.h).coerceIn(0f, 1f)
        val right = ((x + edge(distances, 32*i+16, stride)) / grid.w).coerceIn(0f, 1f)
        val bottom = ((y + edge(distances, 32*i+24, stride)) / grid.h).coerceIn(0f, 1f)
        return if (left < right && top < bottom) listOf(left, top, right, bottom) else null
    }

    private fun overlaps(a: List<Float>, b: List<Float>, threshold: Float): Boolean {
        fun area(box: List<Float>) = (box[2] - box[0]) * (box[3] - box[1])
        val intersection = max(0f, min(a[2], b[2]) - max(a[0], b[0])) * max(0f, min(a[3], b[3]) - max(a[1], b[1]))
        return intersection > threshold * (area(a) + area(b) - intersection)
    }
}
