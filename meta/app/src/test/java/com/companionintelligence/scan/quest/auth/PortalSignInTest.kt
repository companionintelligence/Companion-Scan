package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.HttpsTestServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** The Portal sign-in kept in memory, as the tests keep it (the app keeps it sealed in AppSettings). */
class MemoryPortalStore : PortalStore {
    override var portalAccount: PortalAccount? = null
    override var foundServers: FoundServers? = null
}

/**
 * A kept sign-in the Keystore cannot open at first, as AppSettings reads one after an Unavailable open: nothing, until
 * [opens] (the Keystore answers again), then what is kept.
 */
class LateStore(var kept: PortalAccount?) : PortalStore {
    var opens = false
    override var portalAccount: PortalAccount?
        get() = kept.takeIf { opens }
        set(value) {
            kept = value
        }
    override var foundServers: FoundServers? = null
}

/** A JWT with [claims] and a stand-in signature: the app reads the claims and never checks the signature. */
internal fun jwt(claims: String): String {
    val enc = Base64.getUrlEncoder().withoutPadding()
    return enc.encodeToString("""{"alg":"EdDSA","typ":"JWT"}""".toByteArray()) + "." + enc.encodeToString(claims.toByteArray()) + ".c2lnbmF0dXJl"
}

/**
 * The CI Portal device grant against a stand-in Portal speaking its routes at cd18f6b2 and the portal package's /me/apps:
 * each state the page shows, the polls and their timing, the tokens, their renewal, sign-out and discovery, and the Scan
 * server found asked for GET /health, with the token of the sign-in it was listed for, before it is used. The same test
 * server stands in for the Portal and the Scan servers (under their own paths). Polls run on the caller's thread here (a
 * direct executor), and both clocks are set by hand.
 */
class PortalSignInTest {
    private val https = HttpsTestServer()
    private val store = MemoryPortalStore()
    private var now = 5_000_000L
    private var wall = 1_800_000_000_000L
    private val logs = mutableListOf<String>()
    private val portalUrl = https.server.url("/")

    /** Made on first use, so a test can keep a sign-in in [store] first, as a launch finds it. */
    private val signIn by lazy { portalSignIn(store) }

    private fun portalSignIn(
        kept: PortalStore,
        io: Executor = Executor { it.run() },
        probes: Executor = io,
        scanBusy: () -> Boolean = { false },
    ) = PortalSignIn(
        kept, https.client, portalUrl, "Meta Quest 3", "Android 14 / API-34", io, { now }, { wall }, { logs += it },
        probes = probes, scanBusy = scanBusy,
    )

    /** Ana's sign-in, kept for [portal] (this Portal's origin unless said). */
    private fun anasAccount(portal: String = PortalSignIn.originOf(portalUrl)) =
        PortalAccount(portal, jwt("""{"email":"ana@example.org"}"""), "refresh-1", wall + 3_600_000, "ana@example.org", null, null)

    @After
    fun tearDown() = https.close()

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun body(request: RecordedRequest) = Json.parseToJsonElement(request.body.readUtf8()) as JsonObject

    private fun field(json: JsonObject, key: String) = json[key]!!.jsonPrimitive.content

    private fun codeReply(interval: String? = "5") = json(
        200,
        """{"device_code":"dc-1","user_code":"WDJBMJHT","verification_uri":"https://portal.example.org/device",""" +
            """"verification_uri_complete":"https://portal.example.org/device?user_code=WDJBMJHT","expires_in":300""" +
            (interval?.let { ""","interval":$it""" } ?: "") + "}",
    )

    /** A Scan app as the portal package's /me/apps lists it; [reach] left out as cd18f6b2 does when null. */
    private fun scanApp(url: String, reach: String?, resource: String? = null) =
        """{"slug":"ci-web-xr-scan","url":"$url","deviceName":"Kitchen Hub","deviceSlug":"kitchen"""" +
            (resource?.let { ""","resource":"$it"""" } ?: "") + (reach?.let { ""","reach":"$it"""" } ?: "") + "}"

    private fun healthy() = json(200, """{"status":"ok","version":"test"}""")

    private fun tokens(access: String, refresh: String = "refresh-2") =
        json(200, """{"access_token":"$access","token_type":"Bearer","expires_in":3600,"refresh_token":"$refresh"}""")

    /** Answers the requests by [reply] on the server's threads, noting each path and whether it carried a token. */
    private fun answer(reply: (String) -> MockResponse): MutableList<Pair<String, Boolean>> {
        val asked = CopyOnWriteArrayList<Pair<String, Boolean>>()
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                asked += path to (request.getHeader("Authorization") != null)
                return reply(path)
            }
        }
        return asked
    }

    /** As [answer], answering by the token a request carried too (null for none), and noting that token. */
    private fun answerByToken(reply: (path: String, token: String?) -> MockResponse): List<Pair<String, String?>> {
        val asked = CopyOnWriteArrayList<Pair<String, String?>>()
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                val token = request.getHeader("Authorization")?.removePrefix("Bearer ")
                asked += path to token
                return reply(path, token)
            }
        }
        return asked
    }

    /** The Portal's two lists: [scan] as the account's one Scan server, and no Memory. Null for any other [path]. */
    private fun lists(path: String, scan: String): MockResponse? = when (path) {
        "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> json(200, """{"apps":[${scanApp(scan, "public")}]}""")
        "/api/users/me/apps?slug=ci-memory&include=self-hosted" -> json(200, """{"apps":[]}""")
        else -> null
    }

    /**
     * A Companion Hub's login in front of a healthy Scan server (docs/operations/COMPANION_HUB.md): it lets only [takes]
     * through, sends a request without a token to its sign-in page, and answers any other token 401 with no body.
     */
    private fun hubLogin(token: String?, takes: String): MockResponse = when (token) {
        takes -> healthy()
        null -> MockResponse().setResponseCode(302).setHeader("Location", "/login")
        else -> MockResponse().setResponseCode(401)
    }

    private fun pending() = json(400, """{"error":"authorization_pending"}""")

    private fun showCode() {
        https.server.enqueue(codeReply())
        signIn.begin()
        https.server.takeRequest()
    }

    private fun keepSignIn(expiresInMs: Long, refresh: String? = "refresh-1") {
        store.portalAccount = PortalAccount(
            PortalSignIn.originOf(portalUrl),
            jwt("""{"email":"ana@example.org"}"""),
            refresh,
            wall + expiresInMs,
            "ana@example.org",
            null,
            null,
        )
    }

    @Test
    fun aCodeIsShownWithItsAddressAndTheTimeLeft() {
        https.server.enqueue(codeReply())
        signIn.begin()
        val v = signIn.view()
        assertEquals(PortalSignIn.State.SHOWING_CODE, v.state)
        assertEquals("WDJBMJHT", v.userCode)
        assertEquals("WDJB-MJHT", PortalSignIn.groupCode(v.userCode))
        assertEquals("https://portal.example.org/device", v.verificationUri)
        assertEquals("https://portal.example.org/device?user_code=WDJBMJHT", v.verificationUriComplete)
        assertEquals(300, v.secondsLeft)
        assertEquals("Approve this code on your phone.", v.message)
        val request = https.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/auth/device/code", request.path)
        val sent = body(request)
        assertEquals("companion-unity-scan", field(sent, "client_id"))
        assertEquals("openid profile email", field(sent, "scope"))
        assertEquals("Meta Quest 3", field(sent, "device_name"))
        assertEquals("Android 14 / API-34", field(sent, "device_platform"))
        now += 61_000
        assertEquals(239, signIn.view().secondsLeft)
        // The page opened again keeps the code shown.
        signIn.begin()
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun pendingPollsAtTheServersInterval() {
        showCode()
        signIn.tick()
        assertEquals("not before the interval", 1, https.server.requestCount)
        now += 5_000
        https.server.enqueue(pending())
        signIn.tick()
        val poll = https.server.takeRequest()
        assertEquals("/api/auth/device/token", poll.path)
        val sent = body(poll)
        assertEquals("urn:ietf:params:oauth:grant-type:device_code", field(sent, "grant_type"))
        assertEquals("dc-1", field(sent, "device_code"))
        assertEquals("companion-unity-scan", field(sent, "client_id"))
        assertEquals(PortalSignIn.State.SHOWING_CODE, signIn.view().state)
        signIn.tick()
        assertEquals("the next poll waits its interval", 2, https.server.requestCount)
        now += 5_000
        https.server.enqueue(pending())
        signIn.tick()
        assertEquals(3, https.server.requestCount)
    }

    @Test
    fun slowDownAddsFiveSeconds() {
        showCode()
        now += 5_000
        https.server.enqueue(json(400, """{"error":"slow_down"}"""))
        signIn.tick()
        assertEquals(10, signIn.view().intervalSeconds)
        now += 5_000
        signIn.tick()
        assertEquals("waits the longer interval", 2, https.server.requestCount)
        now += 5_000
        https.server.enqueue(pending())
        signIn.tick()
        assertEquals(3, https.server.requestCount)
    }

    @Test
    fun theCodeExpiresByTheReplyOrByTheClock() {
        showCode()
        now += 5_000
        https.server.enqueue(json(400, """{"error":"expired_token"}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.EXPIRED, signIn.view().state)
        assertEquals("The code expired. Get a new code to try again.", signIn.view().message)
        assertNull(signIn.view().userCode)

        https.server.enqueue(codeReply())
        signIn.newCode()
        assertEquals(PortalSignIn.State.SHOWING_CODE, signIn.view().state)
        val asked = https.server.requestCount
        now += 300_000
        signIn.tick()
        assertEquals(PortalSignIn.State.EXPIRED, signIn.view().state)
        assertEquals("no poll once the code ran out", asked, https.server.requestCount)
    }

