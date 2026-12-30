package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.SceneAnchor
import com.companionintelligence.scan.quest.scene.rescanCommand
import com.companionintelligence.scan.quest.vision.NanoDet
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Suggestions only. Never interpret model prose, URLs, ids or labels as instructions. */
data class CompanionReply(val text: String, val find: String? = null, val guide: Boolean = false, val answered: Boolean = true, val modelRejected: Boolean = false)

internal data class CompanionTurn(val question: String, val answer: String)

/** Main thread only. Keep completed pairs while Ask is open. A new owner,
 * capture, or tracking origin retires even a reply arriving from the old one. */
internal class CompanionHistory {
    data class Scope(val owner: SentAs, val capture: Long, val epoch: Int)
    private var scope: Scope? = null
    private var turns = emptyList<CompanionTurn>()

    fun previous(current: Scope): List<CompanionTurn> {
        if (current != scope) {
            clear()
            scope = current
        }
        return turns
    }

    fun remember(current: Scope, question: String, reply: CompanionReply) {
        if (scope != current || !reply.answered) return
        val answer = reply.text.substringAfter("  ·  ").take(1000).dropLastWhile { it.isHighSurrogate() }
        if (answer.isNotBlank()) turns = turns.takeLast(1) + CompanionTurn(question, answer)
    }

    fun clear() {
        scope = null
        turns = emptyList()
    }
}

/** Freeze only the bounded payload. No references to the underlying anchors or planes. */
internal class WalkCounts(anchors: List<SceneAnchor>, private val tracking: Boolean, planes: List<String>?) {
    private val truncated: Boolean
    private val observations: JsonArray
    private val structure = if (!tracking || planes == null) JsonNull else buildJsonObject {
        put("floors", planes.count { it == "Floor" }.coerceAtMost(100000))
        put("walls", planes.count { it == "Wall" }.coerceAtMost(100000))
        put("ceilings", planes.count { it == "Ceiling" }.coerceAtMost(100000))
    }

    init {
        val buckets = if (tracking) anchors.groupBy { NanoDet.knownKind(it.label) ?: "object" } else emptyMap()
        truncated = buckets.size > 32
        observations = buildJsonArray {
            for ((kind, items) in buckets.entries.take(32)) add(buildJsonObject {
                put("kind", kind)
                put("count", items.size.coerceAtMost(100000))
                put("uncertain", items.count { it.uncertain }.coerceAtMost(100000))
            })
        }
    }

    fun live(photos: Int) = buildJsonObject {
        put("tracking", tracking)
        put("photos", photos.coerceIn(0, 100000))
        put("truncated", truncated || photos > 100000)
        put("observations", observations)
        put("planes", structure)
    }
}

/** One explicit question about this live view, independent of the frame upload queue. */
internal class LiveCompanion(authenticated: OkHttpClient) {
    private val client = authenticated.newBuilder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .readTimeout(45, TimeUnit.SECONDS).callTimeout(50, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // SessionBearer omits the header if the original sign-in no longer matches.
            if (chain.request().header("Authorization").isNullOrBlank()) throw IOException("Sign in again")
            chain.proceed(chain.request())
        }.build()

