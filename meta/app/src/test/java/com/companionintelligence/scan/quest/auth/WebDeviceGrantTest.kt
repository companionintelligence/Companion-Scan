package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.HttpsTestServer
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.Protocol
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

/** Two HTTPS origins using distinct certificate names. The Scan bridge never receives the private RFC 8628 code. */
class WebDeviceGrantTest {
    private val https = HttpsTestServer()
    private val server = https.server
    // MockWebServer reconstructs HTTP/2 requestUrl from the local socket. Assert the actual HTTP/1.1 Host field.
    private val client = https.client.newBuilder().protocols(listOf(Protocol.HTTP_1_1)).build()
    private val base = server.url("/")
    private val origin = base.toString().removeSuffix("/")
    private val portalBase = base.newBuilder().host("127.0.0.1").build()
    private val hub = portalBase.toString().removeSuffix("/")
    private val audience = "urn:ci:device:sh-studio"
    private val bridge = "b".repeat(43)
    private val grant = "d".repeat(43)
    private val email = "test@example.org"
    private val scanResult = """{"access_token":"scan-session","token_type":"Bearer","expires_in":3600,"email":"$email"}"""
    private val scanIdentity = """{"email":"$email","via":"shell-token"}"""
    private val portalIdentity = """{"email":"$email","via":"portal-device"}"""
    private val access = jwt("""{"aud":["companion-unity-scan","$audience"],"email":"$email"}""")
    private val portalResult = """{"access_token":"$access","refresh_token":"refresh-once","expires_in":3600,"token_type":"Bearer"}"""
    private val apps = """{"apps":[{"slug":"ci-web-xr-scan","resource":"$audience","url":"$origin","reach":"tailnet"}]}"""
    private val store = MemoryPortalStore()
    private val executor = Executor { it.run() }
    private var now = 0L
    private var save = true
    private var delay = false
    private val queued = ArrayDeque<() -> Unit>()
    private val portal = PortalSignIn(store, client, portalBase, "Quest", "Horizon", executor, clockMs = { now })
    private val views = mutableListOf<WebPairing.View>()
    private var session: ShellSession? = null
    private val pairing = WebPairing(client, executor, { if (delay) queued.addLast(it) else it() }, { now },
        { if (save) session = it; save }, views::add, portal, { save && portal.acceptPair(it) })

    @After fun close() = https.close()

