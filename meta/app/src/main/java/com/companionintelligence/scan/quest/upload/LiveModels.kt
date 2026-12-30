package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Only this presentation state reaches the wrist. No endpoint, user or token. */
data class ModelOptions(
    val revision: Long = 0,
    val signedIn: Boolean = false,
    val accountEpoch: Long = 0,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val ids: List<String> = emptyList(),
    val selected: String? = null,
) {
    val blocked get() = selected != null && selected !in ids
    val current get() = when {
        !signedIn -> "Sign in first"
        loading -> "Loading…"
        blocked -> "Choose again"
        failed -> "List unavailable"
        selected != null -> selected
        ids.isNotEmpty() -> "Default · " + ids.first()
        else -> "Hub default"
    }
}

/** Main thread only. A choice lasts for this account and Scan server in this activity.
 * If a model disappears, keep its name and require another explicit choice. */
internal class LiveModels {
    private var owner: SentAs? = null
    var view = ModelOptions()
        private set

    fun bind(user: SentAs?) {
        if (owner == user) return
        val next = user?.takeIf { it.signedIn() && it.server.toHttpUrlOrNull()?.isHttps == true }
        if (owner == next) return
        owner = next
        view = ModelOptions(revision = view.revision + 1, signedIn = next != null,
            accountEpoch = view.accountEpoch + 1)
    }

    fun begin(): Long {
        check(view.signedIn)
        view = view.copy(revision = view.revision + 1, loading = true, failed = false, ids = emptyList())
        return view.revision
    }

    fun receive(ticket: Long, result: List<String>?) {
        if (ticket != view.revision || !view.loading) return
        view = view.copy(loading = false, failed = result.isNullOrEmpty(), ids = result.orEmpty())
    }

    fun select(ticket: Long, id: String): Boolean {
        if (!view.signedIn || ticket != view.revision || id !in view.ids) return false
        // Choosing Default follows the server, even when its default changes next time.
        view = view.copy(selected = id.takeUnless { it == view.ids.first() })
        return true
    }

    fun reject() {
        if (view.selected != null) view = view.copy(ids = emptyList(), failed = true)
    }

    companion object {
        // Keep in step with server/scene_agent/hub.ts. Model IDs are opaque values, never routes.
        private val allowed = Regex("[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,199}")
        private val remote = Regex("(?:^|[.:@+/-])cloud(?:$|[.:@+/-])|^auto(?:$|[:@])|://", RegexOption.IGNORE_CASE)
        fun valid(id: String) = allowed.matches(id) && !remote.containsMatchIn(id)

        fun parse(body: String): List<String>? {
            if (body.length > 32768) return null
            val data = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject ?: return null
            fun id(value: Any?) = (value as? JsonPrimitive)?.takeIf { it.isString && valid(it.content) }?.content
            val first = id(data["defaultModel"]) ?: return null
            val rows = data["models"] as? JsonArray ?: return null
            if (rows.size !in 1..64) return null
            val ids = rows.map { id(it) ?: return null }
            if (first !in ids || ids.distinct().size != ids.size) return null
            return listOf(first) + (ids - first)
        }
    }
}
