package com.companionintelligence.scan.aura

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import kotlinx.serialization.json.*

/** Blocking, read-only status for an Aura walk registered without a Place. */
class AuraSolve internal constructor(
    origin: String,
    private val token: String,
    private val connect: (URL) -> HttpURLConnection,
) {
    constructor(origin: String, token: String) : this(origin, token, { it.openConnection() as HttpURLConnection })

    // Apply the upload client's exact origin, loopback and credential restrictions.
    private val jobs = URI(AuraServer(origin, token).origin + "/worlds/default/jobs").toURL()

    fun summary(scanId: String): String {
        if (scanId.isBlank()) return UNKNOWN
        if (Thread.currentThread().isInterrupted) throw InterruptedException()
        val conn = connect(jobs)
        return try {
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.connectTimeout = 5000
            conn.readTimeout = 10000
            conn.setRequestProperty("Accept", "application/json")
            if (token.isNotEmpty()) conn.setRequestProperty("Authorization", "Bearer $token")
            when (conn.responseCode) {
                401, 403 -> "Sign in to the original Scan server to check reconstruction."
                200 -> {
                    val bytes = conn.inputStream.use { it.readNBytes(MAX_REPLY + 1) }
                    if (bytes.size > MAX_REPLY) return UNKNOWN
                    val rows = try { Json.parseToJsonElement(bytes.decodeToString()) as? JsonArray }
                        catch (_: IllegalArgumentException) { null }
                    // The server sorts newest first. Never substitute another scan or a previous
                    // successful run for the current one. Raw job text can contain names and paths.
                    val job = rows?.asSequence()?.filterIsInstance<JsonObject>()?.firstOrNull {
                        it.text("scanId") == scanId && it.text("type") == "colmap-poses"
                    }
                    if (job == null) UNKNOWN else describe(job, scanId)
                }
                else -> UNKNOWN
            }
        } catch (_: IOException) {
            "Server unreachable. Reconnect to check reconstruction."
        } finally {
            conn.disconnect()
        }
    }

    private fun describe(job: JsonObject, scanId: String): String {
        val count = (job["payload"] as? JsonObject)?.number("frameCount")
        val photos = count?.let { "$it photos" } ?: "your photos"
        when (job.text("status")) {
            "queued" -> return "Reconstruction queued. Waiting for a worker."
            "processing" -> return "Reconstructing from $photos. Check again shortly."
            "failed" -> return "Reconstruction failed. Check the job in the editor before scanning again."
            "completed" -> Unit
            else -> return UNKNOWN
        }
        val artifacts = (job["artifacts"] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
        if (job.text("outcome") == "skipped" || artifacts.any { it.text("type") == "colmap-poses-skip" }) {
            return if (count != null && count < 8) "Too few photos. Walk slowly and save at least 8 overlapping views."
                else "Reconstruction skipped. Check the server’s COLMAP setup in the editor."
        }
        val meta = artifacts.singleOrNull { it.text("type") == "colmap-poses" }?.get("metadata") as? JsonObject
            ?: return UNKNOWN
        val degenerate = (meta["degenerate"] as? JsonPrimitive)?.booleanOrNull
        val verdict = meta.text("reviewStatus")
        if (degenerate == true || verdict == "needs-rescan") {
            val reasons = (meta["degenerateReasons"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty()
            return when {
                "tracking-path-mismatch" in reasons -> "Tracking shifted. Start a new walk and keep a textured edge in view."
                "no-station-baseline" in reasons -> "Too little sideways movement. Step around the subject and keep it in view."
                "low-registration-ratio" in reasons -> "Too few matching views. Move more slowly and overlap nearby photos."
                "too-few-points" in reasons -> "Too few points. Add light and include textured edges from different angles."
                else -> "More views needed. Walk a wider arc with overlapping photos."
            }
        }
        if (verdict == "needs-review") return "Reconstruction needs review. Check alignment in the editor."
        val glb = artifacts.singleOrNull { it.text("type") == "scan-glb" }?.get("metadata") as? JsonObject
        val images = meta.number("registeredImages")
        val points = glb?.number("pointCount")
        if (verdict != "ready" || degenerate != false || glb?.text("scanId") != scanId ||
            meta.text("sessionId") == null || glb.text("sessionId") != meta.text("sessionId") ||
            images == null || images <= 0 || points == null || points <= 0) {
            return "Solve finished. A usable point cloud is unconfirmed. Check the editor."
        }
        return "Point cloud ready for review. $images photos aligned · $points points."
    }

    private companion object {
        const val MAX_REPLY = 4 * 1024 * 1024
        const val UNKNOWN = "Reconstruction status unavailable. Check again or open the editor."
        fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
        fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 }
    }
}
