package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call

/** Filing the next walk in a shared Place is independent of permission to upload room geometry.
 * Keep the principal for this HTTPS base path, never a code, token or room in preferences. */
internal class JoinedRoom private constructor(
    private val owner: SentAs,
    val projectId: String,
    val areaId: String?,
    val place: String,
    val sessionLabel: String,
) {
    fun matches(user: SentAs?) = owner == user

    /** A missing echo is not evidence of filing. The photos may still be saved. */
    fun confirmed(record: JsonObject) = record["projectId"] == JsonPrimitive(projectId) &&
        (if (areaId == null) record["areaId"] == null || record["areaId"] == JsonNull
        else record["areaId"] == JsonPrimitive(areaId))

    companion object {
        private val id = Regex("[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}")
        private val invisible = Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]")

        fun parse(body: String, owner: SentAs): JoinedRoom? {
            if (!owner.signedIn()) return null
            val obj = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject ?: return null
            fun text(key: String) = (obj[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            fun label(key: String) = text(key)?.trim()?.takeIf {
                it.isNotBlank() && it.length <= 256 && !invisible.containsMatchIn(it)
            }
            val project = text("projectId")?.takeIf(id::matches) ?: return null
            val name = label("projectName") ?: return null
            val session = label("sessionLabel") ?: return null
            val area = if (obj["areaId"] == JsonNull) null else text("areaId")?.takeIf(id::matches) ?: return null
            val areaName = if (obj["areaName"] == JsonNull) null else label("areaName") ?: return null
            if ((area == null) != (areaName == null)) return null
            return JoinedRoom(owner, project, area, listOfNotNull(name, areaName).joinToString(" / "), session)
        }
    }
}

internal fun SentAs.signedIn() = !account.isNullOrBlank() || !unnamed.isNullOrBlank()

internal sealed interface JoinResult {
    class Joined(val room: JoinedRoom) : JoinResult
    class Error(val message: String) : JoinResult
}

/** Main-thread state. An expired or cancelled response cannot attach itself to a later walk.
 * Backing out of a preflight keeps an accepted destination until a walk actually starts. */
internal class RoomJoin {
    /** A permission prompt, Back or a sign-out may win the race with the worker. */
    class Attempt(val owner: SentAs) {
        private var pending: Call? = null
        private var cancelled = false

        @Synchronized fun bind(call: Call): Boolean {
            if (cancelled || pending != null) return false
            pending = call
            return true
        }

        @Synchronized fun cancel() {
            cancelled = true
            pending?.cancel()
            pending = null
        }
    }
    private var pending: Attempt? = null
    var destination: JoinedRoom? = null
        private set
    var error: String? = null
        private set
    val busy get() = pending != null

    fun begin(owner: SentAs?, code: String): Attempt? {
        if (busy || destination != null) return null
        if (owner == null || !owner.signedIn()) {
            error = SIGN_IN
            return null
        }
        if (!validCode(code)) {
            error = CHECK_DIGITS
            return null
        }
        error = null
        return Attempt(owner).also { pending = it }
    }

    fun answer(attempt: Attempt, current: SentAs?, reply: JoinResult) {
        if (attempt !== pending) return
        pending = null
        if (current != attempt.owner || (reply is JoinResult.Joined && !reply.room.matches(current))) {
            error = CHANGED
            return
        }
        when (reply) {
            is JoinResult.Joined -> destination = reply.room
            is JoinResult.Error -> error = reply.message
        }
    }

    /** The owner includes the normalized full server path and the named or unnamed sign-in. */
    fun invalidateIfChanged(current: SentAs?): Boolean {
        if ((pending == null || pending?.owner == current) && destination?.matches(current) != false) return false
        clear()
        error = CHANGED
        return true
    }

    fun cancelRequest() {
        pending?.cancel()
        pending = null
        error = null
    }

    fun clear() {
        cancelRequest()
        destination = null
    }

    fun consume(): JoinedRoom? = destination.also { clear() }

    companion object {
        const val SIGN_IN = "Sign in to the same Scan server as your phone."
        /** The server's own sign-in is off, so it knows nobody to share a room with. In the web app's words (fp/shared-room.ts). */
        const val SIGN_IN_OFF = "Shared rooms need a server with sign-in enabled."
        const val CHECK_DIGITS = "Enter all 8 digits from your phone."
        const val CHANGED = "Server or account changed. Join the room again."
        const val UNAVAILABLE = "Could not join. Check the server and try again."
        fun validCode(value: String) = value.length == 8 && value.all { it in '0'..'9' }
        fun body(code: String): String {
            require(validCode(code))
            return buildJsonObject { put("code", code) }.toString()
        }
    }
}
