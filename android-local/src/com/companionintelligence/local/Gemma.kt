package com.companionintelligence.local

import com.google.ai.edge.litertlm.*

/** No tools, persistent conversation or prompt assembled from untrusted model text. */
internal class Gemma(path: String, cache: String) : AutoCloseable {
    private val engine = Engine(EngineConfig(modelPath = path, backend = Backend.GPU(),
        visionBackend = Backend.GPU(), maxNumImages = 1, cacheDir = cache))

    init {
        try { engine.initialize() } catch (e: Throwable) { engine.close(); throw e }
    }

    fun name(crop: ByteArray): String? {
        val prompt = Contents.of(Content.ImageBytes(crop), Content.Text(
            "Name the main object at the center of this cropped photo in one short English noun phrase. " +
            "Use the singular everyday object type only. If unclear answer unknown. No punctuation or explanation."))
        return engine.createConversation(ConversationConfig()).use { chat ->
            val response = chat.sendMessage(prompt, emptyMap(), null, null, null, 24)
            response.contents.contents.filterIsInstance<Content.Text>().singleOrNull()?.text?.trim()
                ?.takeIf { !it.equals("unknown", true) && it.matches(Regex("[\\p{L}][\\p{L}0-9 '-]{0,39}")) }
        }
    }

    override fun close() = engine.close()
}
