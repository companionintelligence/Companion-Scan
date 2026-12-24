package com.companionintelligence.scan.quest.vision

import com.companionintelligence.scan.quest.capture.YuvFrame
import java.io.Closeable

/**
 * Only the bundled detector produces frame tags. Custom model summaries stay on the headset.
 */
interface VisionModel : Closeable {
    val status: VisionStatus
    val tagsFrames: Boolean get() = false

    /** Looks for a model and opens it. Blocking (opening a model can take seconds); call off the render thread. */
    fun load()

    /** Runs the model on one frame, or returns null when no model is loaded. Blocking; call off the render thread. */
    fun analyze(frame: YuvFrame): VisionResult?

    /**
     * Where a person may be inside [region] of [frame], normalized to the region; empty when none is found. Null when
     * this model cannot tell, so that nothing is taken to be free of people. Blocking; call off the render thread.
     */
    fun peopleIn(frame: YuvFrame, region: PixelRegion): List<List<Float>>? = null
}

sealed interface VisionStatus {
    /** No model file was found. [expectedPath] is where one would be read from. */
    data class NotInstalled(val expectedPath: String) : VisionStatus

    data class Ready(val modelName: String, val inputs: String, val outputs: String) : VisionStatus

    data class Failed(val reason: String) : VisionStatus
}

/** A part of a camera frame, in its pixels. */
data class PixelRegion(val left: Int, val top: Int, val width: Int, val height: Int)

/** [people] as [VisionModel.peopleIn], for the whole frame. */
data class VisionResult(
    val summary: String, val elapsedMs: Long, val tags: List<FrameTag> = emptyList(),
    val people: List<List<Float>>? = null,
)

/**
 * Converts a YUV_420_888 frame to a planar float RGB tensor (channel-first, values 0…1) of [outWidth] ×
 * [outHeight], sampling the nearest source pixel. Full-range BT.601, the JFIF convention Camera2's YUV output
 * normally uses. Pure, so it is unit-tested.
 */
fun yuvToPlanarRgb(frame: YuvFrame, outWidth: Int, outHeight: Int): FloatArray {
    require(outWidth > 0 && outHeight > 0) { "output size must be positive" }
    val plane = outWidth * outHeight
    val out = FloatArray(plane * 3)
    sampleRgb(frame, outWidth, outHeight) { col, row, r, g, b ->
        val i = row * outWidth + col
        out[i] = r
        out[plane + i] = g
        out[2 * plane + i] = b
    }
    return out
}

/** Sample directly into either input layout without a Triple and boxed values per pixel. [region] null: all of it. */
internal inline fun sampleRgb(
    frame: YuvFrame, outWidth: Int, outHeight: Int, region: PixelRegion? = null,
    write: (Int, Int, Float, Float, Float) -> Unit,
) {
    val left = region?.left ?: 0
    val top = region?.top ?: 0
    val width = region?.width ?: frame.width
    val height = region?.height ?: frame.height
    for (row in 0 until outHeight) {
        val sy = top + minOf(height - 1, (row * height) / outHeight)
        for (col in 0 until outWidth) {
            val sx = left + minOf(width - 1, (col * width) / outWidth)
            val yy = frame.lumaAt(sx, sy)
            val d = frame.u.sample(sx / 2, sy / 2) - 128
            val e = frame.v.sample(sx / 2, sy / 2) - 128
            val r = (yy + 1.402 * e).coerceIn(0.0, 255.0)
            val g = (yy - 0.344136 * d - 0.714136 * e).coerceIn(0.0, 255.0)
            val b = (yy + 1.772 * d).coerceIn(0.0, 255.0)
            write(col, row, (r / 255.0).toFloat(), (g / 255.0).toFloat(), (b / 255.0).toFloat())
        }
    }
}
