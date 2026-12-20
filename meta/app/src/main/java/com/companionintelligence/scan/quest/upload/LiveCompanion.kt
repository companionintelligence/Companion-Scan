package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.SceneAnchor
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
data class CompanionReply(val text: String, val find: String? = null, val guide: Boolean = false)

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

    fun ask(owner: SentAs, question: String, anchors: List<SceneAnchor>, tracking: Boolean,
            photos: Int, planes: List<RoomPlane>?, done: (CompanionReply) -> Unit): Call {
        val base = owner.server.toHttpUrl()
        require(base.isHttps && owner.signedIn())
        val body = summary(question, anchors, tracking, photos, planes)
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
                                it.code == 401 || it.code == 403 -> CompanionReply("Check your sign-in after saving.")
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
        private val failure = CompanionReply("Companion unavailable. Try again or use the local guide.")

        /** Current anchors only. No images, geometry, stored identifiers, custom names or history. */
        internal fun summary(question: String, anchors: List<SceneAnchor>, tracking: Boolean,
                             photos: Int, planes: List<RoomPlane>?): JsonObject {
            require(question.isNotBlank() && question.length <= 240)
            val buckets = if (tracking) anchors.groupBy { NanoDet.knownKind(it.label) ?: "object" } else emptyMap()
            return buildJsonObject {
                put("question", question)
                put("live", buildJsonObject {
                    put("tracking", tracking)
                    put("photos", photos.coerceIn(0, 100000))
                    put("truncated", buckets.size > 32 || photos > 100000)
                    put("observations", buildJsonArray {
                        for ((kind, items) in buckets.entries.take(32)) add(buildJsonObject {
                            put("kind", kind)
                            put("count", items.size.coerceAtMost(100000))
                            put("uncertain", items.count { !it.estimated || it.confidence < .65f }.coerceAtMost(100000))
                        })
                    })
                    put("planes", if (!tracking || planes == null) JsonNull else buildJsonObject {
                        put("floors", planes.count { it.label == "Floor" }.coerceAtMost(100000))
                        put("walls", planes.count { it.label == "Wall" }.coerceAtMost(100000))
                        put("ceilings", planes.count { it.label == "Ceiling" }.coerceAtMost(100000))
                    })
                })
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
