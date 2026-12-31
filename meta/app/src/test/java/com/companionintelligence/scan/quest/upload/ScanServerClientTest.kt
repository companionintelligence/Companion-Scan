package com.companionintelligence.scan.quest.upload

import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class ScanServerClientTest {
    private val https = HttpsTestServer()

    @After
    fun tearDown() = https.close()

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun openSessionPostsAnEmptyJsonObjectToSessions() {
        https.server.enqueue(json(201, """{"sessionId":"sess-abc","startedAt":"2026-11-23T10:00:00Z","keyframeCount":0}"""))
        val result = https.scanClient().openSession()
        assertEquals(CallResult.Ok("sess-abc"), result)
        val request = https.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/sessions", request.path)
        assertEquals("{}", request.body.readUtf8())
        assertTrue(request.getHeader("Content-Type")!!.startsWith("application/json"))
    }

    @Test
    fun aKeyframeIsMultipartImageAndMeta() {
        https.server.enqueue(json(200, """{"ok":true,"index":3}"""))
        val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 1, 2, 3, 0xFF.toByte(), 0xD9.toByte())
        val meta = """{"index":3,"pose":{}}"""
        assertEquals(CallResult.Ok(Unit), https.scanClient().postKeyframe("sess-abc", 3, jpeg, meta))
        val request = https.server.takeRequest()
        assertEquals("/sessions/sess-abc/keyframes", request.path)
        assertTrue(request.getHeader("Content-Type")!!.startsWith("multipart/form-data"))
        val body = request.body.readUtf8()
        assertTrue(body.contains("Content-Disposition: form-data; name=\"image\"; filename=\"kf-3.jpg\""))
        assertTrue(body.contains("Content-Type: image/jpeg"))
        assertTrue(body.contains("Content-Disposition: form-data; name=\"meta\""))
        assertTrue(body.contains(meta))
    }

    @Test
    fun aKeyframeNeedsAnAcknowledgementForItsOwnIndex() {
        val client = https.scanClient()
        for (reply in listOf(
            "<html>Sign in</html>", "{}", """{"ok":false,"index":3}""", """{"ok":true,"index":4}""",
            """{"ok":true,"index":"3"}""", """{"ok":"true","index":3}""",
        )) {
            https.server.enqueue(json(200, reply))
            val result = client.postKeyframe("sess-abc", 3, byteArrayOf(1), """{"index":3}""")
            assertEquals(reply, FailKind.BAD_RESPONSE, (result as? CallResult.Fail)?.kind)
        }
    }

    @Test
    fun aLoginPageOrAnotherSessionsRecordDoesNotConfirmTheSave() {
        val client = https.scanClient()
        for (reply in listOf(
            "<html>Sign in</html>", "{}", """{"sessionId":"sess-abc","keyframeCount":2}""",
            """{"sessionId":"other","keyframeCount":2,"finalizedAt":"2026-12-02T10:15:31.000Z"}""",
            """{"sessionId":"sess-abc","keyframeCount":-1,"finalizedAt":"2026-12-02T10:15:31.000Z"}""",
            """{"sessionId":"sess-abc","keyframeCount":"2","finalizedAt":"2026-12-02T10:15:31.000Z"}""",
        )) {
            https.server.enqueue(json(200, reply))
            val result = client.finalizeSession("sess-abc")
            assertEquals(reply, FailKind.BAD_RESPONSE, (result as? CallResult.Fail)?.kind)
        }
    }

    @Test
    fun finalizePostsRegisterScanAndQuestSource() {
        https.server.enqueue(https.finalized("sess-abc", 2))
        assertEquals(CallResult.Ok(Unit), https.scanClient().finalizeSession("sess-abc"))
        val request = https.server.takeRequest()
        assertEquals("/sessions/sess-abc/finalize", request.path)
        assertEquals("""{"registerScan":true,"source":"quest-passthrough"}""", request.body.readUtf8())
    }

    @Test
    fun aPathPrefixIsKept() {
        https.server.enqueue(json(201, """{"sessionId":"s1"}"""))
        https.scanClient("/scan/").openSession()
        assertEquals("/scan/sessions", https.server.takeRequest().path)
    }

    @Test
    fun responsesAreClassified() {
        https.server.enqueue(json(401, """{"error":"sign in"}"""))
        val signIn = https.scanClient().openSession() as CallResult.Fail
        assertEquals(FailKind.SIGN_IN_REQUIRED, signIn.kind)
        assertEquals(ScanServerClient.SIGN_IN_MESSAGE, signIn.reason)

        val refused = ScanServerClient.classify(403, "") as CallResult.Fail
        assertEquals(FailKind.SIGN_IN_REQUIRED, refused.kind)
        assertEquals(ScanServerClient.NOT_ALLOWED_MESSAGE, refused.reason)
        assertEquals(12_582_912L, (ScanServerClient.classify(413, """{"error":"keyframe exceeds 12582912 bytes","maxBytes":12582912}""") as CallResult.Fail).maxBytes)
        assertEquals(null, (ScanServerClient.classify(413, """{"maxBytes":"12"}""") as CallResult.Fail).maxBytes)
        assertTrue(ScanServerClient.classify(503, "") is CallResult.Retry)
        assertTrue(ScanServerClient.classify(500, """{"error":"x"}""") is CallResult.Retry)
        assertTrue(ScanServerClient.classify(429, "") is CallResult.Retry)
        assertTrue(ScanServerClient.classify(408, "") is CallResult.Retry)
        val tooLarge = ScanServerClient.classify(413, """{"error":"session keyframes would exceed 2147483648 bytes"}""") as CallResult.Fail
        assertEquals(FailKind.TOO_LARGE, tooLarge.kind)
        assertTrue(tooLarge.reason.contains("would exceed"))
        // Only the server's own words say that the session is gone (server/main.ts, sessionUnread).
        assertEquals(FailKind.SESSION_GONE, (ScanServerClient.classify(404, """{"error":"Session not found"}""") as CallResult.Fail).kind)
        for (body in listOf("", "Session not found", """{"error":"Not Found"}""", """{"error":"Selected Place was not found"}""")) {
            assertEquals(body, FailKind.NOT_FOUND, (ScanServerClient.classify(404, body) as CallResult.Fail).kind)
        }
        assertEquals(FailKind.REJECTED, (ScanServerClient.classify(400, "") as CallResult.Fail).kind)
    }

    @Test
    fun aRedirectIsNotFollowedAndAsksForASignIn() {
        // A Companion Hub's login sends a request without a token to its sign-in page, which answers 200 and keeps nothing.
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.path == "/login") {
                    MockResponse().setBody("<html>Sign in</html>")
                } else {
                    MockResponse().setResponseCode(302).setHeader("Location", "/login")
                }
        }
        val client = https.scanClient()
        val redirected = CallResult.Fail(ScanServerClient.REDIRECTED_MESSAGE, 302, FailKind.SIGN_IN_REQUIRED)
        assertEquals(redirected, client.openSession())
        assertEquals(redirected, client.postKeyframe("sess-abc", 3, byteArrayOf(1), """{"index":3}"""))
        assertEquals(redirected, client.finalizeSession("sess-abc"))
        assertEquals("each sent once, and none to the sign-in page", 3, https.server.requestCount)
        for (status in listOf(301, 307, 308)) {
            assertEquals(FailKind.SIGN_IN_REQUIRED, (ScanServerClient.classify(status, "") as CallResult.Fail).kind)
        }
    }

    @Test
    fun aSessionWithoutAnIdIsABadResponse() {
        https.server.enqueue(json(201, """{"startedAt":"x"}"""))
        assertEquals(FailKind.BAD_RESPONSE, (https.scanClient().openSession() as CallResult.Fail).kind)
    }

    @Test
    fun noResponseIsRetryable() {
        val url = https.server.url("/")
        https.close()
        assertTrue(ScanServerClient(url, https.client).openSession() is CallResult.Retry)
    }

    @Test
    fun plainHttpIsImpossible() {
        assertThrows(IllegalArgumentException::class.java) {
            ScanServerClient("http://scan.example.ts.net/".toHttpUrl(), https.client)
        }
        // The client itself has no cleartext connection spec, so even a direct call to an http URL fails.
        val plain = https.server.url("/sessions").newBuilder().scheme("http").build()
        assertThrows(IOException::class.java) {
            https.client.newCall(Request.Builder().url(plain).build()).execute()
        }
    }

    @Test
    fun logoutSendsTheTokenAndSaysWhetherTheServerTookIt() {
        https.server.enqueue(json(200, """{"ok":true}"""))
        https.server.enqueue(json(500, "{}"))
        assertTrue(https.scanClient().logout("tok-1"))
        val request = https.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/authenticate/logout", request.path)
        assertEquals("Bearer tok-1", request.getHeader("Authorization"))
        assertFalse(https.scanClient().logout("tok-1"))

        val url = https.server.url("/")
        https.close()
        assertFalse("no answer", ScanServerClient(url, https.client).logout("tok-1"))
    }

    @Test
    fun aDeleteIsTheRoutesOwnAnswerOnlyWithTheRoutesBody() {
        https.server.enqueue(json(200, """{"ok":true,"sessionId":"s1","scans":[]}"""))
        https.server.enqueue(json(200, """{"ok":true}"""))
        https.server.enqueue(json(404, """{"error":"Session not found"}"""))
        https.server.enqueue(json(404, """{"error":"Not Found"}"""))
        https.server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/sessions"))
        https.server.enqueue(json(202, """{"ok":true,"pending":true,"sessionId":"s1","scans":[{"filename":"kitchen.splat.ply","status":202}]}"""))
        https.server.enqueue(json(202, """{"ok":true,"pending":true,"sessionId":"s1","running":[]}"""))
        val client = https.scanClient()
        assertEquals(ScanServerClient.Deleted(200, "HTTP 200", routeAnswer = true), client.deleteSession("s1"))
        assertFalse("a 200 without the scans", client.deleteSession("s1").routeAnswer)
        assertTrue(client.deleteSession("s1").routeAnswer)
        assertFalse("a 404 from before the route", client.deleteSession("s1").routeAnswer)
        val redirected = client.deleteSession("s1")
        assertEquals(302, redirected.status)
        assertFalse(redirected.routeAnswer)
        assertTrue("the route's 202 lists the scans it waits to delete", client.deleteSession("s1").routeAnswer)
        assertFalse("the frames' own route's 202 does not", client.deleteSession("s1").routeAnswer)
        assertEquals("the redirect was not followed", 7, https.server.requestCount)
        repeat(7) { assertEquals("DELETE", https.server.takeRequest().method) }
    }

    @Test
    fun aCallCancelledBeforeItIsSentSendsNothingAndSaysSo() {
        var ended = 0
        val watcher = object : ScanServerClient.CallWatcher {
            override fun sending(call: Call) = call.cancel()

            override fun ended(call: Call) {
                ended++
            }
        }
        assertEquals(CallResult.Retry(ScanServerClient.CANCELLED), https.scanClient().openSession(watcher))
        assertEquals(1, ended)
        assertEquals(0, https.server.requestCount)
    }
}
