package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.ScanSignInRequired
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.scene.ApprovedRoom
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.ConnectionSpec
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/** The result of one call to the server. */
sealed interface CallResult<out T> {
    data class Ok<T>(val value: T) : CallResult<T>

    /** Worth another try: no response, a timeout, 408, 429 or a 5xx. */
    data class Retry(val reason: String) : CallResult<Nothing>

    /**
     * Not worth another try. [maxBytes] is the limit a 413 names (server/main.ts sends `maxBytes` with each one), or null:
     * the uploader reads it to tell a frame over the per-frame cap from a session over its byte budget.
     */
    data class Fail(val reason: String, val httpCode: Int?, val kind: FailKind, val maxBytes: Long? = null) : CallResult<Nothing>
}

enum class FailKind {
    /**
     * 401 or 403: the server has sign-in on and wants a Companion Account session (auth/QuestSignIn), or refused this one.
     * Or the signed-in owner disappeared locally before sending. A redirect also counts: a login in front of the server, such as a Companion Hub's, sends a request without a token elsewhere.
     */
    SIGN_IN_REQUIRED,

    /**
     * 413: the frame is over UPLOAD_MAX_FRAME_BYTES, its meta over KEYFRAME_META_MAX_BYTES (server/wp-a-keyframes.ts), the
     * session over KEYFRAME_SESSION_MAX_BYTES or its keyframes.jsonl full (KEYFRAME_LOG_MAX_BYTES); `maxBytes` says which limit.
     */
    TOO_LARGE,

    /** 404 in the server's own words ([ScanServerClient.SESSION_NOT_FOUND]): it no longer has the session, and is sure of it. */
    SESSION_GONE,

    /** Any other 404: a server from before the route, or something in front of it. It says nothing about the session. */
    NOT_FOUND,

    /** Any other 4xx. */
    REJECTED,

    /** A 2xx whose body is not what the route promises. */
    BAD_RESPONSE,
}

/** Independent confirmation of the optional room attachment. A saved session alone cannot prove that it was accepted. */
data class RoomResult(val count: Int, val message: String, val complete: Boolean = count > 0)

/**
 * The existing routes the capture uses, and nothing else (server/main.ts, server/portal_auth.ts):
 *
 *     POST   /capture/rooms/join        {code}                  → the next walk’s Place and Area
 *     POST   /sessions                  {}                      → 201 { sessionId, … }
 *     POST   /sessions/:id/keyframes    multipart image + meta  → { ok, index }
 *     POST   /sessions/:id/finalize     {registerScan, source, room?, projectId?, areaId?} → the session record
 *     DELETE /sessions/:id?withScans=1                          → 200 {ok, sessionId, scans}, 202 while a job using the
 *                                                                  frames stops, 404 {error: "Session not found"} once
 *                                                                  gone, 409 for a session an upload is made from: a
 *                                                                  withdrawal (Withdrawals) deletes the session's frames
 *                                                                  and every scan made from them
 *     POST   /authenticate/logout                               → { ok }: sign-out, for a browser sign-in's session
 *
 * Finalizing registers the walk as a scan and queues the server's camera solve (the `colmap-poses` WorldJob), which builds
 * its first model, when it has at least eight keyframes; a splat is trained only when someone asks. All calls block, so
 * they run on the uploader's own thread, never the render thread.
 *
 * A server with sign-in on needs a Companion Account session on these routes. The [http] client the app builds carries
 * auth/SessionBearer, which adds the session's Bearer token to every request to the server it was issued by. A scan's
 * client ([scanAs]) tags its open, frames and finalize with the server and the account its consent was given for
 * ([sentAs]), so SessionBearer stops them if that sign-in disappears.
 *
 * The upload's calls take a [CallWatcher], which hears each call as it goes out and when it has ended, so the uploader can
 * cancel one in flight when the person withdraws (KeyframeUploader.withdraw).
 */