    private fun reply(status: Int, body: String = "") =
        server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body))

    private fun take(path: String, issuer: Boolean = false, bearer: String? = null): RecordedRequest {
        val r = checkNotNull(server.takeRequest(1, TimeUnit.SECONDS)) { "Missing request: $path" }
        assertEquals(path, r.path)
        assertEquals(if (issuer) portalBase.host else base.host, r.getHeader("Host")?.substringBefore(':'))
        assertEquals(bearer?.let { "Bearer $it" }, r.getHeader("Authorization"))
        return r
    }

    private fun join(mode: String, issuer: String = hub, resource: String = audience) =
        """{"mode":"$mode","deviceCode":"$bridge","expiresIn":120,"portal":"$issuer","audience":"$resource"}"""

    private fun code(verification: String) =
        """{"device_code":"$grant","user_code":"ABCDEFJK","verification_uri":"$verification","verification_uri_complete":"https://untrusted.test/","expires_in":300,"interval":5}"""

    private fun connect() {
        pairing.enter()
        pairing.review(PairInvite.fromCode(origin, "JKTW-XYZB"))
        pairing.confirm()
        val body = take("/authenticate/pair/join").body.readUtf8()
        assertTrue(body.contains(""""routes":true"""))
    }

    private fun begin(ci: Boolean = false) {
        val verification = if (ci) "$hub/device" else "$origin/authenticate/device"
        reply(200, join(if (ci) "portal" else "server"))
        reply(200, code(verification))
        reply(204)
        connect()
        val request = take(if (ci) "/api/auth/device/code" else "/authenticate/device/code", ci)
        val body = request.body.readUtf8()
        assertTrue(body.contains(""""client_id":"companion-unity-scan""""))
        assertTrue(body.contains(""""scope":"openid profile email""""))
        assertFalse(body.contains(bridge))
        val link = take("/authenticate/pair/link")
        assertEquals("""{"deviceCode":"$bridge","userCode":"ABCDEFJK"}""", link.body.readUtf8())
        assertEquals("ABCD-EFJK", views.last().match)
        assertEquals("$verification?user_code=ABCDEFJK", views.last().approvalUrl)
        assertEquals(WebPairing.Step.MATCH, pairing.step)
    }

    private fun poll(ci: Boolean = false, after: Long = 5000) {
        now += after
        pairing.tick()
        assertEquals("""{"deviceCode":"$bridge"}""", take("/authenticate/pair/token").body.readUtf8())
        val request = take(if (ci) "/api/auth/device/token" else "/authenticate/device/token", ci)
        val body = request.body.readUtf8()
        assertFalse(body.contains(bridge))
        assertTrue(body.contains(""""device_code":"$grant""""))
        assertTrue(body.contains(PortalSignIn.DEVICE_CODE_GRANT))
    }

    private fun done() {
        val finish = take("/authenticate/pair/finish")
        assertEquals("""{"deviceCode":"$bridge"}""", finish.body.readUtf8())
        assertEquals(WebPairing.Step.DONE, pairing.step)
        assertFalse(listOf(bridge, grant, access, "refresh-once", "scan-session").any { views.toString().contains(it) })
    }

    @Test fun scanGrantUsesTheBridgeOnlyForStatusAndConfirmation() {
        begin()
        now = 4999
        pairing.tick()
        assertEquals(3, server.requestCount)
        reply(202)
        reply(400, """{"error":"authorization_pending"}""")
        poll(after = 1)
        reply(202)
        reply(400, """{"error":"slow_down"}""")
        poll()
        now += 9999
        pairing.tick()
        assertEquals(7, server.requestCount)
        reply(202)
        reply(200, scanResult)
        reply(200, scanIdentity)
        reply(204)
        poll(after = 1)
        take("/authenticate/whoami", bearer = "scan-session")
        done()
        assertEquals(ShellSession("scan-session", base.toString(), email), session)
        assertNull(store.portalAccount)
    }

    @Test fun portalGrantIsVerifiedAgainstTheSelectedApplianceBeforeItIsKept() {
        begin(ci = true)
        reply(202)
        reply(200, portalResult)
        reply(200, apps.replace("ci-web-xr-scan", "studio-scan"))
        reply(200, """{"status":"ok"}""")
        reply(200, portalIdentity)
        reply(204)
        poll(ci = true)
        take("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", true, access)
        take("/health", bearer = access)
        take("/authenticate/whoami", bearer = access)
        done()
        assertNull(session)
        assertEquals(base.toString(), portal.foundScanServer())
        assertEquals("refresh-once", store.portalAccount?.refreshToken)
        assertEquals(email, portal.account())
        assertEquals(PortalSignIn.State.SIGNED_IN, portal.view().state)
    }

    @Test fun theServerIsCheckedWithTheNewAccountsTokenNotTheKeptOnes() {
        store.portalAccount = PortalAccount(PortalSignIn.originOf(portalBase), jwt("""{"email":"kept@example.org"}"""),
            "refresh-kept", Long.MAX_VALUE, "kept@example.org", null, null)
        reply(200, apps)
        reply(200, """{"status":"ok"}""")
        val tokens = Json.parseToJsonElement(portalResult) as JsonObject
        assertEquals(base.toString(), portal.checkPair(tokens, audience, base)?.scan?.url)
        take("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", true, access)
        take("/health", bearer = access)
    }

    /** The Portal did not name the address in a QR. So a login in front of it gets no token, not even a kept account's. */
    @Test fun aLoginInFrontOfTheServerGetsNoTokenAndLeavesTheKeptAccount() {
        val kept = PortalAccount(PortalSignIn.originOf(portalBase), access, "refresh-kept", Long.MAX_VALUE, email, null, null)
        store.portalAccount = kept
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "$hub/api/auth/edge-sso"))
        connect()
        assertEquals(WebPairing.View(WebPairing.Step.ENTRY, WebPairing.LOGIN_IN_FRONT), views.last())
        assertEquals("The redirect is not followed", 1, server.requestCount)
        assertEquals(kept, store.portalAccount)
        assertNull(session)
    }

    @Test fun unsupportedModeAndUntrustedPortalCannotRequestAGrant() {
        for (invalid in listOf(join("invalid"), join("portal", "$hub/path"), join("portal", origin), join("portal", resource = "unknown"))) {
            reply(200, invalid)
            reply(204)
            connect()
            take("/authenticate/pair/cancel")
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
        }
        assertNull(store.portalAccount)
    }

    @Test fun foreignVerificationAddressOrRefusedLinkCannotBeShown() {
        for (valid in listOf(false, true)) {
            reply(200, join("server"))
            reply(200, code(if (valid) "$origin/authenticate/device" else "$hub/device"))
            if (valid) reply(410)
            reply(204)
            connect()
            take("/authenticate/device/code")
            if (valid) take("/authenticate/pair/link")
            take("/authenticate/pair/cancel")
            assertNull(views.last().approvalUrl)
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
        }
    }

    @Test fun cancelledBridgeNeverPollsTheIssuer() {
        begin(ci = true)
        reply(410)
        now += 5000
        pairing.tick()
        take("/authenticate/pair/token")
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertEquals(4, server.requestCount)
        assertNull(store.portalAccount)
    }

    @Test fun wrongPortalAudienceOrUnlistedScanServerNeverReceivesCredentials() {
        for (answer in listOf(null, apps.replace(origin, "$origin/elsewhere"), apps.replace(audience, "urn:ci:device:other"),
            apps.replace("tailnet", "this-machine"))) {
            begin(ci = true)
            reply(202)
            reply(200, if (answer == null) portalResult.replace(access,
                jwt("""{"aud":["urn:ci:device:other"],"email":"$email"}""")) else portalResult)
            if (answer != null) reply(200, answer)
            reply(200)
            reply(204)
            poll(ci = true)
            if (answer != null) take("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", true, access)
            assertTrue(take("/api/auth/oauth2/revoke", true).body.readUtf8().contains("token=refresh-once"))
            take("/authenticate/pair/cancel")
            assertNull(store.portalAccount)
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
        }
    }

    @Test fun portalGrantIsRevokedWhenBridgeExpiresDuringVerification() {
        begin(ci = true)
        reply(202)
        reply(200, portalResult)
        reply(200, apps)
        reply(200, """{"status":"ok"}""")
        reply(200, portalIdentity)
        reply(410)
        reply(200)
        reply(204)
        poll(ci = true)
        take("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", true, access)
        take("/health", bearer = access)
        take("/authenticate/whoami", bearer = access)
        take("/authenticate/pair/finish")
        take("/api/auth/oauth2/revoke", true)
        take("/authenticate/pair/cancel")
        assertNull(store.portalAccount)
        assertNull(portal.foundScanServer())
    }

    @Test fun refusedIdentityOrStorageFailureRevokesTheScanSession() {
        for (invalidIdentity in listOf(true, false)) {
            save = invalidIdentity
            begin()
            reply(202)
            reply(200, scanResult)
            reply(200, if (invalidIdentity) scanIdentity.replace(email, "other@example.org") else scanIdentity)
            if (!invalidIdentity) reply(204)
            reply(200)
            if (invalidIdentity) reply(204)
            poll()
            take("/authenticate/whoami", bearer = "scan-session")
            if (!invalidIdentity) take("/authenticate/pair/finish")
            take("/authenticate/logout", bearer = "scan-session")
            if (invalidIdentity) take("/authenticate/pair/cancel")
            assertNull(session)
        }
    }

    @Test fun cancelBeforeThePanelReceivesFinishRevokesTheLateToken() {
        begin()
        delay = true
        reply(202)
        reply(200, scanResult)
        reply(200, scanIdentity)
        reply(204)
        poll()
        take("/authenticate/whoami", bearer = "scan-session")
        take("/authenticate/pair/finish")
        reply(204)
        pairing.cancel()
        take("/authenticate/pair/cancel")
        reply(200)
        queued.removeFirst()()
        take("/authenticate/logout", bearer = "scan-session")
        assertNull(session)
    }

    @Test fun tokenWithoutRefreshCanAlsoRevokeAnUnusablePortalGrant() {
        begin(ci = true)
        reply(202)
        reply(200, portalResult.replace(""""refresh_token":"refresh-once",""", ""))
        reply(200, """{"apps":[]}""")
        reply(200)
        reply(204)
        poll(ci = true)
        take("/api/users/me/apps?slug=ci-web-xr-scan&include=self-hosted", true, access)
        val revoked = take("/api/auth/oauth2/revoke", true).body.readUtf8()
        assertTrue(revoked.contains("token_type_hint=access_token"))
        assertTrue(revoked.contains("token=$access"))
        take("/authenticate/pair/cancel")
        assertNull(store.portalAccount)
    }

    @Test fun bridgeBackoffAndIssuerDenialStopPolling() {
        begin()
        server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "20"))
        now = 5000
        pairing.tick()
        take("/authenticate/pair/token")
        now += 19999
        pairing.tick()
        assertEquals(4, server.requestCount)
        reply(202)
        reply(400, """{"error":"access_denied"}""")
        reply(204)
        poll(after = 1)
        take("/authenticate/pair/cancel")
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertTrue(views.last().message.contains("declined"))
        now += 60_000
        pairing.tick()
        assertEquals(7, server.requestCount)
        assertNull(session)
    }
}
