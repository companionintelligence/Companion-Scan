package com.companionintelligence.scan.quest

enum class WalkMode(val title: String, val hint: String) {
    LOCAL("Local", "Save a map on this headset. No walk uploads. Pinch to name with Gemma."),
    HYBRID("Hybrid", "Save a local map and send keyframes to your server. Pinch to name locally."),
    SERVER("Server", "Send keyframes to your server. Pinch to identify with server consent.");

    val uploads get() = this != LOCAL
    val keepsMap get() = this != SERVER

    companion object {
        fun read(key: String?) = entries.find { it.name == key } ?: if (key == null) SERVER else LOCAL
    }
}