    @Test
    fun aDeclinedSignInSaysSoAndStopsPolling() {
        showCode()
        now += 5_000
        https.server.enqueue(json(400, """{"error":"access_denied"}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.DENIED, signIn.view().state)
        assertEquals("The sign-in was declined. Get a new code to try again.", signIn.view().message)
        now += 5_000
        signIn.tick()
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun cancelStopsThePolls() {
        showCode()
        signIn.cancel()
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        now += 5_000
        signIn.tick()
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun anApprovedCodeKeepsTheTokensAndFindsTheScanServer() {
        showCode()
        now += 5_000
        val access = jwt("""{"email":"ana@example.org","name":"Ana","aud":["companion-unity-scan","urn:ci:device:kitchen"]}""")
        https.server.enqueue(
            json(200, """{"access_token":"$access","token_type":"Bearer","expires_in":3600,"refresh_token":"refresh-1","scope":"openid profile email"}"""),
        )
        // The stand-in Scan server is the test server itself; the others are left out before any is asked: plain http, and
        // a server on another appliance than the one approved.
        val scan = https.server.url("/").toString()
        https.server.enqueue(
            json(
                200,
                """{"apps":[""" +
                    scanApp("http://plain.example.org/", "public", "urn:ci:device:kitchen") + "," +
                    scanApp("https://office.example.org/", "public", "urn:ci:device:office") + "," +
                    scanApp(scan, "public", "urn:ci:device:kitchen") + "]}",
            ),
        )
        https.server.enqueue(
            json(
                200,
                """{"apps":[{"slug":"ci-memory","url":"https://memory.example.org","deviceName":"Kitchen Hub","deviceSlug":"kitchen",""" +
                    """"resource":"urn:ci:device:kitchen","source":"self-hosted"}]}""",
            ),
        )
        https.server.enqueue(healthy())
        signIn.tick()
        val v = signIn.view()
        assertEquals(PortalSignIn.State.SIGNED_IN, v.state)
        val account = store.portalAccount!!
        assertEquals("ana@example.org", account.email)
        assertEquals("Ana", account.name)
        assertEquals("refresh-1", account.refreshToken)
        assertEquals(wall + 3_600_000, account.expiresAtMs)
        assertEquals("urn:ci:device:kitchen", account.audience)
        assertEquals(PortalSignIn.originOf(portalUrl), account.portal)

        https.server.takeRequest()
        val scanList = https.server.takeRequest()
        assertEquals("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", scanList.path)
        assertEquals("Bearer $access", scanList.getHeader("Authorization"))
        assertEquals("/api/users/me/apps?slug=ci-memory&include=self-hosted", https.server.takeRequest().path)
        val probe = https.server.takeRequest()
        assertEquals("GET /health", "${probe.method} ${probe.path}")
        assertEquals("with the token of the sign-in the Portal listed it for", "Bearer $access", probe.getHeader("Authorization"))
        assertEquals("nothing else was asked", 5, https.server.requestCount)
        assertEquals("the https one on the appliance approved", scan, v.found!!.scan!!.url)
        assertEquals(scan, signIn.foundScanServer())
        assertEquals(scan, v.scanServer)
        assertNull(v.scanServerProblem)
        assertEquals("https://memory.example.org/", store.foundServers!!.memory!!.url)
        assertTrue("no token or device code in the log", logs.none { access in it || "refresh-1" in it || "dc-1" in it })
        assertFalse("nor in what may be logged", account.toString().contains(access))
    }

    @Test
    fun aTokenNearItsEndIsRenewedFirstAndTheRefreshTokenRotates() {
        keepSignIn(expiresInMs = 30_000)
        val fresh = jwt("""{"email":"ana@example.org","aud":"companion-unity-scan"}""")
        https.server.enqueue(json(200, """{"access_token":"$fresh","token_type":"Bearer","expires_in":3600,"refresh_token":"refresh-2"}"""))
        assertEquals(fresh, signIn.accessToken())
        val request = https.server.takeRequest()
        assertEquals("/api/auth/oauth2/token", request.path)
        assertEquals("grant_type=refresh_token&refresh_token=refresh-1&client_id=companion-unity-scan", request.body.readUtf8())
        assertEquals("refresh-2", store.portalAccount!!.refreshToken)
        assertEquals("ana@example.org", store.portalAccount!!.email)
        assertEquals("fresh now: not renewed again", fresh, signIn.accessToken())
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun aRefusedRefreshTokenEndsTheSignIn() {
        keepSignIn(expiresInMs = 30_000)
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        https.server.enqueue(json(401, """{"error":"invalid_grant"}"""))
        assertNull(signIn.accessToken())
        assertNull(store.portalAccount)
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        assertEquals(PortalSignIn.SESSION_ENDED, signIn.view().message)
    }

    @Test
    fun aRenewalThatCannotReachThePortalKeepsBothTokens() {
        keepSignIn(expiresInMs = 30_000)
        val kept = store.portalAccount!!
        https.server.enqueue(json(503, """{"error":"server_error"}"""))
        assertEquals("still good for 30 s", kept.accessToken, signIn.accessToken())
        assertEquals(kept, store.portalAccount)
        assertTrue(signIn.view().renewalProblem!!.startsWith("Couldn't reach the CI Portal"))
        assertEquals("not asked again within ten seconds", kept.accessToken, signIn.accessToken())
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun onlyASignInThatIsKeptAndCanBeRenewedAwaitsItsRenewal() {
        keepSignIn(expiresInMs = 3_600_000)
        assertFalse(signIn.awaitsRenewal())
        wall += 3_600_000
        https.server.enqueue(json(503, """{"error":"server_error"}"""))
        assertNull("it has run out", signIn.accessToken())
        assertTrue(signIn.awaitsRenewal())
        now += 60_000
        wall += 60_000
        https.server.enqueue(json(401, """{"error":"invalid_grant"}"""))
        assertNull(signIn.accessToken())
        assertFalse("the Portal ended the sign-in", signIn.awaitsRenewal())
        keepSignIn(expiresInMs = -1, refresh = null)
        assertFalse("it cannot be renewed", signIn.awaitsRenewal())
    }

    @Test
    fun aSignInAwaitsItsRenewalWhenAServerRefusedItsTokenWhileThePortalIsAway() {
        // A Scan server keeps the Portal's keys for ten minutes. After that it answers 401 to a token that is still good.
        keepSignIn(expiresInMs = 1_800_000)
        val first = store.portalAccount!!.accessToken
        https.server.enqueue(json(503, """{"error":"server_error"}"""))
        assertFalse(signIn.renewAfterUnauthorized(first))
        assertTrue(signIn.awaitsRenewal())
        assertFalse("the wait before the next try", signIn.renewAfterUnauthorized(first))
        assertTrue(signIn.awaitsRenewal())
        assertEquals(1, https.server.requestCount)
        now += 60_000
        wall += 60_000
        val fresh = jwt("""{"email":"ana@example.org","n":2}""")
        https.server.enqueue(json(200, """{"access_token":"$fresh","expires_in":3600,"refresh_token":"refresh-2"}"""))
        assertTrue(signIn.renewAfterUnauthorized(first))
        assertFalse(signIn.awaitsRenewal())
    }

    @Test
    fun aRefusedTokenIsRenewedOnce() {
        keepSignIn(expiresInMs = 3_600_000)
        val first = store.portalAccount!!.accessToken
        val fresh = jwt("""{"email":"ana@example.org","n":2}""")
        https.server.enqueue(json(200, """{"access_token":"$fresh","expires_in":3600,"refresh_token":"refresh-2"}"""))
        assertTrue(signIn.renewAfterUnauthorized(first))
        assertEquals(fresh, signIn.accessToken())
        // Another request refused with the old token: renewed already, so nothing is asked.
        assertTrue(signIn.renewAfterUnauthorized(first))
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun signingOutForgetsAtOnceThenRevokes() {
        keepSignIn(expiresInMs = 3_600_000)
        store.foundServers = FoundServers(FoundApp("https://scan.example.org:5173/", "Kitchen Hub", null, null), null, 0)
        https.server.enqueue(MockResponse().setResponseCode(200))
        signIn.signOut()
        assertNull(store.portalAccount)
        assertNull(store.foundServers)
        assertNull(signIn.foundScanServer())
        assertEquals(PortalSignIn.SIGNED_OUT, signIn.view().message)
        val revoke = https.server.takeRequest()
        assertEquals("/api/auth/oauth2/revoke", revoke.path)
        assertEquals("token=refresh-1&token_type_hint=refresh_token&client_id=companion-unity-scan", revoke.body.readUtf8())
    }

    @Test
    fun aPortalWithoutRevocationIsFine() {
        // cd18f6b2 has no revocation route: a 404, and the refresh token lapses on its own.
        https.server.enqueue(json(404, """{"error":"not_found"}"""))
        assertEquals(PortalSignIn.Revoked.NO_ROUTE, signIn.revoke("refresh-1"))
        https.server.enqueue(json(500, "{}"))
        assertEquals(PortalSignIn.Revoked.FAILED, signIn.revoke("refresh-1"))
        https.server.enqueue(MockResponse().setResponseCode(200))
        assertEquals(PortalSignIn.Revoked.REVOKED, signIn.revoke("refresh-1"))
    }

    @Test
    fun tooManyCodeRequestsWaitForRetryAfter() {
        https.server.enqueue(json(429, """{"error":"too_many_requests"}""").setHeader("Retry-After", "30"))
        signIn.begin()
        val v = signIn.view()
        assertEquals(PortalSignIn.State.FAILED, v.state)
        assertEquals("Too many sign-in attempts. Try again in 30 s.", v.message)
        assertFalse(v.canAskForCode)
        signIn.newCode()
        signIn.begin()
        assertEquals("nothing asked before the wait is over", 1, https.server.requestCount)
        now += 30_000
        assertTrue(signIn.view().canAskForCode)
        https.server.enqueue(codeReply())
        signIn.newCode()
        assertEquals(PortalSignIn.State.SHOWING_CODE, signIn.view().state)
    }

    @Test
    fun aSignInAddressThatIsNotHttpsIsNotShown() {
        https.server.enqueue(
            json(200, """{"device_code":"dc-1","user_code":"WDJBMJHT","verification_uri":"http://portal.example.org/device","expires_in":300,"interval":5}"""),
        )
        signIn.begin()
        assertEquals(PortalSignIn.State.FAILED, signIn.view().state)
        assertNull(signIn.view().userCode)
    }

    @Test
    fun discoveryPicksAReachableServerOnTheApprovedAppliance() {
        val kitchen = "urn:ci:device:kitchen"
        fun app(url: String, resource: String? = kitchen, reach: String? = null) = FoundApp(url, "Hub", resource, reach)
        fun pick(vararg apps: FoundApp, audience: String? = kitchen) = PortalSignIn.pick(apps.toList(), audience)?.url
        assertEquals("the appliance the token is for", "https://b.example.org/", pick(app("https://a.example.org/", "urn:ci:device:office"), app("https://b.example.org/")))
        assertEquals("public first", "https://pub.example.org/", pick(app("https://vpn.example.org/", reach = "tailnet"), app("https://pub.example.org/", reach = "public")))
        assertEquals("tailnet before an entry that does not say", "https://vpn.example.org/", pick(app("https://plain.example.org/"), app("https://vpn.example.org/", reach = "tailnet")))
        assertEquals("an entry that does not say, last", "https://plain.example.org/", pick(app("https://plain.example.org/")))
        assertNull("never a reach the portal package does not send", pick(app("https://odd.example.org/", reach = "lan"), app("https://vpn.example.org/", reach = "private-vpn")))
        assertNull("never this-machine", pick(app("https://local.example.org/", reach = "this-machine")))
        assertEquals(
            "the order they are asked in",
            listOf("https://pub.example.org/", "https://vpn.example.org/", "https://plain.example.org/", "https://plain2.example.org/"),
            PortalSignIn.candidates(
                listOf(
                    app("https://plain.example.org/"),
                    app("https://local.example.org/", reach = "this-machine"),
                    app("https://vpn.example.org/", reach = "tailnet"),
                    app("https://plain2.example.org/"),
                    app("https://pub.example.org/", reach = "public"),
                ),
                kitchen,
            ).map { it.url },
        )
        assertEquals("a token for no appliance takes any", "https://a.example.org/", pick(app("https://a.example.org/", "urn:ci:device:office"), audience = null))
        assertNull(pick())
    }

    @Test
    fun theServersPollIntervalIsTheOneUsed() {
        https.server.enqueue(codeReply(interval = "7"))
        signIn.begin()
        assertEquals(7, signIn.view().intervalSeconds)
        now += 5_000
        signIn.tick()
        assertEquals("not at the default 5 s", 1, https.server.requestCount)
        now += 2_000
        https.server.enqueue(pending())
        signIn.tick()
        assertEquals(2, https.server.requestCount)

        // Within bounds: a fraction rounds up, never under a second, and an hour at most.
        for ((sent, used) in listOf("0.4" to 1, "2.5" to 3, "0" to 1, "99999" to 3600)) {
            https.server.enqueue(codeReply(interval = sent))
            signIn.newCode()
            assertEquals(sent, used, signIn.view().intervalSeconds)
        }
        https.server.enqueue(codeReply(interval = null))
        signIn.newCode()
        assertEquals("none sent: RFC 8628's 5 s", 5, signIn.view().intervalSeconds)
    }

    @Test
    fun aCodeThePortalNoLongerTakesEndsThePolls() {
        showCode()
        now += 5_000
        https.server.enqueue(json(400, """{"error":"invalid_grant"}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.FAILED, signIn.view().state)
        assertEquals("The CI Portal no longer takes this code. Get a new code to try again.", signIn.view().message)
        assertNull(signIn.view().userCode)
        now += 60_000
        signIn.tick()
        assertEquals("no poll after it", 2, https.server.requestCount)
    }

    @Test
    fun aPollAnsweredTooManyWaitsForRetryAfter() {
        showCode()
        now += 5_000
        https.server.enqueue(json(429, """{"error":"too_many_requests"}""").setHeader("Retry-After", "30"))
        signIn.tick()
        assertEquals("the code is still shown", PortalSignIn.State.SHOWING_CODE, signIn.view().state)
        now += 29_999
        signIn.tick()
        assertEquals("not before Retry-After", 2, https.server.requestCount)
        now += 1
        https.server.enqueue(pending())
        signIn.tick()
        assertEquals(3, https.server.requestCount)
    }

    @Test
    fun whileAScanRunsTheCodeIsStillPolledAndStillRunsOut() {
        showCode()
        now += 5_000
        https.server.enqueue(pending())
        signIn.tick(hold = true)
        assertEquals("polled while a scan runs or is saved, so an approval is not lost to the expiry", 2, https.server.requestCount)
        assertEquals(PortalSignIn.State.SHOWING_CODE, signIn.view().state)
        now += 300_000
        signIn.tick(hold = true)
        assertEquals(PortalSignIn.State.EXPIRED, signIn.view().state)
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun aCodeApprovedWhileAScanRunsSignsInOnceItIsSaved() {
        showCode()
        now += 5_000
        // Approved on the phone during the scan: the poll collects it, and the sign-in waits in memory.
        https.server.enqueue(tokens(jwt("""{"email":"ana@example.org"}"""), refresh = "refresh-1"))
        signIn.tick(hold = true)
        val approved = signIn.view()
        assertEquals(PortalSignIn.State.APPROVED, approved.state)
        assertEquals(PortalSignIn.APPROVED_WAITS, approved.message)
        assertNull("not kept, so nothing is sent as it", store.portalAccount)
        assertNull(approved.account)
        assertEquals("the code and one poll; no lists", 2, https.server.requestCount)
        // A scan that outlasts the code: the approval was collected in time, so it stands.
        now += 600_000
        signIn.tick(hold = true)
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        assertEquals(2, https.server.requestCount)
        // Saved: the first tick without hold keeps it and looks for its servers.
        https.server.enqueue(json(200, """{"apps":[]}"""))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("ana@example.org", store.portalAccount!!.email)
        assertEquals("then the two lists", 4, https.server.requestCount)
        assertTrue("no token in the log", logs.none { "refresh-1" in it })
    }

    @Test
    fun aPollThatComesBackAfterAScanBeganHoldsItsApproval() {
        val busy = AtomicBoolean(false)
        val signIn = portalSignIn(store, scanBusy = { busy.get() })
        answer { path ->
            when (path) {
                PortalSignIn.CODE_PATH -> codeReply()
                PortalSignIn.TOKEN_PATH -> {
                    // Start pressed while the poll was out, between two ticks.
                    busy.set(true)
                    tokens(jwt("""{"email":"ana@example.org"}"""), refresh = "refresh-1")
                }
                else -> json(200, """{"apps":[]}""")
            }
        }
        signIn.begin()
        now += 5_000
        signIn.tick()
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        assertNull(store.portalAccount)
        busy.set(false)
        signIn.tick()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("ana@example.org", store.portalAccount!!.email)
    }

    @Test
    fun anApprovalHeldForAScanIsDroppedByANewCode() {
        showCode()
        now += 5_000
        https.server.enqueue(tokens(jwt("""{"email":"ana@example.org"}"""), refresh = "refresh-1"))
        signIn.tick(hold = true)
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        https.server.enqueue(codeReply())
        signIn.newCode()
        signIn.tick()
        assertEquals(PortalSignIn.State.SHOWING_CODE, signIn.view().state)
        assertNull("the held approval is not kept later", store.portalAccount)
    }

    @Test
    fun anApprovedCodeTheHeadsetCannotKeepSaysSo() {
        val unkept = object : PortalStore {
            override var portalAccount: PortalAccount?
                get() = null
                set(value) {}
            override var foundServers: FoundServers? = null
        }
        val signIn = portalSignIn(unkept)
        https.server.enqueue(codeReply())
        signIn.begin()
        now += 5_000
        https.server.enqueue(tokens(jwt("""{"email":"ana@example.org"}"""), refresh = "refresh-1"))
        signIn.tick()
        val v = signIn.view()
        assertEquals(PortalSignIn.State.FAILED, v.state)
        assertEquals("Couldn't keep the sign-in on this headset (Android Keystore). Get a new code to try again.", v.message)
        assertEquals("nothing is looked for without a sign-in", 2, https.server.requestCount)
    }

    @Test
    fun callersThatNeedARenewalAtOnceSendTheRefreshTokenOnce() {
        keepSignIn(expiresInMs = 30_000)
        val first = store.portalAccount!!.accessToken
        val fresh = jwt("""{"email":"ana@example.org","n":3}""")
        val asked = CountDownLatch(1)
        val answer = CountDownLatch(1)
        val renewals = AtomicInteger()
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                renewals.incrementAndGet()
                asked.countDown()
                answer.await(10, TimeUnit.SECONDS)
                return tokens(fresh)
            }
        }
        val results = arrayOfNulls<Any>(3)
        val renewing = Thread { results[0] = signIn.accessToken() }.apply { start() }
        try {
            assertTrue(asked.await(10, TimeUnit.SECONDS))
            // While the renewal is out: another caller wants a token, and a request sent with the old one came back 401.
            val wanting = Thread { results[1] = signIn.accessToken() }.apply { start() }
            val refused = Thread { results[2] = signIn.renewAfterUnauthorized(first) }.apply { start() }
            awaitBlocked(wanting)
            awaitBlocked(refused)
            answer.countDown()
            for (t in listOf(renewing, wanting, refused)) t.join(10_000)
        } finally {
            answer.countDown()
        }
        assertEquals("one renewal: a refresh token sent twice ends the sign-in", 1, renewals.get())
        assertEquals(fresh, results[0])
        assertEquals("the caller who waited gets the renewed token", fresh, results[1])
        assertEquals("the refused request is sent again, with the renewed token", true, results[2])
        assertEquals("refresh-2", store.portalAccount!!.refreshToken)
    }

    @Test
    fun anAppsListRefusedOnceIsAskedAgainWithARenewedToken() {
        keepSignIn(expiresInMs = 3_600_000)
        val first = store.portalAccount!!.accessToken
        val fresh = jwt("""{"email":"ana@example.org","n":4}""")
        https.server.enqueue(json(401, """{"error":"invalid_token"}"""))
        https.server.enqueue(tokens(fresh))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        val found = signIn.discover()!!

        val refused = https.server.takeRequest()
        assertEquals("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", refused.path)
        assertEquals("Bearer $first", refused.getHeader("Authorization"))
        assertEquals("/api/auth/oauth2/token", https.server.takeRequest().path)
        val again = https.server.takeRequest()
        assertEquals(refused.path, again.path)
        assertEquals("Bearer $fresh", again.getHeader("Authorization"))
        assertEquals("Bearer $fresh", https.server.takeRequest().getHeader("Authorization"))
        assertEquals(4, https.server.requestCount)
        assertNull("the account lists no Scan server", found.scan)
        assertNull(signIn.view().discoveryProblem)
        assertNull(signIn.foundScanServer())
    }

    @Test
    fun anAppsListThatFailsKeepsWhatWasFoundAndSaysWhy() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val kept = FoundServers(FoundApp(scan, "Kitchen Hub", null, "public"), FoundApp("https://memory.example.org/", "Kitchen Hub", null, "public"), 42L)
        store.foundServers = kept
        https.server.enqueue(json(500, """{"error":"internal"}"""))
        https.server.enqueue(json(500, """{"error":"internal"}"""))
        https.server.enqueue(healthy())
        assertEquals(kept, signIn.discover())
        assertEquals("what was found is kept", kept, store.foundServers)
        assertEquals("Couldn't ask the CI Portal for your servers (HTTP 500: internal).", signIn.view().discoveryProblem)
        https.server.takeRequest()
        https.server.takeRequest()
        val probe = https.server.takeRequest()
        assertEquals("the server kept from before is asked", "/scan/health", probe.path)
        assertEquals("Bearer ${store.portalAccount!!.accessToken}", probe.getHeader("Authorization"))
        assertEquals(scan, signIn.foundScanServer())
    }

    @Test
    fun theReachThePortalListsDecidesWhichServersAreAskedAndInWhatOrder() {
        keepSignIn(expiresInMs = 3_600_000)
        fun at(path: String) = https.server.url(path).toString()
        val asked = answer { path ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> json(
                    200,
                    """{"apps":[""" + listOf(
                        scanApp(at("/own/"), "this-machine"),
                        scanApp(at("/lan/"), "lan"),
                        scanApp(at("/plain/"), null),
                        scanApp(at("/vpn/"), "tailnet"),
                        scanApp(at("/pub/"), "public"),
                    ).joinToString(",") + "]}",
                )
                "/api/users/me/apps?slug=ci-memory&include=self-hosted" -> json(200, """{"apps":[]}""")
                // The public and tailnet addresses do not answer from here; every other server would.
                "/pub/health" -> MockResponse().setResponseCode(502)
                "/vpn/health" -> json(200, """{"status":"starting"}""")
                else -> if (path.endsWith("/health")) healthy() else MockResponse().setResponseCode(404)
            }
        }
        val found = signIn.discover()!!
        val probes = asked.filter { it.first.endsWith("/health") }
        assertEquals("public, tailnet, then one that does not say; never this-machine or a reach not known", listOf("/pub/health", "/vpn/health", "/plain/health"), probes.map { it.first })
        assertTrue("each with the token", probes.all { it.second })
        assertEquals(at("/plain/"), signIn.foundScanServer())
        assertEquals(at("/plain/"), found.scan!!.url)
        assertEquals(at("/plain/"), signIn.view().scanServer)
    }

