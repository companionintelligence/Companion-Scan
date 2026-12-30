package com.companionintelligence.scan.aura

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlinx.serialization.json.*

/** Only a verified session can select a connected library. Never infer an owner from
 * the last server preference, a token, or the first user to open the app after upgrade. */
class WalkStore private constructor(private val base: File, private val root: File) {
    constructor(base: File) : this(base, File(base, "offline-v1"))

    companion object {
        private fun folder(origin: String, subject: String?): String {
            require(origin.isNotBlank() && (subject == null || subject.isNotBlank()))
            val account = buildJsonArray { add(origin); add(subject) }.toString()
            return "library-v1-" + MessageDigest.getInstance("SHA-256").digest(account.toByteArray())
                .joinToString("") { "%02x".format(it) }
        }

        internal fun connected(base: File, origin: String, subject: String?) =
            WalkStore(base, File(base, folder(origin, subject)))

        /** Applies before session creation and photo analysis, even without a transfer receipt. */
        internal fun checkDestination(dir: File, origin: String, subject: String?) {
            val parent = dir.parentFile
            check(parent != null && parent.name == folder(origin, subject) &&
                !Files.isSymbolicLink(parent.toPath()) && !Files.isSymbolicLink(dir.toPath())) {
                "Reconnect the original server and account."
            }
        }
    }

    fun owns(dir: File): Boolean = runCatching { checkDir(dir) }.isSuccess

    /** Old unscoped walks remain untouched unless the entire local receipt verifies. */
    internal fun recoverLegacy(matches: (File) -> Boolean) {
        for (dir in base.listFiles().orEmpty()) {
            if (!validId.matches(dir.name) || !dir.isDirectory || Files.isSymbolicLink(dir.toPath())) continue
            if (matches(dir)) runCatching { moveHere(dir) }
        }
    }

    /** Explicit handoff of one offline walk after the user requests a connection from its review. */
    fun importOffline(dir: File): Entry {
        WalkStore(base).checkDir(dir)
        check(!File(dir, ".transfer.json").exists())
        return read(moveHere(dir))
    }

    private fun moveHere(dir: File): File {
        prepare()
        val dest = File(root, dir.name)
        check(!dest.exists())
        Files.move(dir.toPath(), dest.toPath(), StandardCopyOption.ATOMIC_MOVE)
        return dest
    }

    private fun prepare() {
        check(!Files.isSymbolicLink(root.toPath()) && (root.isDirectory || root.mkdirs()))
    }

    data class Entry(val dir: File, val title: String, val date: String, val photos: List<File>, val recovered: Boolean)
    private val validId = Regex("[0-9]{13}-[a-f0-9-]{36}")
    private val jpeg = Regex("kf-[0-9]{5}\\.jpg")
    private val clock = DateTimeFormatter.ofPattern("MMM d · h:mm a").withZone(ZoneId.systemDefault())

    fun allocate(): File {
        prepare()
        check(root.usableSpace >= 100_000_000) { "Free up at least 100 MB before scanning." }
        return File(root, System.currentTimeMillis().toString() + "-" + UUID.randomUUID())
    }

    private fun checkDir(dir: File) {
        require(!Files.isSymbolicLink(root.toPath()) && dir.parentFile == root && validId.matches(dir.name) && dir.canonicalFile == File(root.canonicalFile, dir.name))
    }

    fun read(dir: File): Entry {
        checkDir(dir)
        val day = clock.format(Instant.ofEpochMilli(dir.name.take(13).toLong()))
        val title = File(dir, "name.txt").takeIf { it.isFile }?.readText()?.take(60)?.ifBlank { null }
        val frames = File(dir, "keyframes.jsonl")
        var interrupted = !File(dir, "finished").isFile
        val photos = mutableListOf<File>()
        if (frames.isFile && !Files.isSymbolicLink(frames.toPath())) frames.useLines { lines ->
            for (line in lines.take(2000)) {
                val name = runCatching { Json.parseToJsonElement(line).jsonObject["file"]?.jsonPrimitive?.content }.getOrNull()
                if (name == null || !jpeg.matches(name) || Files.isSymbolicLink(File(dir, name).toPath()) || File(dir, name).length() == 0L) {
                    interrupted = true
                    break
                }
                photos.add(File(dir, name))
            }
        }
        return Entry(dir, title ?: "Room · $day", day, photos, interrupted)
    }

    fun entries() = root.listFiles().orEmpty().filter { it.isDirectory && validId.matches(it.name) }
        .sortedByDescending { it.name }.mapNotNull { runCatching { read(it) }.getOrNull() }
        .filter { it.photos.isNotEmpty() }
    fun rename(dir: File, name: String) {
        checkDir(dir)
        val temp = File(dir, "name.new")
        temp.writeText(name.trim().take(60))
        check(temp.renameTo(File(dir, "name.txt")))
    }
    fun complete(dir: File) {
        checkDir(dir)
        File(dir, "finished").writeText("1")
    }
    fun delete(dir: File) {
        checkDir(dir)
        check(dir.deleteRecursively())
    }
}