class ScanServerClient(
    val baseUrl: HttpUrl,
    private val http: OkHttpClient,
    /** The server and the account a scan's consent was given for, on its open, frames and finalize; null on another client. */
    val sentAs: SentAs? = null,
) {
    init {
        require(baseUrl.isHttps) { "the server address must be https" }
    }

    /**
     * This server's client for a scan sent as [account], with consent given for both (ScanStarts); or, when the sign-in
     * the scan begins with names no one, as that sign-in ([unnamed], SentAs). Neither: a scan begun with no sign-in.
     */
    fun scanAs(account: String?, unnamed: String? = null): ScanServerClient =
        ScanServerClient(baseUrl, http, SentAs(baseUrl.toString(), account, unnamed))

    /** Hears each call just before it is sent and once it has ended, so the one who sent it can cancel it in between. */
    interface CallWatcher {
        fun sending(call: Call)

        fun ended(call: Call)
    }

    /**
     * What a scan sends, its deletes and a room code follow no redirect. Consent names one server, and none of these routes
     * redirects, so a redirect comes from something in front of it. Followed, OkHttp makes a POST or a DELETE a GET (301 to
     * 303): a scan would go on while the login page it ends on keeps none of its frames, and a delete would delete nothing.
     */
    private val noRedirects: OkHttpClient by lazy { http.newBuilder().followRedirects(false).followSslRedirects(false).build() }

    /** An authenticated, interactive request only. Never follow redirects, queue a code or
     * display the body of a failed response. SessionBearer must have attached this account. */
    internal fun joinRoom(code: String, attempt: RoomJoin.Attempt? = null): JoinResult {
        val owner = sentAs?.takeIf { it.signedIn() && it.server == baseUrl.toString() }
            ?: return JoinResult.Error(RoomJoin.SIGN_IN)
        if (attempt != null && owner != attempt.owner) return JoinResult.Error(RoomJoin.CHANGED)
        if (!RoomJoin.validCode(code)) return JoinResult.Error(RoomJoin.CHECK_DIGITS)
        val request = Request.Builder()
            .url(ServerAddress.route(baseUrl, "capture", "rooms", "join"))
            .post(RoomJoin.body(code).toRequestBody(JSON))
            .tag(SentAs::class.java, owner)
            .build()
        val client = noRedirects.newBuilder()
            .retryOnConnectionFailure(false)
            .callTimeout(15, TimeUnit.SECONDS)
            .addInterceptor { chain ->
                if (chain.request().header("Authorization").isNullOrBlank()) throw ScanSignInRequired()
                chain.proceed(chain.request())
            }.build()
        val call = client.newCall(request)
        if (attempt != null && !attempt.bind(call)) return JoinResult.Error(RoomJoin.CHANGED)
        return try {
            call.execute().use { response ->
                when (response.code) {
                    200 -> {
                        val source = response.body?.source()
                        val room = if (source != null && !source.request(16_385)) JoinedRoom.parse(source.readUtf8(), owner) else null
                        if (room != null) JoinResult.Joined(room)
                        else JoinResult.Error("Could not verify the room. Check the server on both devices.")
                    }
                    400 -> JoinResult.Error(RoomJoin.CHECK_DIGITS)
                    401 -> JoinResult.Error(if (SessionBearer.signInOff(response)) RoomJoin.SIGN_IN_OFF else RoomJoin.SIGN_IN)
                    403 -> JoinResult.Error("This account cannot join that room. Check your sign-in.")
                    404 -> JoinResult.Error("Room not found. Check the code, server and account.")
                    410 -> JoinResult.Error("That code expired. Get a new code on your phone.")
                    429 -> JoinResult.Error("Too many attempts. Wait a minute and try again.")
                    else -> JoinResult.Error(RoomJoin.UNAVAILABLE)
                }
            }
        } catch (_: ScanSignInRequired) {
            JoinResult.Error(RoomJoin.SIGN_IN)
        } catch (_: IOException) {
            JoinResult.Error(RoomJoin.UNAVAILABLE)
        } finally {
            attempt?.cancel()
        }
    }

    fun openSession(watcher: CallWatcher? = null): CallResult<String> = call(
        Request.Builder()
            .url(ServerAddress.route(baseUrl, "sessions"))
            .post(EMPTY_JSON.toRequestBody(JSON))
            .tag(SentAs::class.java, sentAs)
            .build(),
        watcher,
    ) { body ->
        val id = (runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject)
            ?.get("sessionId")
            ?.let { it as? JsonPrimitive }
            ?.takeIf { it.isString }
            ?.content
        if (id.isNullOrBlank()) {
            CallResult.Fail("POST /sessions answered without a sessionId", null, FailKind.BAD_RESPONSE)
        } else {
            CallResult.Ok(id)
        }
    }

    fun postKeyframe(sessionId: String, index: Int, jpeg: ByteArray, metaJson: String, watcher: CallWatcher? = null): CallResult<Unit> {
        val form = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("image", "kf-$index.jpg", jpeg.toRequestBody(JPEG))
            .addFormDataPart("meta", metaJson)
            .build()
        val request = Request.Builder()
            .url(ServerAddress.route(baseUrl, "sessions", sessionId, "keyframes"))
            .post(form)
            .tag(SentAs::class.java, sentAs)
            .build()
        // A proxy can return its sign-in page with HTTP 200. Only credit the frame the server acknowledged.
        return call(request, watcher) { body ->
            val reply = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject
            if (reply?.get("ok") == JsonPrimitive(true) && reply["index"] == JsonPrimitive(index)) {
                CallResult.Ok(Unit)
            } else {
                CallResult.Fail("The server did not confirm keyframe $index", null, FailKind.BAD_RESPONSE)
            }
        }
    }

    /** The server may have stored more frames than it acknowledged if an answer was lost, but never fewer. */
    fun finalizeSession(sessionId: String, watcher: CallWatcher? = null, minimumKeyframes: Int = 0): CallResult<Unit> =
        when (val result = finalizeCapture(sessionId, watcher, minimumKeyframes, null, null)) {
            is CallResult.Ok -> CallResult.Ok(Unit)
            is CallResult.Fail -> result
            is CallResult.Retry -> result
        }

    internal fun finalizeCapture(
        sessionId: String,
        watcher: CallWatcher?,
        minimumKeyframes: Int,
        room: ApprovedRoom?,
        frameEpoch: Int?,
        destination: JoinedRoom? = null,
    ): CallResult<RoomResult?> {
        if (destination != null && (sentAs?.server != baseUrl.toString() || !destination.matches(sentAs))) {
            return CallResult.Fail(RoomJoin.CHANGED, null, FailKind.REJECTED)
        }
        return finishPlan(sessionId, watcher, minimumKeyframes, frameEpoch, plan(room, destination))
    }

    /** Freeze only the authorized destination IDs and approved geometry, never a join code or a label. */
    internal fun plan(room: ApprovedRoom?, destination: JoinedRoom?, notice: String? = null): JsonObject {
        require(destination == null || (sentAs?.server == baseUrl.toString() && destination.matches(sentAs)))
        val filing = buildJsonObject {
            put("registerScan", true)
            put("source", "quest-passthrough")
            if (destination != null) {
                put("projectId", destination.projectId)
                destination.areaId?.let { put("areaId", it) }
            }
        }
        return buildJsonObject {
            put("filing", filing)
            if (notice != null) put("notice", notice)
            if (room != null) {
                put("epoch", room.epoch)
                put("count", room.count)
                put("boxCount", room.boxCount)
                put("mesh", room.hasMesh)
                put("sync", room.sync != null)
                fun bounded(mesh: Boolean) = room.document(includeMesh = mesh).takeIf {
                    JsonObject(filing + ("room" to it)).toString().toByteArray().size < 1_000_000
                }
                try {
                    val detailed = if (room.hasMesh) bounded(true) else null
                    (detailed ?: bounded(false))?.let { put("room", it) }
                } catch (_: IllegalArgumentException) {
                    // Invalid optional geometry cannot prevent saving the walk or change its Place.
                }
            }
        }
    }

    internal fun finishPlan(
        sessionId: String, watcher: CallWatcher?, minimumKeyframes: Int, frameEpoch: Int?, plan: JsonObject,
    ): CallResult<RoomResult?> {
        val filing = plan.getValue("filing") as JsonObject
        val epoch = plan["epoch"]?.jsonPrimitive?.int
        val count = plan["count"]?.jsonPrimitive?.int
        val boxCount = plan["boxCount"]?.jsonPrimitive?.int ?: 0
        val hasMesh = plan["mesh"] == JsonPrimitive(true)
        val hasSync = plan["sync"] == JsonPrimitive(true)
        val withRoom = (plan["room"] as? JsonObject)?.takeIf { minimumKeyframes > 0 && epoch != null && epoch == frameEpoch }
        val sentMesh = withRoom?.containsKey("mesh") == true
        fun send(where: Map<String, JsonElement>) = sendFinalize(
            sessionId, watcher, minimumKeyframes, JsonObject(if (withRoom == null) where else where + ("room" to withRoom)).toString(),
        ) { record ->
            val receipt = when {
                count == null -> null
                minimumKeyframes == 0 -> RoomResult(0, "Room skipped. No confirmed frames.")
                epoch != frameEpoch -> RoomResult(0, "Room skipped. Tracking changed.")
                withRoom == null -> RoomResult(0, "Room skipped. Check Space Setup.")
                record["roomPlaneCount"] == JsonPrimitive(count) &&
                    record["roomPlaneStatus"] == JsonPrimitive("saved") -> {
                    val planes = if (count == 1) "1 room plane saved" else "${count} room planes saved"
                    val detail = when {
                        !hasMesh -> ""
                        !sentMesh -> " · Mesh too large"
                        record["roomMeshStatus"] == JsonPrimitive("saved") -> " · Mesh saved"
                        else -> " · Mesh save unconfirmed"
                    }
                    val sync = if (!hasSync) "" else when (record["syncPointStatus"]) {
                        JsonPrimitive("saved") -> " · Sync point saved"
                        JsonPrimitive("rejected") -> " · Sync point rejected"
                        else -> " · Sync point unconfirmed"
                    }
                    val complete = (!hasSync || record["syncPointStatus"] == JsonPrimitive("saved")) &&
                        (!hasMesh || (sentMesh && record["roomMeshStatus"] == JsonPrimitive("saved")))
                    val boxesSaved = record["roomBoxCount"] == JsonPrimitive(boxCount)
                    val boxes = when {
                        boxCount == 0 -> ""
                        !boxesSaved -> " · Boxes unconfirmed"
                        boxCount == 1 -> " · 1 box saved"
                        else -> " · ${boxCount} boxes saved"
                    }
                    RoomResult(count, planes + sync + boxes + detail, complete && (boxCount == 0 || boxesSaved))
                }
                record["roomPlaneStatus"] == JsonPrimitive("epoch-mismatch") ->
                    RoomResult(0, "Room skipped. Tracking changed.")
                else -> RoomResult(0, "Room save unconfirmed. Check the scan.")
            }
            if (filing["projectId"] == null) receipt else {
                val filed = filing["projectId"] == record["projectId"] &&
                    (filing["areaId"] ?: kotlinx.serialization.json.JsonNull) ==
                    (record["areaId"] ?: kotlinx.serialization.json.JsonNull)
                val status = if (filed) "Place confirmed" else "Check Place in editor"
                val line = listOfNotNull(receipt?.message, status).joinToString(" · ")
                RoomResult(receipt?.count ?: 0, line, filed && receipt?.complete != false)
            }
        }
        val result = send(filing)
        // The Place or its Area was deleted or merged away since the walk started. Today's server saves the walk without it;
        // one from before refuses, every time, so it is asked again without it. The receipt then says to check the Place.
        return when ((result as? CallResult.Fail)?.reason) {
            PLACE_GONE -> send(filing - listOf("projectId", "areaId"))
            AREA_GONE -> send(filing - "areaId")
            else -> result
        }
    }

    private fun sendFinalize(
        sessionId: String,
        watcher: CallWatcher?,
        minimumKeyframes: Int,
        json: String,
        receipt: (JsonObject) -> RoomResult?,
    ): CallResult<RoomResult?> = call(
        Request.Builder()
            .url(ServerAddress.route(baseUrl, "sessions", sessionId, "finalize"))
            .post(json.toRequestBody(JSON))
            .tag(SentAs::class.java, sentAs)
            .build(),
        watcher,
    ) { body ->
        val record = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject
        val count = (record?.get("keyframeCount") as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toIntOrNull()
        val finalizedAt = (record?.get("finalizedAt") as? JsonPrimitive)?.takeIf { it.isString }?.content
        when {
            record?.get("sessionId") != JsonPrimitive(sessionId) || finalizedAt.isNullOrBlank() || count == null || count < 0 ->
                CallResult.Fail("The server did not confirm this session", null, FailKind.BAD_RESPONSE)
            count < minimumKeyframes ->
                CallResult.Fail("The server kept only $count of $minimumKeyframes confirmed keyframes", null, FailKind.BAD_RESPONSE)
            else -> CallResult.Ok(receipt(record))
        }
    }

    /**
     * The status of a DELETE (0 when no answer came), what the server said, and whether the answer is the route's own
     * ([isRouteAnswer]): only that confirms a delete. A 200 or a 404 from anything else (a server from before the route, one
     * that ignores withScans, a proxy) confirms nothing, and a 202 from anything else waits for the frames only.
     */
    data class Deleted(val status: Int, val detail: String, val routeAnswer: Boolean = false)

    /** Deletes the session's frames and every scan made from them. Blocking. Follows no redirect. */
    fun deleteSession(sessionId: String): Deleted {
        val request = Request.Builder()
            .url(ServerAddress.route(baseUrl, "sessions", sessionId).newBuilder().addQueryParameter("withScans", "1").build())
            .delete()
            .tag(SentAs::class.java, sentAs)
            .build()
        return try {
            noRedirects.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                val detail = if (response.isSuccessful) "HTTP ${response.code}" else "HTTP ${response.code}${errorText(body)?.let { ": $it" } ?: ""}"
                Deleted(response.code, detail, isRouteAnswer(response.code, body))
            }
        } catch (_: ScanSignInRequired) {
            Deleted(401, "Sign in to finish deleting this scan")
        } catch (e: IOException) {
            Deleted(0, e.message ?: e.javaClass.simpleName)
        }
    }

    /**
     * Tells the server a browser sign-in's session is signing out (it clears its cookie; the session token itself is
     * stateless and is forgotten on the headset). Sent with [token] itself, since the store has forgotten it by then.
     * Blocking, and best effort: true when the server answered 2xx.
     */
    fun logout(token: String): Boolean {
        // OkHttp would refuse it in the header, quoting it; the sign-ins never keep one, so this is only a guard.
        if (!SessionBearer.sendable(token)) return false
        val request = Request.Builder()
            .url(ServerAddress.route(baseUrl, "authenticate", "logout"))
            .header("Authorization", "Bearer $token")
            .post(EMPTY_JSON.toRequestBody(JSON))
            .build()
        return try {
            http.newCall(request).execute().use { it.isSuccessful }
        } catch (_: IOException) {
            false
        }
    }

    private fun <T> call(request: Request, watcher: CallWatcher?, onSuccess: (String) -> CallResult<T>): CallResult<T> {
        val call = noRedirects.newCall(request)
        watcher?.sending(call)
        return try {
            call.execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (response.isSuccessful) onSuccess(body) else classify(response.code, body)
            }
        } catch (_: ScanSignInRequired) {
            CallResult.Fail(ACCOUNT_CHANGED_MESSAGE, null, FailKind.SIGN_IN_REQUIRED)
        } catch (e: IOException) {
            CallResult.Retry(if (call.isCanceled()) CANCELLED else e.message ?: e.javaClass.simpleName)
        } finally {
            watcher?.ended(call)
        }
    }

    companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val JPEG = "image/jpeg".toMediaType()
        const val ACCOUNT_CHANGED_MESSAGE = "Upload stopped. Sign in with the account that started this scan."
        private const val EMPTY_JSON = "{}"

        /** A call cancelled in flight (withdrawn), as the result says it. */
        const val CANCELLED = "cancelled"

        /** What DELETE /sessions/:id answers, and the guard of a session being deleted, when there is no such session. */
        const val SESSION_NOT_FOUND = "Session not found"

        /** How [classify] words finalize's refusals of a Place or an Area that is not there any more (server/main.ts). */
        private const val PLACE_GONE = "HTTP 404: Selected Place was not found"
        private const val AREA_GONE = "HTTP 404: Selected Area was not found in this Place"

        /** What the panel says when the server wants a sign-in (401): none was made, or the one made has ended. */
        const val SIGN_IN_MESSAGE =
            "The server asks for sign-in (HTTP 401). Sign in with your Companion Account on the panel, then start again."

        /** What the panel says when a redirect answers in the server's place, in the web app's words (server-setting.ts). */
        const val REDIRECTED_MESSAGE =
            "This address sends the app to another page first. A Companion Hub does that until you sign in with your " +
                "Companion Account. Sign in on the panel, then start again."

        /** What the panel says when the server refuses the account that signed in (403). */
        const val NOT_ALLOWED_MESSAGE =
            "The server refused this Companion Account (HTTP 403). It may not be on the server's list of allowed accounts."

        /**
         * 408 and 429 are retried, and every other 4xx is final. The retry is HTTP's own meaning of the two codes (RFC 9110
         * §15.5.9, RFC 6585 §4), not a device reason; the web client (src/capture/keyframes.ts) treats every 4xx as final.
         */
        fun classify(code: Int, body: String): CallResult<Nothing> {
            val detail = errorText(body)
            return when {
                code in 300..399 -> CallResult.Fail(REDIRECTED_MESSAGE, code, FailKind.SIGN_IN_REQUIRED)
                code == 401 -> CallResult.Fail(SIGN_IN_MESSAGE, code, FailKind.SIGN_IN_REQUIRED)
                code == 403 -> CallResult.Fail(NOT_ALLOWED_MESSAGE, code, FailKind.SIGN_IN_REQUIRED)
                code == 408 || code == 429 || code >= 500 -> CallResult.Retry("HTTP $code${detail?.let { ": $it" } ?: ""}")
                code == 413 -> CallResult.Fail("HTTP 413: ${detail ?: "too large"}", code, FailKind.TOO_LARGE, maxBytes(body))
                code == 404 -> CallResult.Fail("HTTP 404: ${detail ?: "not found"}", code,
                    if (detail == SESSION_NOT_FOUND) FailKind.SESSION_GONE else FailKind.NOT_FOUND)
                else -> CallResult.Fail("HTTP $code${detail?.let { ": $it" } ?: ""}", code, FailKind.REJECTED)
            }
        }

        /**
         * True when [body] is DELETE /sessions/:id?withScans=1's own answer for [status] (server/session_deletion.ts,
         * deleteSessionWithScans): a 200 or a 202 whose JSON lists the `scans` it deletes, or a 404 whose JSON error is
         * [SESSION_NOT_FOUND]. A server from before the route answers a plain 404, one from before withScans a 200 without
         * `scans` (its models stay), the frames' own route a 202 without them (it waits for a job reading the frames, and
         * leaves the scans), and a NestJS or proxy 404 has other words.
         */
        fun isRouteAnswer(status: Int, body: String): Boolean {
            val json = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject ?: return false
            return when (status) {
                200, 202 -> json["scans"] is JsonArray
                404 -> (json["error"] as? JsonPrimitive)?.takeIf { it.isString }?.content == SESSION_NOT_FOUND
                else -> false
            }
        }

        /** The `maxBytes` number of a JSON error body, if there is one. */
        private fun maxBytes(body: String): Long? =
            ((runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject)?.get("maxBytes") as? JsonPrimitive)
                ?.takeIf { !it.isString }
                ?.content
                ?.toLongOrNull()
                ?.takeIf { it > 0 }

        /** The `error` string of a JSON error body, if there is one. */
        internal fun errorText(body: String): String? =
            ((runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject)?.get("error") as? JsonPrimitive)
                ?.takeIf { it.isString }
                ?.content
                ?.take(200)

        /**
         * An OkHttp client that cannot speak plain HTTP: TLS connection specs only (no CLEARTEXT), and no redirect
         * that changes scheme. The manifest also sets usesCleartextTraffic="false". [noRedirects] follows none at all.
         */
        fun httpsOnlyClientBuilder(): OkHttpClient.Builder = OkHttpClient.Builder()
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
    }
}

/**
 * What a log line may carry of [thrown], an exception a request to a Scan server threw: its class and where it was
 * thrown, never its message or its cause. OkHttp's header check quotes the whole header it refused in its message, an
 * Authorization header and its token included, so KeyframeUploader and Withdrawals hand their warn this, and say the class
 * alone on the panel. Logged, it reads as [thrown] would with no message: its class, then its stack.
 */
internal class Redacted(thrown: Throwable) : Throwable() {
    private val type: String = thrown.javaClass.name

    init {
        stackTrace = thrown.stackTrace
    }

    override fun toString(): String = type
}