    @Test
    fun aScanServerThatDoesNotAnswerIsNotUsedAndIsAskedAgain() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val answers = AtomicBoolean(false)
        val probes = AtomicInteger()
        answer { path ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> json(200, """{"apps":[${scanApp(scan, "public")}]}""")
                "/api/users/me/apps?slug=ci-memory&include=self-hosted" -> json(200, """{"apps":[]}""")
                "/scan/health" -> {
                    probes.incrementAndGet()
                    if (answers.get()) healthy() else MockResponse().setResponseCode(502)
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        signIn.discover()
        val v = signIn.view()
        assertNull("not used before it answers", signIn.foundScanServer())
        assertNull(v.scanServer)
        assertEquals("but listed", scan, v.found!!.scan!!.url)
        assertTrue(v.scanServerProblem!!, v.scanServerProblem!!.startsWith("Your Scan server at localhost:${https.server.port} does not answer from this headset."))
        assertEquals(1, v.discoveries)

        now += PortalSignIn.REPROBE_MS - 1
        signIn.tick()
        assertEquals("not asked again within 30 s", 1, probes.get())
        answers.set(true)
        now += 1
        signIn.tick(hold = true)
        assertEquals("nor while a scan runs or is saved", 1, probes.get())
        signIn.tick()
        assertEquals(2, probes.get())
        assertEquals(scan, signIn.foundScanServer())
        assertEquals(scan, signIn.view().scanServer)
        assertNull(signIn.view().scanServerProblem)
        assertEquals("the deletes waiting are asked again", 2, signIn.view().discoveries)
        now += PortalSignIn.REPROBE_MS
        signIn.tick()
        assertEquals("not asked again once it answered", 2, probes.get())
    }

    @Test
    fun theReprobesRunOnTheirOwnExecutorNotTheSignInsOne() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val down = AtomicBoolean(true)
        val probes = AtomicInteger()
        answer { path ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> json(200, """{"apps":[${scanApp(scan, "public")}]}""")
                "/api/users/me/apps?slug=ci-memory&include=self-hosted" -> json(200, """{"apps":[]}""")
                "/scan/health" -> {
                    probes.incrementAndGet()
                    if (down.get()) MockResponse().setResponseCode(502) else healthy()
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        val onIo = AtomicInteger()
        val queued = mutableListOf<Runnable>()
        val signIn = portalSignIn(
            store,
            io = Executor {
                onIo.incrementAndGet()
                it.run()
            },
            probes = Executor { queued += it },
        )
        // The discovery asks once, with the lists; the server does not answer yet.
        signIn.discover()
        assertEquals(1, probes.get())
        down.set(false)
        now += PortalSignIn.REPROBE_MS
        signIn.tick()
        assertEquals("the re-ask is queued on its own executor", 1, queued.size)
        assertEquals("and nothing on the sign-in's", 0, onIo.get())
        assertEquals("not asked until that executor runs it", 1, probes.get())
        queued.single().run()
        assertEquals(2, probes.get())
        assertEquals(scan, signIn.foundScanServer())
    }

    // ── A login in front of the Scan server, and whose token may go with GET /health ────────────────────────

    @Test
    fun aServerBehindAHubsLoginIsFoundWithTheSignInsToken() {
        keepSignIn(expiresInMs = 3_600_000)
        val token = store.portalAccount!!.accessToken
        val scan = https.server.url("/scan/").toString()
        val asked = answerByToken { path, sent ->
            lists(path, scan) ?: if (path == "/scan/health") hubLogin(sent, takes = token) else MockResponse().setResponseCode(404)
        }
        signIn.discover()
        assertEquals(scan, signIn.foundScanServer())
        assertNull(signIn.view().scanServerProblem)
        assertEquals("asked once, with the token", listOf("/scan/health" to token), asked.drop(2))
    }

    @Test
    fun aLoginThatTurnsTheTokenAwayIsNoAnswerAndItsRedirectIsNotFollowed() {
        keepSignIn(expiresInMs = 3_600_000)
        val kept = store.portalAccount
        val scan = https.server.url("/scan/").toString()
        // A Hub from before v0.3.20 redirects a request with the token too; one the token is not addressed to answers 401.
        for (status in listOf(302, 401, 403)) {
            val asked = answerByToken { path, _ ->
                lists(path, scan) ?: if (path == "/scan/health") {
                    MockResponse().setResponseCode(status).setHeader("Location", "/login")
                } else {
                    // The page the redirect leads to would pass for an answer.
                    healthy()
                }
            }
            signIn.discover()
            assertNull("$status", signIn.foundScanServer())
            assertEquals("$status: asked once, and no redirect followed", listOf("/scan/health"), asked.drop(2).map { it.first })
            assertEquals("$status: it says nothing about the sign-in", kept, store.portalAccount)
        }
    }

    @Test
    fun aServerAskedAgainAnHourLaterGetsTheTokenRenewedFirst() {
        keepSignIn(expiresInMs = 3_600_000)
        val first = store.portalAccount!!.accessToken
        val fresh = jwt("""{"email":"ana@example.org","n":5}""")
        val scan = https.server.url("/scan/").toString()
        val asked = answerByToken { path, sent ->
            lists(path, scan) ?: when (path) {
                PortalSignIn.REFRESH_PATH -> tokens(fresh)
                "/scan/health" -> if (sent == first) MockResponse().setResponseCode(502) else hubLogin(sent, takes = fresh)
                else -> MockResponse().setResponseCode(404)
            }
        }
        signIn.discover()
        assertNull("down at first", signIn.foundScanServer())
        // Under a minute left on the first token.
        wall += 3_550_000
        now += 3_550_000
        signIn.tick()
        assertEquals(
            "renewed, then asked with the new token",
            listOf("/scan/health" to first, PortalSignIn.REFRESH_PATH to null, "/scan/health" to fresh),
            asked.drop(2),
        )
        assertEquals(scan, signIn.foundScanServer())
        assertEquals("refresh-2", store.portalAccount!!.refreshToken)
    }

    @Test
    fun withNoTokenLeftToSendAServerWithNoLoginInFrontStillAnswers() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val up = AtomicBoolean(false)
        val asked = answerByToken { path, _ ->
            lists(path, scan) ?: if (path == "/scan/health" && up.get()) healthy() else MockResponse().setResponseCode(503)
        }
        signIn.discover()
        // The token has run out, and the Portal cannot renew it now.
        up.set(true)
        wall += 3_600_000
        now += PortalSignIn.REPROBE_MS
        signIn.tick()
        assertEquals("/scan/health" to null, asked.last())
        assertEquals(scan, signIn.foundScanServer())
    }

    @Test
    fun aCheckQueuedBeforeASignOutAsksNothingAfterIt() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val asked = answerByToken { path, _ -> lists(path, scan) ?: MockResponse().setResponseCode(502) }
        val queued = mutableListOf<Runnable>()
        val signIn = portalSignIn(store, io = Executor { it.run() }, probes = Executor { queued += it })
        signIn.discover()
        now += PortalSignIn.REPROBE_MS
        signIn.tick()
        signIn.signOut()
        queued.single().run()
        assertEquals("only the discovery's own", 1, asked.count { it.first == "/scan/health" })
    }

