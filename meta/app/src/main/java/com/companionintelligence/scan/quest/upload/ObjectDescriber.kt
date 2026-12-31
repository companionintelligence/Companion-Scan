package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.ScanSignInNotRenewed
import com.companionintelligence.scan.quest.auth.ScanSignInRequired
import com.companionintelligence.scan.quest.auth.SentAs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/** What the walk's server said of one object's picture. The words are the model's: shown, never acted on. */
sealed interface Described {
    data class Named(val name: String, val fact: String?) : Described
    /** [received]: the server answered, so it has the picture. */
    data class Failed(val message: String, val received: Boolean = false) : Described
}

/**
 * One pinched object's picture, named by the walk's own Scan server (POST /infer/describe-local), which gives it to the
 * vision model it is set up to use, which may be on another computer, and refuses an Ollama cloud or remote one, as it
 * does for the walk's saved frames. A server older than that route has none, so the picture reaches no model there.
 */
internal class ObjectDescriber(authenticated: OkHttpClient) {
    private val client = authenticated.newBuilder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        // The server waits up to 75 s for its model (15 s to load, 60 s to answer).
        .readTimeout(90, TimeUnit.SECONDS).callTimeout(100, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // Keep a final guard even if the supplied client lacks SessionBearer.
            val owner = chain.request().tag(SentAs::class.java)
            if (owner?.signedIn() == true && chain.request().header("Authorization").isNullOrBlank()) throw ScanSignInRequired()
            chain.proceed(chain.request())
        }.build()

    fun describe(owner: SentAs, kind: String, jpeg: ByteArray, done: (Described) -> Unit): Call {
        val base = owner.server.toHttpUrl()
        require(base.isHttps)
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("image", "object.jpg", jpeg.toRequestBody("image/jpeg".toMediaType()))
            .addFormDataPart("label", kind)
            .build()
        val request = Request.Builder().url(ServerAddress.route(base, "infer", "describe-local"))
            .tag(SentAs::class.java, owner).post(body).build()
        return client.newCall(request).apply {
            enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = done(when (e) {
                    is ScanSignInRequired -> SIGN_IN_ENDED
                    is ScanSignInNotRenewed -> Described.Failed(SIGN_IN_WAITS, e.received)
                    else -> UNREACHABLE
                })

                override fun onResponse(call: Call, response: Response) {
                    done(runCatching {
                        response.use {
                            val source = it.body?.source()
                            val raw = if (source == null || source.request(MAX_REPLY_BYTES + 1L)) null else source.readUtf8()
                            reply(it.code, raw, kind)
                        }
                    }.getOrDefault(UNREADABLE))
                }
            })
        }
    }

    companion object {
        const val MAX_REPLY_BYTES = 65_536L
        private const val MAX_NAME_CHARS = 48
        private const val MAX_FACT_CHARS = 120

        // Signing in waits for the walk to end: its account controls are off while it runs.
        val SIGN_IN_EXPIRED = answered("Sign-in expired. Finish this scan, then sign in again.")
        val SIGN_IN_ENDED = Described.Failed("Sign-in ended. Finish this scan, then sign in again.")
        val ACCOUNT_REFUSED = answered("Your server refused this account.")
        const val SIGN_IN_WAITS = "Your sign-in could not be renewed yet. Pinch it again shortly."
        val UNREACHABLE = Described.Failed("Could not reach your Scan server.")
        val UNREADABLE = answered("Your server's answer could not be read.")
        val OLD_SERVER = answered("Update your Scan server to identify objects.")

        /** A failure the server answered with, so it has the picture. */
        private fun answered(message: String) = Described.Failed(message, received = true)

        /** The reply to one describe request: status [code] and body [raw] (null when missing or too long). */
        fun reply(code: Int, raw: String?, kind: String): Described {
            val json = raw?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() }
            return when (code) {
                in 200..299 -> named(json as? JsonArray ?: return UNREADABLE, kind)
                401 -> SIGN_IN_EXPIRED
                // The account is known and not allowed: signing in again would not change that (auth/SessionBearer).
                403 -> ACCOUNT_REFUSED
                501 -> if ((json as? JsonObject)?.text("code") == "cloud-model") {
                    answered("Your server's vision model runs in the cloud, so it was not asked.")
                } else answered("Your server cannot describe pictures.")
                // A server from before /infer/describe-local has no such route.
                404, 405 -> OLD_SERVER
                503 -> if ((json as? JsonObject)?.text("code") == "model-failed") {
                    answered("Your server's vision model is not available. Check the server.")
                } else answered("Your server is busy. Pinch it again shortly.")
                504 -> answered("Your server took too long. Pinch it again.")
                400, 413 -> answered("Your server would not take the picture.")
                else -> answered("Your server could not describe it.")
            }
        }

        private fun named(detections: JsonArray, kind: String): Described {
            val found = detections.firstOrNull() as? JsonObject ?: return answered("Your server could not name it.")
            val attributes = found["attributes"] as? JsonObject
            val label = clean(found.text("label"), MAX_NAME_CHARS) ?: kind
            val name = clean(attributes?.text("name"), MAX_NAME_CHARS) ?: label
            return Described.Named(name, fact(found.text("description"), attributes, label, name))
        }

        /** One thing worth knowing: the description's first sentence, else the brand, materials or colours. */
        private fun fact(description: String?, attributes: JsonObject?, label: String, name: String): String? {
            val sentence = clean(description?.substringBefore(". "), MAX_FACT_CHARS)?.removeSuffix(".")
            // The server writes "A <label>" when the model described nothing.
            val stock = setOf("a $label", "an $label", label, name).map { it.lowercase() }
            if (sentence != null && sentence.lowercase() !in stock) return sentence
            val (brand, materials, colors) = listOf("brand", "materials", "colors").map { attributes?.words(it) }
            return clean(
                brand?.let { "Brand: $it" } ?: materials?.let { "Materials: $it" } ?: colors?.let { "Colours: $it" },
                MAX_FACT_CHARS,
            )
        }

        private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

        /** A text, or a list of texts joined. */
        private fun JsonObject.words(key: String): String? = when (val value = get(key)) {
            is JsonArray -> value.mapNotNull { (it as? JsonPrimitive)?.takeIf { word -> word.isString }?.content }
                .take(4).joinToString(", ").ifBlank { null }
            else -> text(key)?.ifBlank { null }
        }

        /** One line of plain text, at most [max] characters; null when nothing is left. */
        private fun clean(value: String?, max: Int): String? {
            val line = value?.replace(Regex("[\\p{Cc}\\p{Cf}\\s]+"), " ")?.trim()
            if (line.isNullOrEmpty()) return null
            if (line.length <= max) return line
            return line.take(max - 1).dropLastWhile { it.isHighSurrogate() }.trimEnd() + "…"
        }
    }
}
