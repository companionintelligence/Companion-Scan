package com.companionintelligence.scan.quest.capture

import kotlin.math.abs

/** Cheap preview cues. A low gradient can mean a blank wall as well as blur, so never reject a frame on this basis. */
internal enum class CaptureQuality(val tip: String) {
    DARK("Very dark view. Try more light."),
    GLARE("Very bright view. Turn away from glare."),
    LOW_DETAIL("Little detail. Pause near a textured edge.");

    companion object {
        fun check(frame: YuvFrame): CaptureQuality? {
            val w = frame.width
            val h = frame.height
            if (w < 16 || h < 16 || frame.y.rowStride <= 0 || frame.y.pixelStride <= 0 ||
                (h - 1L) * frame.y.rowStride + (w - 1L) * frame.y.pixelStride >= frame.y.bytes.size
            ) return null
            var dark = 0
            var glare = 0
            var detailed = 0
            var count = 0
            for (y in 2 until h - 2 step maxOf(1, h / 36)) {
                for (x in 2 until w - 2 step maxOf(1, w / 48)) {
                    val luma = frame.lumaAt(x, y)
                    if (luma < 32) dark++
                    if (luma > 224) glare++
                    if (abs(luma - frame.lumaAt(x + 2, y)) > 12 || abs(luma - frame.lumaAt(x, y + 2)) > 12) detailed++
                    count++
                }
            }
            return when {
                dark * 10 >= count * 9 -> DARK
                glare * 10 >= count * 9 -> GLARE
                detailed * 100 < count -> LOW_DETAIL
                else -> null
            }
        }
    }
}