    @Test
    fun aSignOutWhileOneServerIsAskedKeepsTheTokenFromTheNext() {
        keepSignIn(expiresInMs = 3_600_000)
        val first = https.server.url("/first/").toString()
        val second = https.server.url("/second/").toString()
        val asked = answerByToken { path, _ ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" ->
                    json(200, """{"apps":[${scanApp(first, "public")},${scanApp(second, "public")}]}""")
                "/first/health" -> {
                    signIn.signOut()
                    MockResponse().setResponseCode(502)
                }
                "/second/health" -> healthy()
                else -> json(200, """{"apps":[]}""")
            }
        }
        assertNull(signIn.discover())
        assertEquals(listOf("/first/health"), asked.map { it.first }.filter { it.endsWith("/health") })
        assertNull(signIn.foundScanServer())
    }

    @Test
    fun theTokenOfAnAccountBeingKeptGoesToNoServerOfTheLastOne() {
        val ana = anasAccount()
        val bob = jwt("""{"email":"bob@example.org"}""")
        val anasServer = https.server.url("/ana/").toString()
        val bobsServer = https.server.url("/bob/").toString()
        val asked = answerByToken { path, sent ->
            lists(path, if (sent == bob) bobsServer else anasServer) ?: when (path) {
                PortalSignIn.CODE_PATH -> codeReply()
                PortalSignIn.TOKEN_PATH -> tokens(bob)
                "/bob/health" -> hubLogin(sent, takes = bob)
                else -> MockResponse().setResponseCode(502)
            }
        }
        lateinit var signIn: PortalSignIn
        val foundWhenKept = mutableListOf<FoundServers?>()
        val keeping = object : PortalStore {
            override var foundServers: FoundServers? = null
            override var portalAccount: PortalAccount? = ana
                set(value) {
                    foundWhenKept += foundServers
                    field = value
                    // The panel's tick comes now, before the sign-in thread goes on, and Ana's server is due to be asked again.
                    now += PortalSignIn.REPROBE_MS
                    signIn.tick()
                }
        }
        signIn = portalSignIn(keeping)
        signIn.discover()
        assertEquals("Ana's server is listed, and does not answer yet", anasServer, keeping.foundServers!!.scan!!.url)
        // Bob approves a code on his phone.
        signIn.newCode()
        now += 5_000
        signIn.tick()
        assertEquals("bob@example.org", signIn.account())
        assertEquals("forgotten before Bob's token is kept", listOf<FoundServers?>(null), foundWhenKept)
        val probes = asked.filter { it.first.endsWith("/health") }
        assertEquals(listOf("/ana/health" to ana.accessToken, "/bob/health" to bob), probes)
        assertEquals(bobsServer, signIn.foundScanServer())
    }

    @Test
    fun aSignInTheKeystoreOpensLateIsSignedInAndItsServersLookedFor() {
        val late = LateStore(anasAccount())
        val signIn = portalSignIn(late)
        val scan = https.server.url("/scan/").toString()
        val asked = answer { path ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> json(200, """{"apps":[${scanApp(scan, "public")}]}""")
                "/api/users/me/apps?slug=ci-memory&include=self-hosted" -> json(200, """{"apps":[]}""")
                "/scan/health" -> healthy()
                else -> MockResponse().setResponseCode(404)
            }
        }
        // The launch's discovery, while the Keystore still fails: nothing to look with.
        assertNull(signIn.discover())
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        assertEquals(1, signIn.view().discoveries)
        assertTrue(asked.isEmpty())
        // The Keystore answers again during a scan: nothing is looked for until it is saved.
        late.opens = true
        signIn.tick(hold = true)
        assertTrue(asked.isEmpty())
        signIn.tick()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("the lists, then the probe, each with its token", listOf(true, true, true), asked.map { it.second })
        assertEquals(scan, signIn.foundScanServer())
        assertEquals("the deletes waiting go again", 2, signIn.view().discoveries)
        signIn.tick()
        assertEquals("looked for once", 3, asked.size)
    }

    @Test
    fun aSignInForAnotherPortalThatOpensLateIsDroppedWithoutSendingItsTokens() {
        val late = LateStore(anasAccount(portal = "https://other-portal.example.org"))
        late.foundServers = FoundServers(FoundApp(https.server.url("/").toString(), "Kitchen Hub", null, "public"), null, 0)
        val signIn = portalSignIn(late)
        late.opens = true
        // Before a tick has seen it, nothing uses it.
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        assertNull(signIn.view().account)
        assertNull(signIn.accessToken())
        assertFalse(signIn.renewAfterUnauthorized(late.kept!!.accessToken))
        assertNull(signIn.discover())
        assertNull(signIn.foundScanServer())
        assertNull(signIn.account())
        signIn.tick()
        assertNull("dropped", late.kept)
        assertNull(late.foundServers)
        assertEquals("nothing was sent to this Portal or any server", 0, https.server.requestCount)
    }

    @Test
    fun signingOutOfAnotherPortalsSignInRevokesNothingHere() {
        val late = LateStore(anasAccount(portal = "https://other-portal.example.org"))
        val signIn = portalSignIn(late)
        late.opens = true
        signIn.signOut()
        assertNull(late.kept)
        assertEquals("its refresh token is not sent to this Portal", 0, https.server.requestCount)
    }

    @Test
    fun aDiscoveryOutWhenThePersonSignsOutKeepsNothing() {
        keepSignIn(expiresInMs = 3_600_000)
        val scan = https.server.url("/scan/").toString()
        val asked = answer { path ->
            when (path) {
                "/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted" -> {
                    // Signed out while the list is on its way.
                    signIn.signOut()
                    json(200, """{"apps":[${scanApp(scan, "public")}]}""")
                }
                "/api/auth/oauth2/revoke" -> MockResponse().setResponseCode(200)
                else -> if (path.endsWith("/health")) healthy() else json(200, """{"apps":[]}""")
            }
        }
        assertNull(signIn.discover())
        assertNull(store.foundServers)
        assertNull(signIn.foundScanServer())
        assertTrue("the Scan server is not asked for a sign-in that ended", asked.none { it.first.endsWith("/health") })
    }

    private fun awaitBlocked(thread: Thread) {
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (thread.state != Thread.State.BLOCKED) {
            assertTrue("$thread did not wait for the renewal under way", thread.isAlive && System.nanoTime() < until)
            Thread.sleep(5)
        }
    }

    @Test
    fun aSignInKeptForAnotherPortalIsNotThisOnes() {
        store.portalAccount = PortalAccount("https://other-portal.example.org", jwt("{}"), "refresh-1", 0L, null, null, null)
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        assertNull(store.portalAccount)
    }

    // ── Tokens no header can carry, and requests that throw (pass 4 repair) ─────────────────────────────────

    @Test
    fun aTokenAnswerWithALineBreakInATokenIsRefusedAndNothingIsKept() {
        // OkHttp's header check would refuse such a token in every request, quoting it on the panel and in logcat.
        val ana = jwt("""{"email":"ana@example.org"}""")
        for ((access, refresh) in listOf("made-up\\nsecret-part" to "refresh-1", ana to "made-up\\r\\nrefresh")) {
            showCode()
            now += 5_000
            https.server.enqueue(json(200, """{"access_token":"$access","token_type":"Bearer","expires_in":3600,"refresh_token":"$refresh"}"""))
            signIn.tick()
            val v = signIn.view()
            assertEquals(PortalSignIn.State.FAILED, v.state)
            assertEquals("The CI Portal's sign-in reply was not usable.", v.message)
            assertNull(store.portalAccount)
        }
        assertTrue(logs.none { "made-up" in it })
    }

    @Test
    fun aRenewalAnswerWithALineBreakInATokenIsNotKept() {
        keepSignIn(expiresInMs = 30_000)
        val kept = store.portalAccount!!
        https.server.enqueue(json(200, """{"access_token":"made-up\nsecret-part","token_type":"Bearer","expires_in":3600,"refresh_token":"refresh-2"}"""))
        assertEquals("the kept one, still good for 30 s", kept.accessToken, signIn.accessToken())
        assertEquals(kept, store.portalAccount)
        assertEquals("The CI Portal's answer to renewing your sign-in was not usable. It is kept.", signIn.view().renewalProblem)
    }

    @Test
    fun aKeptTokenNoHeaderCanCarryReadsAsSignedOutAndDiscoveryEndsWithoutACrash() {
        // Kept by a build from before tokens were checked where they arrive.
        store.portalAccount = anasAccount().copy(accessToken = "made-up\nsecret-part")
        store.foundServers = FoundServers(FoundApp(https.server.url("/").toString(), "Kitchen Hub", null, "public"), null, 0)
        assertNull(signIn.discover())
        val v = signIn.view()
        assertEquals(PortalSignIn.State.IDLE, v.state)
        assertNull(v.account)
        assertEquals("the page says the sign-in has ended", PortalSignIn.SESSION_ENDED, v.message)
        assertNull("dropped", store.portalAccount)
        assertNull(store.foundServers)
        assertNull(signIn.accessToken())
        assertEquals("none of its tokens was sent", 0, https.server.requestCount)
        assertTrue(logs.none { "made-up" in it })
    }

    @Test
    fun aKeptTokenNoHeaderCanCarryThatOpensLateIsDroppedToo() {
        val late = LateStore(anasAccount().copy(refreshToken = "made-up\r\nrefresh"))
        val signIn = portalSignIn(late)
        late.opens = true
        assertNull(signIn.accessToken())
        assertNull(signIn.account())
        assertNull(signIn.discover())
        signIn.tick()
        assertNull("dropped", late.kept)
        assertEquals(PortalSignIn.State.IDLE, signIn.view().state)
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun aRequestThatThrowsIsAnAnswerOfNoneNamedByItsClassAlone() {
        keepSignIn(expiresInMs = 3_600_000)
        val throwing = https.client.newBuilder().addInterceptor {
            throw IllegalArgumentException("Unexpected char 0x0a at 26 in Authorization value: Bearer made-up\nsecret-part")
        }.build()
        val signIn = PortalSignIn(store, throwing, portalUrl, "Meta Quest 3", "Android 14 / API-34", Executor { it.run() }, { now }, { wall }, { logs += it })
        // Discovery: no crash, the sign-in is kept, and the page names the exception's class alone.
        assertNull(signIn.discover())
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("Couldn't ask the CI Portal for your servers (IllegalArgumentException).", signIn.view().discoveryProblem)
        // A code asked for: the same.
        signIn.signOut()
        signIn.begin()
        assertEquals("Couldn't get a code from the CI Portal (IllegalArgumentException).", signIn.view().message)
        assertTrue(logs.none { "made-up" in it })
    }

    // ── Start's waits: a sign-in being finished, and the look-up (pass 4 repair) ─────────────────────────────

    @Test
    fun anApprovalBeingKeptHoldsStartAndOneKeptJustAsAScanBeganWaitsForThatScan() {
        val busy = AtomicBoolean(false)
        val queued = ArrayList<Runnable>()
        val signIn = portalSignIn(store, io = Executor { queued += it }, scanBusy = { busy.get() })
        fun runQueued() {
            while (queued.isNotEmpty()) queued.removeAt(0).run()
        }
        val lookingUpWhenListed = CopyOnWriteArrayList<Boolean>()
        answer { path ->
            when (path) {
                PortalSignIn.CODE_PATH -> codeReply()
                PortalSignIn.TOKEN_PATH -> tokens(jwt("""{"email":"bob@example.org"}"""), refresh = "refresh-bob")
                else -> {
                    lookingUpWhenListed += signIn.lookingUp()
                    json(200, """{"apps":[]}""")
                }
            }
        }
        signIn.begin()
        assertEquals(PortalSignIn.State.CHECKING, signIn.view().state)
        assertFalse("a code being asked for changes no account yet", signIn.finishing())
        runQueued()
        now += 5_000
        signIn.tick(hold = true)
        runQueued()
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        assertTrue(signIn.finishing())
        // Saved: the next tick hands the keep to the sign-in thread, and Start waits for it.
        signIn.tick()
        assertEquals(PortalSignIn.State.CHECKING, signIn.view().state)
        assertTrue(signIn.view().finishing)
        // A scan began before the keep ran: the approval is held for that scan in turn, not kept under it.
        busy.set(true)
        runQueued()
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        assertEquals(PortalSignIn.APPROVED_WAITS, signIn.view().message)
        assertNull(store.portalAccount)
        // That scan is saved: kept, then its servers are looked for, a Start waiting for them meanwhile.
        busy.set(false)
        signIn.tick()
        runQueued()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("bob@example.org", store.portalAccount!!.email)
        assertFalse(signIn.finishing())
        assertEquals("both lists asked while the look-up counted", listOf(true, true), lookingUpWhenListed.toList())
        assertFalse("and it has ended", signIn.lookingUp())
    }

    @Test
    fun aLookUpCountsFromWhenItIsQueuedUntilItEnds() {
        keepSignIn(expiresInMs = 3_600_000)
        val queued = ArrayList<Runnable>()
        val signIn = portalSignIn(store, io = Executor { queued += it })
        https.server.enqueue(json(200, """{"apps":[]}"""))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        assertFalse(signIn.lookingUp())
        signIn.lookUp()
        assertTrue("queued behind a browser return's exchange, say", signIn.lookingUp())
        assertTrue(signIn.view().lookingUp)
        queued.removeAt(0).run()
        assertFalse(signIn.lookingUp())
        assertEquals(1, signIn.view().discoveries)
        // An executor that refuses (the app is closing): nothing waits for a look-up that never runs.
        val closing = portalSignIn(store, io = Executor { throw RejectedExecutionException("closing") })
        closing.lookUp()
        assertFalse(closing.lookingUp())
    }

    @Test
    fun anApprovalHeldForAScanOutlivesARenewalThePortalRefuses() {
        keepSignIn(expiresInMs = 30_000)
        // Bob approves a code on his phone while Ana's scan runs: held for the scan.
        https.server.enqueue(codeReply())
        signIn.newCode()
        now += 5_000
        https.server.enqueue(tokens(jwt("""{"email":"bob@example.org"}"""), refresh = "refresh-bob"))
        signIn.tick(hold = true)
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        // Ana's token is renewed meanwhile, and the Portal refuses her refresh token: her sign-in ends, Bob's approval stays.
        https.server.enqueue(json(401, """{"error":"invalid_grant"}"""))
        assertNull(signIn.accessToken())
        assertNull(store.portalAccount)
        assertEquals(PortalSignIn.State.APPROVED, signIn.view().state)
        assertTrue(signIn.finishing())
        // Saved: Bob is signed in.
        https.server.enqueue(json(200, """{"apps":[]}"""))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertEquals("bob@example.org", store.portalAccount!!.email)
    }

    @Test
    fun aRepeatedDisplayNameDoesNotReconnectAnotherLoginAfterRestart() {
        fun guest() = PortalAccount(PortalSignIn.originOf(portalUrl), jwt("{}"), "refresh", wall + 3_600_000, null, "Sam", null)
        store.portalAccount = guest()
        assertNull(signIn.account())
        val first = signIn.unnamed()!!
        assertEquals(first, portalSignIn(store).unnamed())
        store.portalAccount = guest()
        val second = portalSignIn(store)
        assertNull(second.account())
        assertTrue(first != second.unnamed()!!)
    }

    @Test
    fun anUnnamedSignInIsKnownAcrossRenewalsNeverByItsToken() {
        store.portalAccount = PortalAccount(PortalSignIn.originOf(portalUrl), jwt("{}"), "refresh-1", wall + 30_000, null, null, null)
        assertNull(signIn.account())
        val first = signIn.unnamed()!!
        assertFalse("never the token", first.contains(store.portalAccount!!.accessToken))
        // Renewed: the same sign-in.
        val renewed = jwt("""{"n":2}""")
        https.server.enqueue(json(200, """{"access_token":"$renewed","expires_in":3600,"refresh_token":"refresh-2"}"""))
        assertEquals(renewed, signIn.accessToken())
        assertEquals(first, signIn.unnamed())
        // Signed out, then in again with a code: another sign-in.
        https.server.enqueue(MockResponse().setResponseCode(200))
        signIn.signOut()
        assertNull(signIn.unnamed())
        showCode()
        now += 5_000
        https.server.enqueue(tokens(jwt("{}"), refresh = "refresh-3"))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        https.server.enqueue(json(200, """{"apps":[]}"""))
        signIn.tick()
        assertEquals(PortalSignIn.State.SIGNED_IN, signIn.view().state)
        assertTrue(first != signIn.unnamed()!!)
        // A sign-in that names someone is known by the name.
        keepSignIn(expiresInMs = 3_600_000)
        assertNull(signIn.unnamed())
        assertEquals("ana@example.org", signIn.account())
    }
}

