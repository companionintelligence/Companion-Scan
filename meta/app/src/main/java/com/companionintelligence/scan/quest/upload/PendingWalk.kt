package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.GuestKey
import java.io.ByteArrayOutputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.CRC32

/** A walk belongs to the exact server base path, principal and consent event.
 * The directory name never contains a URL, name or token. Guests need an explicit per-walk key. */
internal fun SentAs.localKey(): String {
    guest?.let { return it.id }
    val parts = listOf(server, account, unnamed).joinToString("") { if (it == null) "-" else "${it.length}:$it" }
    return MessageDigest.getInstance("SHA-256").digest(parts.toByteArray()).joinToString("") { "%02x".format(it) }
}

/**
 * One small, private write-ahead queue per owner, under Android's noBackupFilesDir.
 * Sync each JPEG + metadata as one record before accepting it. A confirmed index and count
 * move together before removing the JPEG. An interrupted acknowledgement therefore replays
 * the same (session, index) or skips an already confirmed file. Never keep an HTTP request.
 * A photo the server refuses for good stays until a later one is confirmed. Only its count is kept then.
 *
 * The camera processing thread writes frames. Only the upload worker advances the checkpoint.
 * No later index may be acknowledged past a held one. The camera can keep working offline up to
 * the server frame limit and a separate disk budget without keeping a room of JPEGs in memory.
 */
internal class PendingWalk private constructor(private val dir: File, private val guest: GuestKey?) {
    data class Frame(val index: Int, val jpeg: ByteArray, val meta: String)
    private val header = File(dir, "checkpoint")
    private val end = File(dir, "finish")
    private var closed = false
    private var data = JsonObject(emptyMap())
    private var pendingBytes = 0L
    @Volatile var pending = 0
        private set
    val session get() = data["session"]?.jsonPrimitive?.content
    val sent get() = data["sent"]?.jsonPrimitive?.int ?: 0
    val epoch get() = data["epoch"]?.jsonPrimitive?.int
    val refused get() = data["refused"]?.jsonPrimitive?.int ?: 0
    private val through get() = data["through"]?.jsonPrimitive?.int ?: -1
    val initialPlan get() = data.getValue("plan") as JsonObject

    private val overhead = if (guest != null) GuestKey.OVERHEAD else 0
    private fun recordName(file: File) = dir.name + "/" + file.name

    private fun read(file: File, limit: Int): ByteArray {
        require(file.length() in (1 + overhead)..(limit + overhead))
        val bytes = file.readBytes()
        return guest?.open(recordName(file), bytes) ?: bytes
    }

    private fun replace(file: File, write: (DataOutputStream) -> Unit) {
        check(!closed)
        val temp = File(dir, file.name + ".new")
        try {
            temp.outputStream().use { stream ->
                val buffer = if (guest == null) null else ByteArrayOutputStream()
                val out = DataOutputStream(buffer ?: stream)
                write(out)
                out.flush()
                if (guest != null) stream.write(guest.seal(recordName(file), buffer!!.toByteArray()))
                stream.fd.sync()
            }
            Files.move(temp.toPath(), file.toPath(), ATOMIC_MOVE)
        } finally {
            temp.delete()
        }
    }

    private fun checkpoint(next: JsonObject) {
        replace(header) { it.write(next.toString().toByteArray()) }
        data = next
    }

    @Synchronized fun opened(id: String) {
        require(id.isNotBlank() && id.length <= 256 && session == null)
        checkpoint(buildJsonObject { data.forEach { (k, v) -> put(k, v) }; put("session", id) })
    }

    /** The server no longer has this walk's session, nor the photos it confirmed. Those still here can go in a new one. */
    @Synchronized fun startOver() {
        checkpoint(JsonObject(data - listOf("session", "sent", "epoch", "refused")))
    }

    @Synchronized fun put(index: Int, jpeg: ByteArray, meta: String) {
        val bytes = meta.toByteArray()
        require(bytes.size in 1..MAX_META && jpeg.size in 1..MAX_IMAGE && index in 0..KeyframeMeta.MAX_INDEX)
        val file = File(dir, "$index.frame")
        check(index > through && !file.exists())
        check(pendingBytes + jpeg.size + bytes.size + 20 + overhead <= MAX_PENDING)
        replace(file) {
            it.writeInt(index)
            it.writeInt(bytes.size)
            it.writeInt(jpeg.size)
            it.write(bytes)
            it.write(jpeg)
            it.writeLong(checksum(bytes, jpeg))
        }
        pendingBytes += file.length()
        pending++
    }

    /** [passed] are the photos before [index], still here, that the server refused for good. */
    @Synchronized fun confirm(index: Int, frameEpoch: Int, passed: List<Int> = emptyList()) {
        require(index > through)
        checkpoint(buildJsonObject {
            data.forEach { (k, v) -> put(k, v) }
            put("sent", sent + 1)
            put("through", index)
            put("epoch", frameEpoch)
            put("refused", refused + passed.size)
        })
        for (done in passed + index) {
            val file = File(dir, "$done.frame")
            val bytes = file.length()
            if (file.delete()) pendingBytes -= bytes
            pending--
        }
    }

