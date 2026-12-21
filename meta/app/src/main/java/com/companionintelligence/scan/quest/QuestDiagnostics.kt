package com.companionintelligence.scan.quest

import android.content.SharedPreferences
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Optional, independent of room and camera consent. Only a closed error code crosses the transport boundary.
 * No default crash handlers, breadcrumbs, attachments, device/user identifiers, disk queue or app HTTP client.
 * Wire format: https://develop.sentry.dev/sdk/foundations/envelopes/
 */
internal class QuestDiagnostics private constructor(
    private val prefs: SharedPreferences,
    private val preference: String,
    private val url: String,
    private val publicKey: String,
    private val calls: Call.Factory?,
) {
    enum class Failure(val code: String) {
        CAMERA("camera_failed"), TRACKING("tracking_failed"), UPLOAD("upload_failed"),
        SAVE("save_failed"), ROOM("room_failed"),
    }

    private var consent = prefs.getBoolean(preference, false)
    private var closed = false
    private var limited = false
    private val reported = mutableSetOf<Failure>()
    private val pending = mutableSetOf<Call>()
    private var cameraError = false
    private var uploadError = false
    private var saveError = false
    private var roomError = false

    var enabled: Boolean
        @Synchronized get() = consent
        @Synchronized set(value) {
            if (closed) return
            consent = value
            prefs.edit().putBoolean(preference, value).apply()
            if (!value) cancel()
        }

    // Observe edges even when disabled. Enabling reporting must never send a prior failure.
    @Synchronized
    fun observe(camera: Boolean, upload: Boolean, save: Boolean, room: Boolean) {
        if (camera && !cameraError) report(Failure.CAMERA)
        if (upload && !uploadError) report(Failure.UPLOAD)
        if (save && !saveError) report(Failure.SAVE)
        if (room && !roomError) report(Failure.ROOM)
        cameraError = camera
        uploadError = upload
        saveError = save
        roomError = room
    }

    @Synchronized
    fun close() {
        closed = true
        cancel()
    }

    private fun cancel() {
        pending.toList().forEach { it.cancel() }
        pending.clear()
    }

    /** At most one event per code per activity, including failed sends. Never retry on an upload thread. */
    @Synchronized
    fun report(failure: Failure) {
        if (closed || limited || !consent || !reported.add(failure)) return
        try {
            val id = UUID.randomUUID().toString().replace("-", "")
            val event = buildJsonObject {
                put("event_id", id)
                put("timestamp", System.currentTimeMillis() / 1000.0)
                put("level", "error")
                put("platform", "java")
                put("release", "companion-scan-quest@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}")
                put("environment", if (BuildConfig.DEBUG) "development" else "production")
                put("message", failure.code)
                put("tags", buildJsonObject {
                    put("client", "quest")
                    put("code", failure.code)
                })
            }
            val body = "{\"event_id\":\"$id\"}\n{\"type\":\"event\"}\n$event\n"
            val request = Request.Builder().url(url)
                .header("X-Sentry-Auth", "Sentry sentry_version=7, sentry_key=$publicKey")
                .header("User-Agent", "CompanionScanQuest")
                .post(body.toRequestBody("application/x-sentry-envelope".toMediaType()))
                .build()
            val call = (calls ?: client).newCall(request)
            pending.add(call)
            try {
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) = done(call, false)
                    override fun onResponse(call: Call, response: Response) = response.use {
                        done(call, it.code == 429 || it.header("X-Sentry-Rate-Limits") != null)
                    }
                })
            } catch (e: RuntimeException) {
                pending.remove(call)
            }
        } catch (e: RuntimeException) {
            // Reporting is best-effort and must never break scanning or log a destination.
        }
    }

    @Synchronized
    private fun done(call: Call, rateLimited: Boolean) {
        pending.remove(call)
        if (rateLimited) limited = true
    }

    companion object {
        private val client by lazy {
            OkHttpClient.Builder().cookieJar(CookieJar.NO_COOKIES).followRedirects(false)
                .followSslRedirects(false).retryOnConnectionFailure(false)
                .callTimeout(5, TimeUnit.SECONDS).build()
        }

        fun create(prefs: SharedPreferences, dsn: String, calls: Call.Factory? = null): QuestDiagnostics? {
            val match = Regex("https://([a-fA-F0-9]{32})@(o[0-9]+[.]ingest(?:[.][a-z0-9-]+)?[.]sentry[.]io)/([1-9][0-9]*)")
                .matchEntire(dsn) ?: return null
            val (key, host, project) = match.destructured
            val url = "https://$host/api/$project/envelope/".toHttpUrlOrNull() ?: return null
            return QuestDiagnostics(prefs, "sentry-opt-in-v1:$host/$project", url.toString(), key, calls)
        }
    }
}
