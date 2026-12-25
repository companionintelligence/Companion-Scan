package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.HttpsTestServer
import java.util.concurrent.Executor
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class WebPairingTest {
    private val https = HttpsTestServer()
    private val server = https.server
    private val origin = server.url("/").toString().removeSuffix("/")
    private val secret = "a".repeat(41) + "-_"
    private val link = "$origin/pair.html#$secret"
    private val device = "d".repeat(43)
    private val validJoin = """{"deviceCode":"$device","match":"014523","expiresIn":60}"""
    private val success = """{"token":"new-session","email":"test@example.org","name":"Test"}"""
    private var now = 0L
    private var session: ShellSession? = null
    private val views = mutableListOf<WebPairing.View>()
    private val callbacks = ArrayDeque<() -> Unit>()
    private var delay = false
    private var canSave = true
    private val pairing = WebPairing(
        https.client, Executor { it.run() },
        { if (delay) callbacks.addLast(it) else it() },
        { now },
        { if (canSave) session = it; canSave },
        views::add,
    )

    @After fun close() = https.close()

    private fun reply(status: Int, json: String = "") {
        server.enqueue(MockResponse().setResponseCode(status).setBody(json).setHeader("Content-Type", "application/json"))
    }

    private fun join() {
        pairing.enter()
        pairing.review(PairInvite.fromQr(link))
        reply(200, validJoin)
        pairing.confirm()
    }

    @Test fun cancelledManualCodeExplainsHowToRecoverWithoutSaving() {
        pairing.enter()
        pairing.review(PairInvite.fromCode(origin, "ABCD-EFJK"))
        reply(410)
        pairing.confirm()
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertTrue(views.last().message.contains("keep", ignoreCase = true))
        assertTrue(views.last().message.contains("server"))
        assertNull(session)
    }

    @Test fun onlyCanonicalScanUrlsAndConfiguredAppLinksCanEnterReview() {
        val good = PairInvite.fromQr(link)!!
        assertEquals(server.url("/"), good.server)
        assertEquals(secret, good.invite)
        val scheme = "com.companionintelligence.scan.quest://pair#$secret"
        assertNull(PairInvite.fromAppLink(scheme, null))
        assertEquals(good.server, PairInvite.fromAppLink(scheme, good.server)?.server)
        assertNull(PairInvite.fromAppLink(scheme + "?extra", good.server))
        for (bad in listOf(
            "http://server/pair.html#$secret", "https://name@host/pair.html#$secret",
            "$origin/some/pair.html#$secret", "$origin/pair.html?x#$secret",
            "https://another%2ehost/pair.html#$secret", "$link#tail", link.dropLast(1), scheme,
        )) assertNull(PairInvite.fromQr(bad))
        assertEquals("ABCDEFJK", PairInvite.fromCode(origin, "abcd-efjk")?.invite)
        assertNull(PairInvite.fromCode(origin, "ABCD-1234"))
        assertNull(PairInvite.fromCode(origin, "ABCD-ILOU"))
        assertNull(PairInvite.fromCode("http://example.org", "ABCDEFJK"))
    }

    @Test fun scanningOnlyShowsTheOriginUntilConfirmedThenWaitsForApproval() {
        pairing.enter()
        pairing.reading()
        pairing.review(PairInvite.fromQr(link))
        assertEquals(WebPairing.Step.CONFIRM, pairing.step)
        assertTrue(views.last().message.contains(origin))
        assertEquals(0, server.requestCount)
        reply(200, validJoin)
        pairing.confirm()
        pairing.confirm()
        assertEquals(1, server.requestCount)
        val request = server.takeRequest()
        assertEquals("/authenticate/pair/join", request.path)
        assertEquals("POST", request.method)
        assertNull(request.getHeader("Authorization"))
        assertEquals("""{"invite":"$secret","client":"quest","deviceName":"Scan for Quest","routes":true}""", request.body.readUtf8())
        assertEquals("014523", views.last().match)
        now = 1999
        pairing.tick()
        assertEquals(1, server.requestCount)
        reply(202)
        now++
        pairing.tick()
        val poll = server.takeRequest()
        assertEquals("/authenticate/pair/token", poll.path)
        assertEquals("""{"deviceCode":"$device"}""", poll.body.readUtf8())
        assertNull(session)
        now += 2000
        reply(200, success)
        pairing.tick()
        assertEquals(ShellSession("new-session", server.url("/").toString(), "test@example.org"), session)
        assertEquals(WebPairing.Step.DONE, pairing.step)
        assertFalse(listOf(secret, device, "new-session").any { views.toString().contains(it) })
        now += 10000
        pairing.tick()
        assertEquals(3, server.requestCount)
    }

    @Test fun throttlingHonoursRetryAfterAndAnExpiredInviteStopsPolling() {
        join()
        server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "9"))
        now += 2000
        pairing.tick()
        now += 8999
        pairing.tick()
        assertEquals(2, server.requestCount)
        now++
        reply(410)
        pairing.tick()
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertTrue(views.last().message.contains("expired"))
        now += 10000
        pairing.tick()
        assertEquals(3, server.requestCount)
        assertNull(session)
    }

    @Test fun cancellationOfAnInflightJoinReleasesTheDeviceCode() {
        delay = true
        join()
        reply(204)
        pairing.cancel()
        callbacks.removeFirst()()
        assertEquals("/authenticate/pair/join", server.takeRequest().path)
        val cancel = server.takeRequest()
        assertEquals("/authenticate/pair/cancel", cancel.path)
        assertEquals("""{"deviceCode":"$device"}""", cancel.body.readUtf8())
        assertNull(session)
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
    }

    @Test fun cancellationWhilePollingCannotStoreALateSession() {
        join()
        delay = true
        reply(200, success)
        now += 2000
        pairing.tick()
        now += 2000
        pairing.tick()
        assertEquals(2, server.requestCount)
        reply(204)
        pairing.cancel()
        callbacks.removeFirst()()
        assertEquals(3, server.requestCount)
        assertNull(session)
    }

    @Test fun expiredInviteIsCancelledWithoutTryingAnotherPoll() {
        join()
        now = 60_000L
        reply(204)
        pairing.tick()
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertEquals(2, server.requestCount)
        server.takeRequest()
        assertEquals("/authenticate/pair/cancel", server.takeRequest().path)
    }

    @Test fun invalidRepliesAndStorageFailureNeverShowSuccess() {
        for (invalid in listOf("<html>", validJoin.replace("014523", "abc123"), validJoin.replace(device, "x"))) {
            reply(200, invalid)
            if ("abc123" in invalid) reply(204)
            pairing.review(PairInvite.fromQr(link))
            pairing.confirm()
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
            assertNull(session)
        }
        for (invalid in listOf("<html>", success.replace("new-session", "bad token"), success.replace("test@example.org", ""), success)) {
            join()
            canSave = invalid != success
            reply(200, invalid)
            now += 2000
            pairing.tick()
            assertNull(session)
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
        }
    }

    /** A Companion Hub's login redirects the join. A new QR would end the same way, so then the panel names Use phone instead. */
    @Test fun onlyALoginInFrontOfTheServerPointsToUsePhone() {
        fun answered(status: Int): String {
            pairing.enter()
            pairing.review(PairInvite.fromQr(link))
            server.enqueue(MockResponse().setResponseCode(status).setHeader("Location", "$origin/api/auth/edge-sso"))
            pairing.confirm()
            assertEquals(WebPairing.Step.ENTRY, pairing.step)
            val asked = server.takeRequest()
            assertEquals("/authenticate/pair/join", asked.path)
            assertNull(asked.getHeader("Authorization"))
            return views.last().message
        }
        val redirects = listOf(302, 303, 307, 308)
        for (status in redirects) assertEquals("$status", WebPairing.LOGIN_IN_FRONT, answered(status))
        for (part in listOf("a login in front", "Companion Hub", "Use phone")) assertTrue(part, WebPairing.LOGIN_IN_FRONT.contains(part))
        val refusals = listOf(400, 401, 403, 404, 500)
        for (status in refusals) {
            val message = answered(status)
            assertTrue("$status: $message", message.contains("new QR"))
            assertFalse("$status: $message", message.contains("Use phone"))
        }
        assertEquals("No redirect is followed", redirects.size + refusals.size, server.requestCount)
        assertNull(session)
    }

    @Test fun aManualCodeIsNormalizedAndNeitherAJoinNorAPollFollowsRedirects() {
        pairing.review(PairInvite.fromCode(origin, "abcd-efjk"))
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "$origin/unrelated"))
        pairing.confirm()
        assertTrue(server.takeRequest().body.readUtf8().contains("ABCDEFJK"))
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        join()
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "$origin/unrelated"))
        reply(204)
        now += 2000
        pairing.tick()
        assertNull(session)
        assertEquals(WebPairing.Step.ENTRY, pairing.step)
        assertEquals(4, server.requestCount)
        server.takeRequest()
        server.takeRequest()
        assertEquals("/authenticate/pair/cancel", server.takeRequest().path)
    }
}