    @Synchronized fun indices(): List<Int> {
        check(!closed)
        return (dir.listFiles() ?: throw IOException()).filter { it.extension == "frame" }
            .map { it.nameWithoutExtension.toInt().also { n -> require(n in 0..KeyframeMeta.MAX_INDEX) } }
            .filter { it > through }.sorted()
    }

    @Synchronized fun frame(index: Int): Frame {
        check(!closed)
        val file = File(dir, "$index.frame")
        val stream = if (guest == null) file.inputStream() else read(file, MAX_IMAGE + MAX_META + 20).inputStream()
        return DataInputStream(stream).use { input ->
            require(input.readInt() == index)
            val m = input.readInt()
            val n = input.readInt()
            require(m in 1..MAX_META && n in 1..MAX_IMAGE)
            val bytes = ByteArray(m).also(input::readFully)
            val jpeg = ByteArray(n).also(input::readFully)
            require(input.readLong() == checksum(bytes, jpeg) && input.read() == -1)
            Frame(index, jpeg, bytes.decodeToString(throwOnInvalidSequence = true))
        }
    }

    @Synchronized fun seal(plan: JsonObject) {
        replace(end) { it.write(plan.toString().toByteArray()) }
    }

    @Synchronized fun plan(): JsonObject {
        check(!closed)
        if (!end.exists()) return initialPlan
        return Json.parseToJsonElement(read(end, 1_100_000).decodeToString()) as JsonObject
    }

    /** Retire atomically before cleanup. An obsolete writer cannot recreate a withdrawn directory. */
    @Synchronized fun retire() {
        if (closed) return
        val gone = File(dir.parentFile, "retired-" + UUID.randomUUID())
        try {
            Files.move(dir.toPath(), gone.toPath(), ATOMIC_MOVE)
        } catch (e: IOException) {
            // If the parent cannot be renamed, invalidate the checkpoint before any cleanup.
            // A missing volume is not a confirmed deletion. Report the failure to the person.
            if (!header.delete()) throw e
            release()
            if (!dir.deleteRecursively()) throw e
            return
        }
        release()
        if (!gone.deleteRecursively()) throw IOException()
    }

    @Synchronized fun release() {
        if (!closed) {
            closed = true
            active.remove(dir.absolutePath)
        }
    }

    companion object {
        private const val MAX_META = 256 * 1024
        // Expired grants and unidentifiable logins cannot cause unlimited abandoned archives.
        // Do not evict an existing owner's files just because a different user signs in.
        private const val MAX_WALKS = 16
        private val retired = Regex("retired-[a-f0-9-]{36}")
        private val directory = Regex("[a-f0-9]{64}-[a-f0-9-]{36}")
        private const val MAX_PENDING = 256L * 1024 * 1024
        private const val MAX_IMAGE = 12 * 1024 * 1024
        // Activities can overlap while an old uploader drains. There is one Android app process.
        private val active = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        private fun checksum(meta: ByteArray, jpeg: ByteArray) = CRC32().apply { update(meta); update(jpeg) }.value

        /** Pin the approvals for unfinished walks even when the recent-account list rolls over. */
        @Synchronized fun grants(root: File): Set<String>? {
            if (!root.exists()) return emptySet()
            return root.list()?.filter(directory::matches)?.mapTo(mutableSetOf()) { it.takeLast(36) }
        }

        /** Only remove completed retirements or interrupted setup. Nobody loses an approved pending walk. */
        @Synchronized fun reap(root: File) {
            root.listFiles()?.forEach { dir ->
                if (dir.absolutePath in active || !dir.isDirectory || Files.isSymbolicLink(dir.toPath())) return@forEach
                if (retired.matches(dir.name) ||
                    (directory.matches(dir.name) && !File(dir, "checkpoint").exists())
                ) dir.deleteRecursively()
            }
        }

        /** With no plan this only looks for an interrupted walk. Never overwrite a pending capture. */
        @Synchronized fun acquire(root: File, owner: SentAs, grantId: String, plan: JsonObject? = null): PendingWalk? {
            require(owner.recoverable && grantId.isNotBlank())
            val key = owner.localKey() + "-" + UUID.fromString(grantId)
            val dir = File(root, key)
            if (!active.add(dir.absolutePath)) throw IOException()
            val walk = PendingWalk(dir, owner.guest)
            try {
                if (plan != null) {
                    check(!dir.exists())
                    check(!root.exists() || (root.list()?.size ?: throw IOException()) < MAX_WALKS)
                    check(dir.isDirectory || dir.mkdirs())
                    walk.checkpoint(buildJsonObject { put("key", key); put("plan", plan) })
                } else {
                    if (!walk.header.exists()) {
                        walk.release()
                        return null
                    }
                    walk.data = Json.parseToJsonElement(walk.read(walk.header, 8192).decodeToString()) as JsonObject
                    require(walk.data["key"]?.jsonPrimitive?.content == key)
                    require(walk.sent in 0..KeyframeMeta.MAX_INDEX + 1)
                    require(walk.sent == 0 || !walk.session.isNullOrBlank())
                    walk.pending = walk.indices().size
                    if (walk.sent == 0 && walk.pending == 0) {
                        walk.retire()
                        return null
                    }
                }
                return walk
            } catch (e: Exception) {
                walk.release()
                throw e
            }
        }
    }
}
