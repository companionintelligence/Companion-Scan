package com.companionintelligence.scan.quest

import android.content.Context
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class QuestDiagnosticsTest {
    private val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("test-diag", Context.MODE_PRIVATE)
    private val key = "a".repeat(32)
    private val host = "o123.ingest.us.sentry.io"
    private val dsn = "https://$key@$host/123"
    private val sent = mutableListOf<Call>()
    private val replies = mutableListOf<Callback>()
    // Deliberately do not run a network transport. Inspect exactly what it would receive.
    private val http = OkHttpClient()
    private val factory = object : Call.Factory {
        override fun newCall(request: Request) = object : Call by http.newCall(request) {
            override fun enqueue(responseCallback: Callback) {
                sent.add(this)
                replies.add(responseCallback)
            }
        }
    }
    private fun open() = QuestDiagnostics.create(prefs, dsn, factory)!!

    @Test fun invalidOrPrivateKeysDisableTheControlAndCannotRedirectDiagnostics() {
        for (value in listOf("", "secret", "http://$key@$host/123", "https://$key:secret@$host/123",
            "https://$key@localhost/123", "https://$key@$host.example.com/123", "$dsn?test", "$dsn#token",
            "$dsn/../12", "https://$key@$host:8080/123", "$dsn\n")) {
            assertNull(QuestDiagnostics.create(prefs, value, factory))
        }
        assertTrue(sent.isEmpty())
    }

    @Test fun disabledByDefaultAndOptInIsScopedToThisProjectAndReversible() {
        val reports = open()
        assertFalse(reports.enabled)
        reports.report(QuestDiagnostics.Failure.CAMERA)
        reports.observe(true, true, true, true)
        reports.enabled = true
        reports.observe(true, true, true, true)
        assertTrue(sent.isEmpty())
        assertTrue(open().enabled)
        assertFalse(QuestDiagnostics.create(prefs, dsn + "4", factory)!!.enabled)
        reports.observe(false, false, false, false)
        reports.observe(true, false, false, false)
        assertEquals(1, sent.size)
        reports.enabled = false
        assertTrue(sent.single().isCanceled())
        assertFalse(open().enabled)
        reports.report(QuestDiagnostics.Failure.ROOM)
        assertEquals(1, sent.size)
    }

    @Test fun eventEnvelopeOnlyContainsBuildAndAllowlistedErrorMetadata() {
        prefs.edit().putString("server", "private-scan").putString("secret", "secret-value").apply()
        val reports = open().apply { enabled = true }
        repeat(2) {
            reports.observe(false, false, false, false)
            reports.observe(true, true, true, true)
            reports.report(QuestDiagnostics.Failure.TRACKING)
        }
        assertEquals(5, sent.size)
        val codes = sent.map { read(it.request()) }
        assertEquals(setOf("tracking_failed", "camera_failed", "room_failed", "save_failed", "upload_failed"), codes.toSet())
        reports.close()
        assertTrue(sent.all { it.isCanceled() })
    }

    private fun read(request: Request): String {
        assertEquals("https://$host/api/123/envelope/", request.url.toString())
        assertEquals("POST", request.method)
        assertEquals(setOf("User-Agent", "X-Sentry-Auth"), request.headers.names())
        assertEquals("Sentry sentry_version=7, sentry_key=$key", request.header("X-Sentry-Auth"))
        val body = request.body!!
        assertTrue(body.contentType().toString().startsWith("application/x-sentry-envelope"))
        val raw = Buffer().apply { body.writeTo(this) }.readUtf8()
        assertFalse(raw.contains("secret-value") || raw.contains("private-scan") || raw.contains(key))
        val lines = raw.trimEnd().lines()
        assertEquals(3, lines.size)
        val header = Json.parseToJsonElement(lines[0]).jsonObject
        assertEquals(setOf("event_id"), header.keys)
        assertEquals("{\"type\":\"event\"}", lines[1])
        val event = Json.parseToJsonElement(lines[2]).jsonObject
        assertEquals(setOf("event_id", "timestamp", "level", "platform", "release", "environment", "message", "tags"), event.keys)
        assertEquals(header["event_id"], event["event_id"])
        assertTrue(event.getValue("event_id").jsonPrimitive.content.matches(Regex("[0-9a-f]{32}")))
        val tags = event.getValue("tags").jsonObject
        assertEquals(setOf("client", "code"), tags.keys)
        assertEquals("quest", tags.getValue("client").jsonPrimitive.content)
        assertEquals(tags["code"], event["message"])
        return tags.getValue("code").jsonPrimitive.content
    }

    @Test fun rateLimitAndShutdownStopFurtherRequests() {
        val reports = open().apply { enabled = true }
        reports.report(QuestDiagnostics.Failure.CAMERA)
        val first = sent.single()
        replies.single().onResponse(first, Response.Builder().request(first.request()).code(429)
            .protocol(Protocol.HTTP_1_1).message("quota").body("".toResponseBody()).build())
        reports.report(QuestDiagnostics.Failure.ROOM)
        assertEquals(1, sent.size)
        val next = open()
        next.close()
        next.report(QuestDiagnostics.Failure.SAVE)
        assertEquals(1, sent.size)
    }
}