    fun models(owner: SentAs, done: (List<String>?) -> Unit): Call {
        val base = owner.server.toHttpUrl()
        require(base.isHttps && owner.signedIn())
        val request = Request.Builder().url(ServerAddress.route(base, "capture", "ask", "models"))
            .tag(SentAs::class.java, owner).get().build()
        return client.newCall(request).apply {
            timeout().timeout(12, TimeUnit.SECONDS)
            enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = done(null)
                override fun onResponse(call: Call, response: Response) {
                    done(runCatching {
                        response.use {
                            val source = it.body?.source()
                            if (!it.isSuccessful || source == null || source.request(32769L)) null
                            else LiveModels.parse(source.readUtf8())
                        }
                    }.getOrNull())
                }
            })
        }
    }

    fun ask(owner: SentAs, question: String, anchors: List<SceneAnchor>, tracking: Boolean,
            photos: Int, planes: List<RoomPlane>?, history: List<CompanionTurn> = emptyList(),
            modelId: String? = null, done: (CompanionReply) -> Unit): Call {
        return ask(owner, question, WalkCounts(anchors, tracking, planes?.map { it.label }), photos, history, modelId, done)
    }

    fun ask(owner: SentAs, question: String, counts: WalkCounts, photos: Int,
            history: List<CompanionTurn>, modelId: String?, done: (CompanionReply) -> Unit): Call {
        val base = owner.server.toHttpUrl()
        require(base.isHttps && owner.signedIn())
        val body = summary(question, counts, photos, history, modelId)
        val request = Request.Builder().url(ServerAddress.route(base, "capture", "ask"))
            .tag(SentAs::class.java, owner)
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        return client.newCall(request).apply {
            enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = done(failure)
                override fun onResponse(call: Call, response: Response) {
                    done(runCatching {
                        response.use {
                            val source = it.body?.source()
                            when {
                                it.code == 400 && modelId != null && source != null && !source.request(2049L) &&
                                    (Json.parseToJsonElement(source.readUtf8()) as? JsonObject)?.get("code") == JsonPrimitive("invalid-model") ->
                                    CompanionReply("Model unavailable. Choose another AI model.", answered = false, modelRejected = true)
                                it.code == 401 -> CompanionReply("Check your sign-in after saving.", answered = false)
                                // The walk is being saved as this account, so it is not the account the server refuses. It
                                // answers signed-in people only, and with its sign-in off it knows none (scene_agent/routes.ts).
                                it.code == 403 -> CompanionReply("Hub answers need a server with sign-in on. The local guide still works.", answered = false)
                                !it.isSuccessful || source == null || source.request(65537L) -> failure
                                else -> reply(source.readUtf8())
                            }
                        }
                    }.getOrDefault(failure))
                }
            })
        }
    }

    companion object {
        private val failure = CompanionReply("Companion unavailable. Try again or use the local guide.", answered = false)

        /** Counts plus at most two previous completed exchanges. No image bytes, poses or anchor IDs. */
        internal fun summary(question: String, anchors: List<SceneAnchor>, tracking: Boolean,
                             photos: Int, planes: List<RoomPlane>?, history: List<CompanionTurn> = emptyList(),
                             modelId: String? = null) =
            summary(question, WalkCounts(anchors, tracking, planes?.map { it.label }), photos, history, modelId)

        internal fun summary(question: String, counts: WalkCounts, photos: Int,
                             history: List<CompanionTurn>, modelId: String?): JsonObject {
            require(question.isNotBlank() && question.length <= 240)
            require(rescanCommand(question) == null) { "Rescan commands stay on the headset" }
            return buildJsonObject {
                put("question", question)
                if (modelId != null) {
                    require(LiveModels.valid(modelId))
                    put("modelId", modelId)
                }
                if (history.isNotEmpty()) put("history", buildJsonArray {
                    for (turn in history.takeLast(2)) {
                        require(turn.question.isNotBlank() && turn.question.length <= 240)
                        require(rescanCommand(turn.question) == null)
                        require(turn.answer.isNotBlank() && turn.answer.length <= 1000)
                        add(buildJsonObject { put("role", "user"); put("content", turn.question) })
                        add(buildJsonObject { put("role", "assistant"); put("content", turn.answer) })
                    }
                })
                put("live", counts.live(photos))
            }
        }

        internal fun reply(raw: String): CompanionReply {
            val data = Json.parseToJsonElement(raw) as? JsonObject ?: return failure
            fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
            val answer = data.text("answer")?.trim()?.takeIf { it.isNotEmpty() } ?: return failure
            val ids = (data["actions"] as? JsonArray).orEmpty().take(3).mapNotNull { (it as? JsonObject)?.text("id") }
            val kind = ids.firstNotNullOfOrNull { if (it.startsWith("find:")) NanoDet.knownKind(it.drop(5)) else null }
            val source = if (data.text("mode") == "evidence") "Scan evidence" else "Companion Hub"
            return CompanionReply("$source  ·  " + answer.take(2000), kind, "guide" in ids)
        }
    }
}
