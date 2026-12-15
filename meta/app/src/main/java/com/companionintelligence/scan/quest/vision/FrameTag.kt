package com.companionintelligence.scan.quest.vision

/** Image coordinates only. A box is not a depth measurement or a persistent 3D landmark. */
data class FrameTag(val label: String, val confidence: Float, val bbox: List<Float>) {
    init {
        require(label.isNotBlank() && label.length <= 60 && confidence in 0f..1f)
        require(bbox.size == 4 && bbox.all { it in 0f..1f } && bbox[0] < bbox[2] && bbox[1] < bbox[3])
    }
}
