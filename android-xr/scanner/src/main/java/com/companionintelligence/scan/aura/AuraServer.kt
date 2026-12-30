package com.companionintelligence.scan.aura

import com.companionintelligence.scan.androidxr.probe.RecordingFormat
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import kotlinx.serialization.json.*

/** Blocking. Each transfer keeps its own immutable server and identity. Never follow a redirect with a photo or code. */
class AuraServer internal constructor(
    origin: String,
    private val token: String,
    private val connect: (URL) -> HttpURLConnection,
) {
    constructor(origin: String, token: String = "") : this(origin, token, { it.openConnection() as HttpURLConnection })

    val origin = origin.removeSuffix("/")

    init {
        val uri = runCatching { URI(this.origin) }.getOrNull()
        require(this.origin == LOOPBACK || (uri != null && uri.scheme == "https" && uri.host != null &&
            uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null && uri.rawPath.isEmpty() &&
            (uri.port == -1 || uri.port in 1..65535) && !uri.rawAuthority.endsWith(":"))) {
            "Use an HTTPS server address without a path, or choose USB."
        }
        require(token.isEmpty() || (this.origin != LOOPBACK && token.length <= 16384 && token.all { it.code in 33..126 })) {
            "Sign in again for this server."
        }
    }

    private fun account(guard: Guard? = null): String? {
        check(request("/health", guard = guard).text("status") == "ok") { "Scan server not ready." }
        val enabled = request("/authenticate/status", guard = guard)["enabled"]?.jsonPrimitive?.boolean
            ?: error("Scan sign-in status unavailable.")
        if (!enabled && token.isEmpty()) return null
        check(enabled && token.isNotEmpty()) { "Sign in to this Scan server first." }
        return request("/authenticate/whoami", guard = guard).text("sub")?.takeIf { it.isNotBlank() }
            ?: error("Sign in again to verify your account.")
    }

    /** Queued checks use the same immutable origin and credential that registered the scan. */
    internal fun reconstructionStatus(scanId: String) = AuraSolve(origin, token, connect).summary(scanId)

    /** Choices are catalog values, never endpoints or user-entered routing hints. */
    internal fun models(): List<String> {
        check(token.isNotEmpty()) { "Sign in to choose a model." }
        val data = request("/capture/ask/models")
        val default = data.text("defaultModel")
        val models = data.getValue("models").jsonArray
        require(models.size in 1..64)
        val ids = models.map {
            require(it is JsonPrimitive && it.isString && validModel(it.content))
            it.content
        }
        require(default != null && default in ids && ids.distinct().size == ids.size)
        return listOf(default) + ids.filterNot { it == default }
    }

    internal fun verifyPhoto(dir: File) = WalkStore.checkDestination(dir, origin, account())

    /** Recheck identity before changing the visible library. Keep credentials out of its path. */
    internal fun library(base: File): WalkStore {
        val owner = account()
        val store = WalkStore.connected(base, origin, owner)
        if (owner != null) synchronized(transferLock) {
            store.recoverLegacy { dir ->
                ensureActive()
                runCatching {
                    val saved = readReceipt(File(dir, RECEIPT))
                    val id = saved.text("sessionId").orEmpty()
                    require(Regex("sess-[a-z0-9-]{1,128}").matches(id))
                    val take = Take(dir)
                    take.read()
                    Receipt(take, owner, id).verify(saved)
                }.isSuccess
            }
        }
        return store
    }

    fun check(): String = if (account() != null) "Signed in to ${URI(origin).host}"
        else if (origin == LOOPBACK) "Mac connected over USB" else "Connected without sign-in"

    /** Scan's quick sign-in. Display the match to the wearer. Approval happens on the computer. */
    fun pair(code: String, showMatch: (String) -> Unit = {}): String {
        require(origin != LOOPBACK) { "Use your HTTPS Scan server for sign-in." }
        val invite = quickInvite(code)
        val joined = post("/authenticate/pair/join", buildJsonObject {
            put("client", "phone") // Scan's native app channel, not the browser cookie flow.
            put("deviceName", "Scan for XREAL Aura")
            put("invite", invite)
        })
        val codeId = joined.text("deviceCode").orEmpty()
        check(Regex("[A-Za-z0-9_-]{43}").matches(codeId)) { "Get a new sign-in code." }
        val device = buildJsonObject { put("deviceCode", codeId) }
        var received = false
        try {
            val match = joined.text("match").orEmpty()
            val ttl = joined.getValue("expiresIn").jsonPrimitive.int.coerceIn(0, 300)
            check(Regex("[0-9]{6}").matches(match) && ttl > 0) { "Get a new quick sign-in code." }
            val end = System.nanoTime() + ttl * 1_000_000_000L
            showMatch(match)
            while (System.nanoTime() < end) {
                Thread.sleep(2000)
                val reply = post("/authenticate/pair/token", device)
                if (reply["pending"]?.jsonPrimitive?.booleanOrNull == true) continue
                val bearer = reply.text("token")?.takeIf { it.isNotBlank() } ?: error("Approval failed.")
                received = true
                AuraServer(origin, bearer, connect).account()
                return bearer
            }
            error("Sign-in expired. Get a fresh code.")
        } finally {
            if (!received) runCatching { post("/authenticate/pair/cancel", device) }
        }
    }

    private class Frame(val file: File, val meta: JsonObject, val digest: ByteArray) {
        val metadataDigest = sha(meta.toString().toByteArray())
    }

    /** WalkJournal publishes a count only after syncing a complete JPEG and a newline. A later
     * row may already be half written. A live sender reads only the newly committed prefix. */
    private class Take(val directory: File) {
        val frames = ArrayList<Frame>()
        private var offset = 0L
        private val manifest = File(directory, "keyframes.jsonl")

        fun read(committed: Int? = null) {
            val length = manifest.length()
            require(length in 1..8_388_608L && length >= offset && manifest.isFile && !Files.isSymbolicLink(manifest.toPath())) {
                "No complete scan found."
            }
            if (committed != null) require(committed in frames.size..2000)
            val bytes = manifest.inputStream().use {
                it.channel.position(offset)
                it.readNBytes((length - offset).toInt())
            }
            var start = 0
            for (i in bytes.indices) {
                if (committed != null && frames.size == committed) break
                if (bytes[i] != 10.toByte()) continue
                ensureActive()
                append(String(bytes, start, i - start, Charsets.UTF_8))
                offset += i + 1 - start
                start = i + 1
            }
            require(if (committed == null) offset == length else frames.size == committed) { "Incomplete photo record." }
        }

        private fun append(line: String) {
            val index = frames.size
            val row = Json.parseToJsonElement(line).jsonObject
            val name = RecordingFormat.keyframeFileName(index)
            val file = File(directory, name)
            require(row.text("file") == name && row.getValue("index").jsonPrimitive.int == index &&
                file.isFile && !Files.isSymbolicLink(file.toPath()) && file.length() in 1..11_900_000L &&
                file.length() == row.getValue("bytes").jsonPrimitive.long) { "Missing or incomplete photo ${index + 1}." }
            val previous = frames.lastOrNull()?.meta
            val segment = row.getValue("epoch").jsonPrimitive.int
            require(segment >= 0 && (previous == null || previous.getValue("epoch").jsonPrimitive.int == segment)) {
                "Tracking changed. Keep the parts separate."
            }
            val stamp = row.getValue("timestamp").jsonPrimitive.double
            require(stamp.isFinite() && (previous == null || stamp > previous.getValue("timestamp").jsonPrimitive.double) &&
                row.text("scaleMode") == "native-metric" && row["pose"] is JsonObject && row["intrinsics"] is JsonObject) {
                "Check the tracked photo metadata."
            }
            frames.add(Frame(file, JsonObject(row.filterKeys { it in META }), sha(file.readBytes())))
        }
    }

    private class Guard {
        @Volatile var cancelled = false
        @Volatile var current: HttpURLConnection? = null
        fun checkActive() {
            ensureActive()
            if (cancelled) throw InterruptedException("Transfer paused.")
        }
    }

    /** No IO until the caller explicitly sends a committed count. One stream per walk. */
    fun live(directory: File) = Live(directory)

    inner class Live internal constructor(directory: File) {
        private val take = Take(directory)
        private val guard = Guard()
        private var receipt: Receipt? = null
        private var acknowledged = 0

        /** Acknowledge only server-confirmed photos. Never finalize here, even on the last frame. */
        fun send(count: Int): Int = synchronized(transferLock) {
            guard.checkActive()
            require(count in 0..2000)
            if (count <= acknowledged) return@synchronized acknowledged
            take.read(count)
            val cached = receipt
            receipt = null // After any failure, reconcile with the server before offering the next photo.
            val session = cached ?: open(take, guard)
            val existing = if (cached == null) {
                val state = session.state(guard)
                check(!state.settled()) { "This walk has already been saved." }
                indices(state).toSet()
            } else null
            session.pin()
            for (index in (if (existing != null) 0 else acknowledged) until count) {
                guard.checkActive()
                if (existing?.contains(index) != true) session.sendFrame(index, guard)
            }
            acknowledged = count
            receipt = session
            count
        }

        /** Call from a worker. A late acknowledgement is recovered by the next explicit upload. */
        fun cancel() {
            guard.cancelled = true
            guard.current?.disconnect()
        }
    }

    /** Persist the digest of every offered row *before* sending any of them. Previously deployed
     * fixed-length receipts have no offered count and bind to the entire take. */
    private inner class Receipt(val take: Take, val owner: String?, val id: String) {
        val path = "/sessions/$id"
        val file = File(take.directory, RECEIPT)
        private var previous: String? = null

        private fun key(count: Int, legacy: Boolean = false): String {
            require(count in 1..take.frames.size) { "This recording no longer matches the transfer." }
            return MessageDigest.getInstance("SHA-256").apply {
                update(buildJsonArray { add(origin); add(owner); if (!legacy) add(id) }.toString().toByteArray())
                for (i in 0 until count) {
                    update(take.frames[i].metadataDigest)
                    update(take.frames[i].digest)
                }
            }.digest().joinToString("") { "%02x".format(it) }
        }

        fun verify(record: JsonObject) {
            val count = record["offered"]?.jsonPrimitive?.int
            val expected = key(count ?: take.frames.size, count == null)
            check(record.text("key") == expected) { "Retry with the original recording, server and account." }
            previous = expected
        }

        fun pin(complete: Boolean = false) {
            val current = previous
            if (current != null) {
                val disk = readReceipt(file)
                check(disk.text("key") == current && disk.text("sessionId") == id &&
                    (complete || disk["complete"]?.jsonPrimitive?.boolean != true)) { "This transfer has closed or changed." }
            }
            val digest = key(take.frames.size)
            val data = buildJsonObject {
                put("key", digest)
                put("sessionId", id)
                put("offered", take.frames.size)
                put("complete", complete)
            }
            val temp = File(take.directory, ".transfer.tmp")
            temp.outputStream().use { out -> out.write(data.toString().toByteArray()); out.fd.sync() }
            Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            previous = digest
        }

        fun state(guard: Guard? = null): JsonObject = request(path, guard = guard).also {
            checkOwner(it, owner)
            check(it.text("sessionId") == id) { "Server returned a different scan." }
            val present = indices(it)
            check(present.size == present.distinct().size && present.all { i -> i in take.frames.indices }) {
                "Unexpected server photos."
            }
        }

        fun sendFrame(index: Int, guard: Guard? = null) {
            val frame = take.frames[index]
            val image = frame.file.readBytes()
            check(sha(image).contentEquals(frame.digest)) { "The recording changed during upload." }
            val boundary = "aura-" + UUID.randomUUID()
            val part = ("--$boundary\r\nContent-Disposition: form-data; name=\"meta\"\r\n\r\n${frame.meta}\r\n" +
                "--$boundary\r\nContent-Disposition: form-data; name=\"image\"; filename=\"${frame.file.name}\"\r\n" +
                "Content-Type: image/jpeg\r\n\r\n").toByteArray()
            val reply = request("$path/keyframes", part + image + "\r\n--$boundary--\r\n".toByteArray(),
                "multipart/form-data; boundary=$boundary", guard)
            check(reply["ok"]?.jsonPrimitive?.booleanOrNull == true && reply["index"]?.jsonPrimitive?.intOrNull == index) {
                "Photo transfer incomplete. Retry save."
            }
        }
    }

    private fun open(take: Take, guard: Guard? = null, forWithdrawal: Boolean = false): Receipt {
        val file = File(take.directory, RECEIPT)
        val saved = if (file.exists()) readReceipt(file) else null
        if (forWithdrawal) {
            check(saved != null) { "No pending server copy." }
            // A crash may leave a partial line or JPEG after the last offered frame.
            // Only the pinned prefix could have reached this session. Legacy receipts
            // have no prefix count and must still verify the entire original walk.
            take.read(saved["offered"]?.jsonPrimitive?.int)
        }
        val owner = account(guard)
        WalkStore.checkDestination(take.directory, origin, owner)
        val record = saved ?: request("/sessions", "{}".toByteArray(), guard = guard).also { checkOwner(it, owner) }
        val id = record.text("sessionId").orEmpty()
        check(Regex("sess-[a-z0-9-]{1,128}").matches(id)) { "Invalid Scan session." }
        return Receipt(take, owner, id).also { if (saved != null) it.verify(saved) else it.pin() }
    }

    /** Explicit withdrawal only. Never request withScans. A concurrent finalize is protected
     * by the server's session lock and its refusal to delete a registered scan source. */
    fun withdraw(directory: File) = synchronized(transferLock) {
        val session = open(Take(directory), forWithdrawal = true)
        check(hasPendingUpload(directory)) { "Already saved. Manage this scan in the editor." }
        try {
            check(!session.state().settled()) { "Already finalized. Manage this scan in the editor." }
            val result = request(session.path, delete = true)
            check(result["pending"]?.jsonPrimitive?.booleanOrNull != true &&
                result["ok"]?.jsonPrimitive?.booleanOrNull == true && result.text("sessionId") == session.id) {
                "Server cleanup is unconfirmed. Keep the local walk."
            }
        } catch (_: SessionGone) {
            // A prior delete can finish after its 202 or lose its response. Only Scan's
            // precise 'gone' response qualifies. A proxy 404 or unreadable store must not.
        }
        check(session.file.delete()) { "Server copy removed. Unable to clear the local receipt." }
    }

    /** Explicit finalization always revalidates the original account, origin and complete local take. */
    fun upload(directory: File, name: String, progress: (Int, Int) -> Unit): String = synchronized(transferLock) {
        val take = Take(directory).apply { read() }
        val frames = take.frames
        require(frames.size in 8..2000) { "Capture at least 8 tracked photos for a reconstruction (maximum 2,000)." }
        val session = open(take)
        val remote = session.state()
        val present = indices(remote).toSet()
        val expected = frames.indices.toList()
        fun saved(record: JsonObject): String {
            check(record.text("finalizedAt") != null && record.getValue("keyframeCount").jsonPrimitive.int == frames.size &&
                indices(record) == expected) { "Could not verify every photo. Retry save." }
            return record.text("registeredScanId")?.takeIf { it.isNotBlank() } ?: error("No saved scan. Retry save.")
        }
        if (remote.settled()) return@synchronized saved(remote).also { session.pin(complete = true) }
        session.pin()
        var done = present.size
        progress(done, frames.size)
        for (index in frames.indices) {
            ensureActive()
            if (index !in present) {
                session.sendFrame(index)
                progress(++done, frames.size)
            }
        }
        check(indices(session.state()) == expected) { "Missing server photos. Retry save." }
        val finalized = post("${session.path}/finalize", buildJsonObject {
            put("source", "session-stream")
            put("registerScan", true)
            put("scanName", name.trim().take(100).ifEmpty { "XREAL Aura" })
            put("poseCount", frames.size)
        })
        saved(session.state()).also {
            check(it == finalized.text("registeredScanId")) { "Scan registration changed." }
            session.pin(complete = true)
        }
    }

    private fun post(path: String, body: JsonObject) = request(path, body.toString().toByteArray())

    private class SessionGone : IOException("Scan session no longer exists.")

    private fun request(
        path: String, body: ByteArray? = null, type: String = "application/json",
        guard: Guard? = null, delete: Boolean = false,
    ): JsonObject {
        ensureActive()
        val conn = connect(URI(origin + path).toURL())
        try {
            guard?.current = conn
            guard?.checkActive()
            conn.instanceFollowRedirects = false
            if (delete) conn.requestMethod = "DELETE"
            conn.useCaches = false
            conn.connectTimeout = 8000
            conn.readTimeout = 30000
            if (token.isNotEmpty() && (path == "/authenticate/whoami" || path == "/capture/ask/models" || path.startsWith("/sessions"))) {
                conn.setRequestProperty("Authorization", "Bearer $token")
            }
            if (body != null) {
                conn.requestMethod = "POST"
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", type)
                conn.setFixedLengthStreamingMode(body.size)
                conn.outputStream.use { out ->
                    for (offset in body.indices step 65536) {
                        ensureActive()
                        guard?.checkActive()
                        out.write(body, offset, minOf(65536, body.size - offset))
                    }
                }
            }
            guard?.checkActive()
            val status = conn.responseCode
            if (status == 204) return buildJsonObject {}
            if (status == 404 && path.startsWith("/sessions/") && body == null) {
                val answer = conn.errorStream?.use { it.readNBytes(257) }
                if (answer != null && answer.size <= 256 && runCatching {
                        Json.parseToJsonElement(answer.decodeToString()).jsonObject.text("error") == "Session not found"
                    }.getOrDefault(false)) throw SessionGone()
            }
            if (status !in 200..299) throw IOException(when (status) {
                401, 403 -> "Sign in to the Scan server again."
                410 -> "This sign-in expired. Get a fresh code."
                426 -> "Choose quick sign-in on the computer."
                429 -> "Too many requests. Try again shortly."
                in 300..399 -> "Use the direct Scan server address. Redirect blocked."
                else -> "Scan request failed ($status)."
            })
            val bytes = conn.inputStream.use { it.readNBytes(4_194_305) }
            require(bytes.size < 4_194_305) { "Scan reply too large." }
            return runCatching { Json.parseToJsonElement(bytes.decodeToString()).jsonObject }
                .getOrNull() ?: error("Invalid Scan reply.")
        } finally {
            guard?.current = null
            conn.disconnect()
        }
    }

    companion object {
        internal fun validModel(value: String) = value.length in 1..200 &&
            Regex("[A-Za-z0-9][A-Za-z0-9_.:@+/-]*").matches(value) &&
            !Regex("(?:^|[.:@+/-])cloud(?:$|[.:@+/-])|^auto(?:$|[:@])|://", RegexOption.IGNORE_CASE).containsMatchIn(value)

        private const val RECEIPT = ".transfer.json"

        /** No credentials or network access. Absence also covers an attempt that never connected. */
        fun hasPendingUpload(directory: File): Boolean {
            val file = File(directory, RECEIPT)
            return file.exists() && runCatching { readReceipt(file)["complete"]?.jsonPrimitive?.boolean != true }.getOrDefault(true)
        }

        private fun readReceipt(file: File): JsonObject {
            require(file.isFile && !Files.isSymbolicLink(file.toPath()) && file.length() in 1..4096L) { "Invalid upload receipt." }
            return Json.parseToJsonElement(file.readText()).jsonObject
        }

        private fun JsonObject.settled() = containsKey("finalizedAt") || containsKey("registeredScanId") || containsKey("glbFilename")
        private fun indices(record: JsonObject) = record.getValue("keyframeIndices").jsonArray.map { it.jsonPrimitive.int }.sorted()
        private fun checkOwner(record: JsonObject, owner: String?) {
            val reported = record["owner"]
            check(if (owner == null) reported == null else (reported as? JsonObject)?.text("sub") == owner) {
                "Server account changed. Reconnect the original account."
            }
        }

        private const val LOOPBACK = "http://127.0.0.1:18719"
        private val transferLock = Any()
        private fun ensureActive() {
            if (Thread.currentThread().isInterrupted) throw InterruptedException("Transfer paused.")
        }
        private val META = setOf("index", "timestamp", "capturedAt", "epoch", "scaleMode", "pose", "intrinsics", "arRunId", "frameTags")
        private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun sha(input: ByteArray) = MessageDigest.getInstance("SHA-256").digest(input)
    }
}

/** A QR fragment is opaque. Uppercasing or removing dashes invalidates its server lookup. */
internal fun quickInvite(code: String): String {
    val raw = code.trim()
    if (Regex("[A-Za-z0-9_-]{43}").matches(raw)) return raw
    require(Regex("[ABCDEFGHJKMNPQRSTVWXYZ]{4}-?[ABCDEFGHJKMNPQRSTVWXYZ]{4}").matches(raw.uppercase())) {
        "Enter the eight letters next to the QR code."
    }
    return raw.uppercase().replace("-", "")
}