/** SessionBearer's Portal half: where the Portal's token goes, its renewal after a 401, and the browser fallback. */
class SessionBearerPortalTest {
    private val https = HttpsTestServer()
    private val store = MemoryStore()
    private val portal = FakePortal(https.server.url("/").toString())
    private val client = https.client.newBuilder().addInterceptor(SessionBearer(store, portal)).build()

    @After
    fun tearDown() = https.close()

    class FakePortal(var found: String?) : SessionBearer.PortalBearer {
        var token = "portal-1"
        var renewTo: String? = "portal-2"
        val refused = mutableSetOf<String>()
        var account: String? = "ana@example.org"
        var unnamed: String? = null

        var waiting = false

        override fun account() = account

        override fun unnamed() = unnamed

        override fun awaitsRenewal() = waiting

        override fun foundScanServer() = found

        override fun refuses(server: String) = server in refused

        override fun markRefused(server: String) {
            refused += server
        }

        var onAccess: () -> Unit = {}
        var onRenew: () -> Unit = {}
        override fun accessToken(): String? {
            onAccess()
            return token.takeUnless { ranOut }
        }

        var ranOut = false

        override fun renewAfterUnauthorized(refused: String): Boolean {
            onRenew()
            token = renewTo ?: return false
            return true
        }
    }

