package com.companionintelligence.scan.aura

import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.util.UUID
import kotlinx.serialization.json.*

/** One explicit photo selection. No gallery enumeration, history, coordinates or automated replays. */
class AskPhoto internal constructor(
    origin: String,
    private val token: String,
    private val connect: (URL) -> HttpURLConnection,
) {
    constructor(origin: String, token: String) : this(origin, token, { it.openConnection() as HttpURLConnection })

    // Use the same origin, credential and sign-in checks as a full walk upload.
    private val server = AuraServer(origin, token, connect)

    fun ask(photo: File, question: String, model: String? = null): String {
        require(model == null || (token.isNotEmpty() && AuraServer.validModel(model)))
        val prompt = question.trim()
        require(prompt.length in 1..1000) { "Enter a question up to 1,000 characters." }
        require(Regex("kf-[0-9]{5}\\.jpg").matches(photo.name) &&
            Files.isRegularFile(photo.toPath(), NOFOLLOW_LINKS) && photo.length() in 4..MAX_IMAGE.toLong()) {
            "Choose a saved camera photo."
        }
        val jpeg = Files.newInputStream(photo.toPath(), NOFOLLOW_LINKS).use { it.readNBytes(MAX_IMAGE + 1) }
        require(jpeg.size in 4..MAX_IMAGE && jpeg[0] == (-1).toByte() && jpeg[1] == (-40).toByte() &&
            jpeg[jpeg.lastIndex - 1] == (-1).toByte() && jpeg.last() == (-39).toByte()) {
            "This photo is incomplete."
        }
        server.verifyPhoto(requireNotNull(photo.parentFile))
        val boundary = "scan-" + UUID.randomUUID()
        val header = "--$boundary\r\nContent-Disposition: form-data; name=\"image\"; filename=\"view.jpg\"\r\n" +
            "Content-Type: image/jpeg\r\n\r\n"
        val detections = post("/infer", "multipart/form-data; boundary=$boundary",
            header.toByteArray() + jpeg + "\r\n--$boundary--\r\n".toByteArray()) as? JsonArray
            ?: error("Invalid detection reply.")
        val names = detections.take(32).mapNotNull { row ->
            val obj = row as? JsonObject ?: return@mapNotNull null
            val score = (obj["confidence"] as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
            if (score !in 0.45..1.0) return@mapNotNull null
            (obj["label"] as? JsonPrimitive)?.content?.trim()?.lowercase()?.takeIf { it in categories }
        }
        if (names.isEmpty()) return "No recognizable objects in this photo. Try another angle or a closer view."
        val counts = names.groupingBy { it }.eachCount()
        val summary = "Possible matches in this photo\n" + counts.entries.joinToString(" · ") { "${it.key} × ${it.value}" }
        if (token.isBlank()) return "$summary\n\nSign in to a Scan server with Companion Hub for questions."
        val body = buildJsonObject {
            put("question", prompt)
            if (model != null) put("modelId", model)
            putJsonObject("live") {
                put("tracking", false)
                put("photos", 1)
                put("planes", JsonNull)
                put("truncated", names.size < detections.size)
                putJsonArray("observations") {
                    for ((name, n) in counts) addJsonObject {
                        put("kind", name)
                        put("count", n)
                        // Single-frame suggestions have no independent 3D confirmation.
                        put("uncertain", n)
                    }
                }
            }
        }
        val result = try {
            post("/capture/ask", "application/json", body.toString().toByteArray())
        } catch (e: IOException) {
            return "$summary\n\nCompanion could not answer. Check your connection and sign-in."
        }
        val reply = ((result as? JsonObject)?.get("answer") as? JsonPrimitive)
            ?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotBlank() }?.take(2500)
        return if (reply == null) "$summary\n\nNo answer from Companion." else "$reply\n\n$summary"
    }

    private fun post(path: String, type: String, data: ByteArray): JsonElement {
        if (Thread.currentThread().isInterrupted) throw InterruptedException("Cancelled")
        val c = connect(URL(server.origin + path))
        try {
            c.instanceFollowRedirects = false
            c.useCaches = false
            c.connectTimeout = 8000
            c.readTimeout = 45000
            c.requestMethod = "POST"
            c.doOutput = true
            if (token.isNotEmpty()) c.setRequestProperty("Authorization", "Bearer $token")
            c.setRequestProperty("Content-Type", type)
            c.setFixedLengthStreamingMode(data.size)
            c.outputStream.use { stream ->
                for (i in data.indices step 65536) {
                    if (Thread.currentThread().isInterrupted) throw InterruptedException("Cancelled")
                    stream.write(data, i, minOf(65536, data.size - i))
                }
            }
            val code = c.responseCode
            if (code !in 200..299) throw IOException(when (code) {
                401, 403 -> "Sign in again to ask Companion."
                in 300..399 -> "Redirect blocked. Choose the direct Scan server address."
                else -> "Photo analysis unavailable ($code)."
            })
            val bytes = c.inputStream.use { it.readNBytes(262145) }
            require(bytes.size <= 262144) { "Photo analysis reply too large." }
            return runCatching { Json.parseToJsonElement(bytes.decodeToString()) }
                .getOrNull() ?: error("Invalid photo analysis reply.")
        } finally {
            c.disconnect()
        }
    }

    private companion object {
        const val MAX_IMAGE = 11_900_000
        // Default detectionLabels() in src/inference/prompt.ts. Never forward arbitrary text as a category.
        val categories = setOf("sofa", "chair", "table", "desk", "tv", "monitor", "lamp", "plant", "bed", "shelf",
            "cabinet", "door", "window", "rug", "sink", "counter", "picture", "pillow", "tree", "bush")
    }
}
