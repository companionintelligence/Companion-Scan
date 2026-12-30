package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.MemoryPortalStore
import com.companionintelligence.scan.quest.auth.MemoryStore
import com.companionintelligence.scan.quest.auth.PortalAccount
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.jwt
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * A scan sent to a Scan server on a Companion Hub with the Hub's defaults, through the app's own classes: the Hub's login
 * in front of every path, and Scan's own sign-in off behind it (docs/operations/COMPANION_HUB.md, "How the apps reach Scan
 * on a Hub"). One test server stands in for the Portal (under /api) and for the Hub. What the Scan server answers here is
 * what the real one answers the same requests in tests/unit/server/quest_hub_login.test.ts.
 */
class HubLoginTest {
    private val https = HttpsTestServer()
    private val hub = https.server.url("/")
    private val firstToken = jwt("""{"email":"ana@example.org","n":1}""")
    private val renewedToken = jwt("""{"email":"ana@example.org","n":2}""")

    /** The one token the Hub's login takes now. A renewal moves it on. */
    @Volatile private var taken = firstToken

    /** The Portal ended the sign-in: it renews no token. */
    @Volatile private var ended = false

    @Volatile private var wall = 1_800_000_000_000L
    private val frames = AtomicInteger()

    /** Each request to the Hub, in order, and the token it carried. */
    private val asked = CopyOnWriteArrayList<Pair<String, String?>>()

    private val kept = MemoryPortalStore().apply {
        portalAccount = PortalAccount(PortalSignIn.originOf(hub), firstToken, "refresh-1", wall + 3_600_000, "ana@example.org", null, null)
    }
    private val signIn =
        PortalSignIn(kept, https.client, hub, "Meta Quest 3", "Android 14 / API-34", Executor { it.run() }, wallMs = { wall })
    private val http = https.client.newBuilder().addInterceptor(SessionBearer(MemoryStore(), signIn)).build()
    private val uploader = KeyframeUploader(sleeper = {})