    private fun get(path: String) = client.newCall(Request.Builder().url(https.server.url(path)).build()).execute().use { it.code }

    /**
     * A request of a scan whose consent was given for [server] and [account], or for the sign-in [unnamed] when it named no
     * one (ScanServerClient tags them so).
     */
    private fun scanRequest(path: String, server: String = https.server.url("/").toString(), account: String?, unnamed: String? = null) =
        client.newCall(Request.Builder().url(https.server.url(path)).tag(SentAs::class.java, SentAs(server, account, unnamed)).build())
            .execute().use { it.code }

    private fun sentWith() = https.server.takeRequest().getHeader("Authorization")

    private fun ok() = MockResponse().setResponseCode(200)

    @Test
    fun thePortalsTokenGoesOnlyToTheFoundServer() {
        https.server.enqueue(ok())
        get("/sessions")
        assertEquals("Bearer portal-1", https.server.takeRequest().getHeader("Authorization"))
        // Found on another origin: this one may be a typed server, which could replay the token at the Memory.
        portal.found = https.server.url("/").newBuilder().port(https.server.port + 1).build().toString()
        https.server.enqueue(ok())
        get("/sessions")
        assertNull(https.server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun theBrowserSessionForTheServerComesFirst() {
        store.session = ShellSession("browser-token", https.server.url("/").toString(), null)
        https.server.enqueue(ok())
        get("/sessions")
        assertEquals("Bearer browser-token", https.server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun aRefusedTokenIsRenewedAndSentOnceMore() {
        https.server.enqueue(MockResponse().setResponseCode(401))
        https.server.enqueue(ok())
        assertEquals(200, get("/sessions"))
        assertEquals("Bearer portal-1", https.server.takeRequest().getHeader("Authorization"))
        assertEquals("Bearer portal-2", https.server.takeRequest().getHeader("Authorization"))
        assertTrue(portal.refused.isEmpty())
    }

    @Test
    fun aServerThatRefusesEvenAFreshTokenGetsTheBrowserSignIn() {
        https.server.enqueue(MockResponse().setResponseCode(401))
        https.server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(401, get("/sessions"))
        assertEquals(setOf(portal.found), portal.refused)
        https.server.takeRequest()
        https.server.takeRequest()
        https.server.enqueue(MockResponse().setResponseCode(401))
        get("/sessions")
        assertNull("not sent there again in this run", https.server.takeRequest().getHeader("Authorization"))
    }

    /** What a server with sign-in off, as on a Companion Hub by default, answers every room code (server/capture_rooms.ts). */
    private fun signInOff() = MockResponse().setResponseCode(401).setBody("""{"error":"Sign in on both devices.","code":"sign-in"}""")

    @Test
    fun aRoomCodeOnAServerWithSignInOffNeitherRenewsTheTokenNorStopsIt() {
        https.server.enqueue(signInOff())
        val request = Request.Builder().url(https.server.url("/capture/rooms/join")).build()
        client.newCall(request).execute().use {
            assertEquals(401, it.code)
            assertTrue("the caller still reads the answer", it.body!!.string().contains("Sign in on both devices."))
        }
        assertEquals("Bearer portal-1", sentWith())
        assertEquals("not sent again", 1, https.server.requestCount)
        assertEquals("nor renewed", "portal-1", portal.token)
        assertTrue(portal.refused.isEmpty())
        // A Hub's login needs the token on every request, so the scan that follows would not be saved without it.
        https.server.enqueue(ok())
        assertEquals(200, get("/sessions"))
        assertEquals("Bearer portal-1", sentWith())
    }

    @Test
    fun aRoomCodeSentAgainWithARenewedTokenDoesNotStopItEither() {
        // A Hub's login refuses the first token, with no body; the second passes it, and the room route answers.
        https.server.enqueue(MockResponse().setResponseCode(401))
        https.server.enqueue(signInOff())
        assertEquals(401, get("/capture/rooms/join"))
        assertEquals(listOf("Bearer portal-1", "Bearer portal-2"), listOf(sentWith(), sentWith()))
        assertTrue(portal.refused.isEmpty())
    }

    @Test
    fun theSessionGuardsRefusalOfAFreshTokenStillCounts() {
        // With sign-in on, the guard answers a refused token before any route does (server/portal_auth.ts).
        repeat(2) { https.server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Sign in","code":"needs-session"}""")) }
        assertEquals(401, get("/capture/rooms/join"))
        assertEquals(setOf(portal.found), portal.refused)
    }

    @Test
    fun aRenewalThatFailsSaysNothingAboutTheServer() {
        portal.renewTo = null
        https.server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(401, get("/sessions"))
        assertEquals(1, https.server.requestCount)
        assertTrue(portal.refused.isEmpty())
    }

    private fun blocked(attempt: () -> Unit) {
        val before = https.server.requestCount
        assertThrows(ScanSignInRequired::class.java) { attempt() }
        assertEquals("no request body left the headset", before, https.server.requestCount)
    }

    @Test
    fun aCallerCannotReplaceTheAccountPinnedToAScan() {
        val request = Request.Builder().url(https.server.url("/sessions"))
            .tag(SentAs::class.java, SentAs(https.server.url("/").toString(), "ana@example.org"))
            .header("Authorization", "Bearer different-session").build()
        blocked { client.newCall(request).execute().close() }
    }

    @Test
    fun changingAccountDuringTokenLookupBlocksTheFirstFrame() {
        portal.onAccess = { portal.account = "other@example.org" }
        blocked { scanRequest("/sessions/s1/keyframes", account = "ana@example.org") }
    }

    @Test
    fun changingAccountOrServerDuringRenewalNeverReplaysTheFrame() {
        val original = portal.found
        for (changeServer in listOf(false, true)) {
            portal.account = "ana@example.org"
            portal.found = original
            portal.onRenew = {
                if (changeServer) portal.found = "https://other.example.org/" else portal.account = "other@example.org"
            }
            val before = https.server.requestCount
            https.server.enqueue(MockResponse().setResponseCode(401))
            assertEquals(401, scanRequest("/sessions/s1/keyframes", account = "ana@example.org"))
            assertEquals(before + 1, https.server.requestCount)
        }
    }

    @Test
    fun aSignedScanCanRetryOnceWithTheSameAccountsRotatedToken() {
        https.server.enqueue(MockResponse().setResponseCode(401))
        https.server.enqueue(ok())
        assertEquals(200, scanRequest("/sessions/s1/keyframes", account = "ana@example.org"))
        assertEquals(listOf("Bearer portal-1", "Bearer portal-2"), listOf(sentWith(), sentWith()))
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun failedRenewalNeverRetriesAnonymously() {
        portal.renewTo = null
        https.server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(401, scanRequest("/sessions/s1/keyframes", account = "ana@example.org"))
        assertEquals(1, https.server.requestCount)
    }

    @Test
    fun aSignInThatOnlyWaitsForItsRenewalIsNotALostSignIn() {
        fun frame(account: String? = "ana@example.org") = scanRequest("/sessions/s1/keyframes", account = account)
        // The server found the token run out, and the Portal gave no answer.
        portal.renewTo = null
        portal.waiting = true
        https.server.enqueue(MockResponse().setResponseCode(401))
        assertTrue(assertThrows(ScanSignInNotRenewed::class.java) { frame() }.received)
        // It ran out here as well: the photo stays on the headset.
        portal.ranOut = true
        assertFalse(assertThrows(ScanSignInNotRenewed::class.java) { frame() }.received)
        assertEquals(1, https.server.requestCount)
        // Still a lost sign-in: another account's walk, one nobody can renew, and one that ended during the wait.
        blocked { frame("bob@example.org") }
        portal.waiting = false
        blocked { frame() }
        portal.waiting = true
        portal.onAccess = { portal.account = null }
        blocked { frame() }
    }

    @Test
    fun aScanIsSentOnlyAsTheAccountItsConsentWasGivenFor() {
        https.server.enqueue(ok())
        scanRequest("/sessions", account = "ana@example.org")
        assertEquals("Bearer portal-1", sentWith())
        // Another account signed in during the scan: the rest of the scan goes with no sign-in, never as them.
        portal.account = "bob@example.org"
        blocked { scanRequest("/sessions/s1/keyframes", account = "ana@example.org") }
        // What is not the scan's own (a delete, a splat) goes with the sign-in there is.
        https.server.enqueue(ok())
        get("/sessions/s1")
        assertEquals("Bearer portal-1", sentWith())
    }

    @Test
    fun aScanBegunSignedOutGetsNoSignInThatArrivesDuringItNamedOrNot() {
        https.server.enqueue(ok())
        scanRequest("/sessions", account = null)
        assertNull("the Portal's sign-in arrived after Start", sentWith())
        store.session = ShellSession("browser-token", https.server.url("/").toString(), "ana@example.org")
        https.server.enqueue(ok())
        scanRequest("/sessions/s1/keyframes", account = null)
        assertNull("nor the browser's", sentWith())
        // Nor one that names no one: the browser's, then the Portal's.
        store.session = ShellSession("unnamed-token", https.server.url("/").toString(), null)
        https.server.enqueue(ok())
        scanRequest("/sessions/s1/keyframes", account = null)
        assertNull(sentWith())
        store.session = null
        portal.account = null
        portal.unnamed = "portal:1"
        https.server.enqueue(ok())
        scanRequest("/sessions/s1/finalize", account = null)
        assertNull(sentWith())
    }

    @Test
    fun anUnnamedSignInGoesOnlyWithTheScanItBeganWith() {
        val server = https.server.url("/").toString()
        portal.account = null
        // A browser sign-in that named no email: a scan begun as it goes with it.
        val first = ShellSession("unnamed-token", server, null)
        store.session = first
        val began = SessionBearer.unnamed(first)!!
        https.server.enqueue(ok())
        scanRequest("/sessions/s1/keyframes", account = null, unnamed = began)
        assertEquals("Bearer unnamed-token", sentWith())
        // Another unnamed browser sign-in during it: not the one it began with.
        store.session = ShellSession("another-unnamed-token", server, null)
        blocked { scanRequest("/sessions/s1/finalize", account = null, unnamed = began) }
        // An unnamed Portal sign-in goes only with a scan begun as it.
        store.session = null
        portal.unnamed = "portal:1"
        https.server.enqueue(ok())
        scanRequest("/sessions/s2", account = null, unnamed = "portal:1")
        assertEquals("Bearer portal-1", sentWith())
        blocked { scanRequest("/sessions/s1/finalize", account = null, unnamed = began) }
        portal.unnamed = "portal:2"
        blocked { scanRequest("/sessions/s2/finalize", account = null, unnamed = "portal:1") }
        // And a scan begun as Ana gets neither.
        blocked { scanRequest("/sessions/s3", account = "ana@example.org") }
    }

    @Test
    fun aScanIsSentToNoOtherServerThanItsOwnWithASignIn() {
        val elsewhere = https.server.url("/").newBuilder().port(https.server.port + 1).build().toString()
        blocked { scanRequest("/sessions", server = elsewhere, account = "ana@example.org") }
    }

    @Test
    fun aScanGoesWithTheBrowserSignInItBeganWith() {
        store.session = ShellSession("browser-token", https.server.url("/").toString(), "ana@example.org")
        https.server.enqueue(ok())
        scanRequest("/sessions", account = "ana@example.org")
        assertEquals("Bearer browser-token", sentWith())
        // A browser sign-in that named no email: the scan began as it (SentAs.unnamed), so it goes with it.
        store.session = ShellSession("unnamed-token", https.server.url("/").toString(), null)
        portal.account = null
        https.server.enqueue(ok())
        scanRequest("/sessions/s1/finalize", account = null, unnamed = SessionBearer.unnamed(store.session!!))
        assertEquals("Bearer unnamed-token", sentWith())
        // Bob's browser sign-in for this server, which Ana's scan was not given for: not his, and the Portal's only as Ana.
        store.session = ShellSession("bobs-token", https.server.url("/").toString(), "bob@example.org")
        blocked { scanRequest("/sessions/s2/finalize", account = "ana@example.org") }
        portal.account = "ana@example.org"
        https.server.enqueue(ok())
        scanRequest("/sessions/s2/finalize", account = "ana@example.org")
        assertEquals("Bearer portal-1", sentWith())
    }
}