    init {
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                if (path.startsWith("/api/")) return portal(path)
                val route = "${request.method} ${path.substringBefore('?')}"
                val token = request.getHeader("Authorization")?.removePrefix("Bearer ")
                asked += route to token
                return when {
                    // A login page answers 200, and keeps nothing it is sent.
                    path == "/login" -> MockResponse().setBody("<html>Sign in</html>")
                    token == null -> MockResponse().setResponseCode(302).setHeader("Location", "/login")
                    token != taken -> MockResponse().setResponseCode(401)
                    else -> scan(route)
                }
            }
        }
    }

    @After
    fun tearDown() {
        uploader.close()
        https.close()
    }

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun portal(path: String): MockResponse = when {
        path.startsWith("/api/users/me/apps?slug=ci-web-xr-scan") ->
            json(200, """{"apps":[{"slug":"ci-web-xr-scan","url":"$hub","deviceName":"Kitchen Hub","reach":"public"}]}""")
        path.startsWith("/api/users/me/apps") -> json(200, """{"apps":[]}""")
        path == PortalSignIn.REFRESH_PATH && ended -> json(400, """{"error":"invalid_grant"}""")
        path == PortalSignIn.REFRESH_PATH -> {
            taken = renewedToken
            json(200, """{"access_token":"$renewedToken","token_type":"Bearer","expires_in":3600,"refresh_token":"refresh-2"}""")
        }
        else -> MockResponse().setResponseCode(404)
    }

    /** The Scan server's routes with its sign-in off: it knows nobody, whatever token comes. */
    private fun scan(route: String): MockResponse = when (route) {
        "GET /health" -> json(200, """{"status":"ok"}""")
        "POST /sessions" -> json(201, """{"sessionId":"walk"}""")
        "POST /sessions/walk/keyframes" -> json(200, """{"ok":true,"index":${frames.getAndIncrement()}}""")
        "POST /sessions/walk/finalize" -> https.finalized("walk", frames.get())
        "DELETE /sessions/walk" -> json(200, """{"ok":true,"sessionId":"walk","scans":[]}""")
        "POST /infer/describe-local" -> json(200, """[{"label":"chair","description":"A wooden chair."}]""")
        "POST /capture/rooms/join" -> json(401, """{"error":"Sign in on both devices.","code":"sign-in"}""")
        "POST /capture/ask" -> json(403, """{"error":"Sign in or open the Place with editor access."}""")
        else -> json(404, """{"error":"Not Found"}""")
    }

    private fun offerFrame() = assertTrue(uploader.offer(byteArrayOf(1)) { index -> """{"index":$index}""" })

    private fun awaitUpload(reached: (KeyframeUploader.Status) -> Boolean): KeyframeUploader.Status {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15)
        while (System.nanoTime() < deadline) {
            val status = uploader.status()
            if (reached(status)) return status
            Thread.sleep(10)
        }
        throw AssertionError("the uploader stayed at ${uploader.status()}; asked ${asked.map { it.first }}")
    }

    @Test
    fun aScanIsFoundSentSavedAndDeletedWithTheTokenOnEveryRequest() {
        signIn.discover()
        assertEquals(hub.toString(), signIn.foundScanServer())
        val client = ScanServerClient(hub, http).scanAs(signIn.account())

        // Offered before Start. The answer refuses no token, so the scan after it still goes with one.
        assertEquals(RoomJoin.SIGN_IN_OFF, (client.joinRoom("01234567") as JoinResult.Error).message)

        assertTrue(uploader.start(client))
        offerFrame()
        awaitUpload { it.sent == 1 }

        val owner = requireNotNull(uploader.questionOwner())
        val answers = ArrayBlockingQueue<CompanionReply>(1)
        LiveCompanion(http).ask(owner, "What is here?", emptyList(), true, 1, null) { answers.offer(it) }
        assertEquals("Hub answers need a server with sign-in on. The local guide still works.", answers.poll(10, TimeUnit.SECONDS)?.text)
        val names = ArrayBlockingQueue<Described>(1)
        ObjectDescriber(http).describe(owner, "chair", byteArrayOf(1)) { names.offer(it) }
        assertTrue(names.poll(10, TimeUnit.SECONDS) is Described.Named)

        // The token's hour ends during the scan, which goes on with a renewed one.
        wall += 3_590_000
        offerFrame()
        uploader.finish()
        val saved = awaitUpload { it.finalized || it.state == KeyframeUploader.State.FAILED }
        assertEquals(KeyframeUploader.State.FINISHED, saved.state)
        assertEquals(2, saved.sent)

        assertTrue(client.deleteSession("walk").routeAnswer)

        assertEquals(
            "each request once, with the token the login takes at the time",
            listOf(
                "GET /health" to firstToken,
                "POST /capture/rooms/join" to firstToken,
                "POST /sessions" to firstToken,
                "POST /sessions/walk/keyframes" to firstToken,
                "POST /capture/ask" to firstToken,
                "POST /infer/describe-local" to firstToken,
                "POST /sessions/walk/keyframes" to renewedToken,
                "POST /sessions/walk/finalize" to renewedToken,
                "DELETE /sessions/walk" to renewedToken,
            ),
            asked.toList(),
        )
    }

    @Test
    fun aSignInThatEndsDuringAScanStopsItAndSaysSo() {
        signIn.discover()
        assertTrue(uploader.start(ScanServerClient(hub, http).scanAs(signIn.account())))
        offerFrame()
        awaitUpload { it.sent == 1 }

        // Revocation on another device must stop the next frame here, even if this server accepts anonymous uploads.
        val before = asked.toList()
        ended = true
        wall += 3_590_000
        offerFrame()
        val stopped = awaitUpload { it.failed == 1 }
        assertEquals(KeyframeUploader.State.FAILED, stopped.state)
        assertTrue(stopped.signInRequired)
        assertEquals(ScanServerClient.ACCOUNT_CHANGED_MESSAGE, stopped.lastError)
        assertEquals(1, stopped.sent)
        assertEquals("no anonymous upload", before, asked.toList())
        assertFalse(signIn.signedIn())
    }
}
