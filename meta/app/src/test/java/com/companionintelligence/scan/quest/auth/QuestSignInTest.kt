package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.HttpsTestServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.SecureRandom
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** The sign-in state in memory, as the tests keep it (the app keeps it in AppSettings). */
class MemoryStore : SignInStore {
    override var pending: PendingSignIn? = null
    override var session: ShellSession? = null
    override var seenCodes: List<String> = emptyList()
}

/** A store whose Keystore cannot seal: the sign-in waiting ([keepsPending] false) or the session is not kept. */
class UnkeptStore(private val keepsPending: Boolean) : SignInStore {
    private var kept: PendingSignIn? = null
    override var pending: PendingSignIn?
        get() = kept
        set(value) {
            kept = if (keepsPending || value == null) value else null
        }
    override var session: ShellSession?
        get() = null
        set(value) {}
    override var seenCodes: List<String> = emptyList()
}

class PkceTest {
    @Test
    fun theChallengeIsRfc7636sOwnExample() {
        // RFC 7636, Appendix B: the verifier made from its 32 example octets, and the S256 challenge of it.
        val pkce = Pkce.fromVerifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", pkce.challenge)
    }

    @Test
    fun aNewPairHasTheShapeTheServerChecks() {
        // server/portal_auth.ts PKCE_SHAPE is /^[A-Za-z0-9_-]{43}$/, for the challenge and the verifier alike.
        val shape = Regex("^[A-Za-z0-9_-]{43}$")
        val seen = HashSet<String>()
        repeat(20) {
            val pkce = Pkce.create()
            assertTrue(pkce.verifier, shape.matches(pkce.verifier))
            assertTrue(pkce.challenge, shape.matches(pkce.challenge))
            assertEquals(Pkce.challengeOf(pkce.verifier), pkce.challenge)
            assertTrue("a verifier is never made twice", seen.add(pkce.verifier))
        }
    }
}

class SignInReturnTest {
    private val code = "A".repeat(21) + "-_" + "z".repeat(20)

    @Test
    fun theCodeIsReadFromTheServersReturn() {
        assertEquals(43, code.length)
        assertEquals(code, SignInReturn.codeOf("com.companionintelligence.scan.quest://auth?code=$code"))
        assertEquals(code, SignInReturn.codeOf("com.companionintelligence.scan.quest://auth?x=1&code=$code"))
    }

    @Test
    fun theStateIsReadFromTheReturn() {
        val state = "s".repeat(43)
        assertEquals(state, SignInReturn.stateOf("com.companionintelligence.scan.quest://auth?code=$code&state=$state"))
        assertEquals("", SignInReturn.stateOf("com.companionintelligence.scan.quest://auth?code=$code&state="))
        assertNull(SignInReturn.stateOf("com.companionintelligence.scan.quest://auth?code=$code"))
    }

    @Test
    fun anythingElseIsNotAReturn() {
        // The phone app's scheme, the desktop app's, another host, no code, and codes of another shape.
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan://auth?code=$code"))
        assertNull(SignInReturn.codeOf("computer.ci.scan.desktop://auth?code=$code"))
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan.quest://other?code=$code"))
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan.quest://auth"))
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan.quest://auth?code="))
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan.quest://auth?code=${code}x"))
        assertNull(SignInReturn.codeOf("com.companionintelligence.scan.quest://auth?code=${code.dropLast(1)}!"))
        assertNull(SignInReturn.codeOf("https://scan.example/authenticate?code=$code"))
    }
}

class QuestSignInTest {
    private val https = HttpsTestServer()
    private val store = MemoryStore()
    private var now = 1_000_000L
    private val signIn = QuestSignIn(store, https.client, clockMs = { now }, random = SecureRandom())
    private val code = "c".repeat(43)
    private val back = "com.companionintelligence.scan.quest://auth?code=$code"

    @After
    fun tearDown() = https.close()

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun beginOpensTheServersSignInWithShellQuestAndTheChallenge() {
        val server = https.server.url("/scan/")
        val url = signIn.begin(server)!!
        assertEquals("/scan/authenticate/oidc", url.encodedPath)
        assertEquals("quest", url.queryParameter("shell"))
        val pending = store.pending!!
        assertEquals(Pkce.challengeOf(pending.verifier), url.queryParameter("challenge"))
        assertEquals(server.toString(), pending.server)
        assertTrue(signIn.waiting())
        // A-11: a state of the server's shape, kept with the verifier, and not the verifier itself.
        assertEquals(pending.state, url.queryParameter("state"))
        assertTrue(pending.state!!, Regex("^[A-Za-z0-9_-]{43}$").matches(pending.state!!))
        assertTrue(pending.state != pending.verifier)
        assertTrue("never in what may be logged", pending.verifier !in pending.toString() && pending.state!! !in pending.toString())
    }

    @Test
    fun aReturnWithAnotherStateIsIgnoredAndTheSignInWaitsOn() {
        signIn.begin(https.server.url("/"))
        val waiting = store.pending
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish("$back&state=${"x".repeat(43)}"))
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish("com.companionintelligence.scan.quest://auth?code=${"e".repeat(43)}&state="))
        assertEquals(waiting, store.pending)
        assertEquals("nothing reached the server", 0, https.server.requestCount)
    }

    @Test
    fun aReturnWithItsStateUsesTheVerifierUpWhateverTheServerSays() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state!!
        https.server.enqueue(json(200, """{"token":"signed.session.token","email":"person@example.com"}"""))
        assertEquals(QuestSignIn.Finished.SignedIn("person@example.com"), signIn.finish("$back&state=$state"))
        assertNull(store.pending)
        assertEquals("signed.session.token", store.session?.token)
    }

    @Test
    fun aReturnWithoutStateThatTheServerRefusesIsIgnoredAndTheRealOneStillFinishes() {
        signIn.begin(https.server.url("/"))
        val waiting = store.pending!!
        // A forged link: no state, and a code the server never issued.
        https.server.enqueue(json(400, """{"error":"Sign-in expired. Start again."}"""))
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish(back))
        assertEquals("the verifier is kept for the real return", waiting, store.pending)
        assertNull(store.session)
        // The real return, with the state the sign-in sent.
        https.server.enqueue(json(200, """{"token":"t2","email":null}"""))
        val real = "com.companionintelligence.scan.quest://auth?code=${"r".repeat(43)}&state=${waiting.state}"
        assertTrue(signIn.finish(real) is QuestSignIn.Finished.SignedIn)
        assertEquals("t2", store.session?.token)
        assertNull(store.pending)
    }

    @Test
    fun theReturnIsTradedForTheSessionTokenWithTheVerifier() {
        val server = https.server.url("/")
        signIn.begin(server)
        val verifier = store.pending!!.verifier
        https.server.enqueue(json(200, """{"token":"signed.session.token","email":"person@example.com","name":null}"""))

        val result = signIn.finish(back)
        assertEquals(QuestSignIn.Finished.SignedIn("person@example.com"), result)
        assertEquals(ShellSession("signed.session.token", server.toString(), "person@example.com"), store.session)
        assertNull("the verifier is used once", store.pending)

        val request = https.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/authenticate/shell/exchange", request.path)
        val body = Json.parseToJsonElement(request.body.readUtf8()) as JsonObject
        assertEquals(code, body["code"]!!.jsonPrimitive.content)
        assertEquals(verifier, body["verifier"]!!.jsonPrimitive.content)
    }

    @Test
    fun aReturnWhileAScanRunsIsHeldAndKeptOnceTheScanIsSaved() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state!!
        https.server.enqueue(json(200, """{"token":"held.session.token","email":"person@example.com"}"""))
        assertEquals(QuestSignIn.Finished.Held("person@example.com"), signIn.finish("$back&state=$state") { true })
        assertNull("not kept while the scan runs, so nothing of it is sent", store.session)
        assertNull("the sign-in is used up", store.pending)
        assertTrue(signIn.holding())
        // The scan is saved.
        assertEquals(QuestSignIn.Finished.SignedIn("person@example.com"), signIn.keepHeld())
        assertEquals("held.session.token", store.session?.token)
        assertFalse(signIn.holding())
        assertNull("kept once", signIn.keepHeld())
    }

    @Test
    fun aReturnWithoutStateWhileAScanRunsIsHeldAndUsesTheSignInUp() {
        signIn.begin(https.server.url("/"))
        https.server.enqueue(json(200, """{"token":"t-old-server","email":null}"""))
        assertEquals(QuestSignIn.Finished.Held(null), signIn.finish(back) { true })
        assertNull(store.session)
        assertNull("the server took the code", store.pending)
        assertTrue(signIn.holding())
    }

    @Test
    fun aSignInHeldForAScanIsDroppedBySigningOut() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state!!
        https.server.enqueue(json(200, """{"token":"held.session.token","email":"person@example.com"}"""))
        signIn.finish("$back&state=$state") { true }
        signIn.dropHeld()
        assertFalse(signIn.holding())
        assertNull(signIn.keepHeld())
        assertNull(store.session)
    }

    @Test
    fun aSignInHeldThatTheHeadsetCannotKeepSaysSo() {
        val unkept = UnkeptStore(keepsPending = true)
        val signIn = QuestSignIn(unkept, https.client, clockMs = { now }, random = SecureRandom())
        signIn.begin(https.server.url("/"))
        val state = unkept.pending!!.state!!
        https.server.enqueue(json(200, """{"token":"held.session.token","email":"person@example.com"}"""))
        assertTrue(signIn.finish("$back&state=$state") { true } is QuestSignIn.Finished.Held)
        val kept = signIn.keepHeld() as QuestSignIn.Finished.Failed
        assertTrue(kept.reason, kept.reason.contains("could not keep it (Android Keystore)"))
    }

    @Test
    fun aHeldSignInStaysHeldForAScanThatBeganBeforeItIsKept() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state!!
        https.server.enqueue(json(200, """{"token":"held.session.token","email":"person@example.com"}"""))
        signIn.finish("$back&state=$state") { true }
        // The scan was saved, and another began before the keep ran: the sign-in waits for that one in turn.
        assertNull(signIn.keepHeld { true })
        assertTrue(signIn.holding())
        assertNull("nothing of it is sent with that scan", store.session)
        assertEquals(QuestSignIn.Finished.SignedIn("person@example.com"), signIn.keepHeld { false })
        assertEquals("held.session.token", store.session?.token)
    }

    @Test
    fun aTokenWithALineBreakFailsTheSignInAndIsNeverKept() {
        // OkHttp's header check would refuse it in every request, quoting it on the panel and in logcat.
        signIn.begin(https.server.url("/"))
        https.server.enqueue(json(200, """{"token":"made-up\nsecret-part","email":"person@example.com"}"""))
        val result = signIn.finish("$back&state=${store.pending!!.state}") as QuestSignIn.Finished.Failed
        assertEquals("The sign-in did not finish: the server's token was not usable. Sign in again.", result.reason)
        assertNull(store.session)
        // Nor held for a scan, to be kept once it is saved.
        signIn.begin(https.server.url("/"))
        https.server.enqueue(json(200, """{"token":"made-up\u0000secret-part","email":"person@example.com"}"""))
        assertTrue(signIn.finish("${back.dropLast(1)}d&state=${store.pending!!.state}") { true } is QuestSignIn.Finished.Failed)
        assertFalse(signIn.holding())
        assertNull(signIn.keepHeld())
        assertNull(store.session)
    }

    @Test
    fun anExchangeThatThrowsSaysTheExceptionsClassAlone() {
        val throwing = https.client.newBuilder().addInterceptor {
            throw IllegalArgumentException("Unexpected char 0x0a at 26 in Authorization value: Bearer made-up\nsecret-part")
        }.build()
        val signIn = QuestSignIn(store, throwing, clockMs = { now }, random = SecureRandom())
        signIn.begin(https.server.url("/"))
        val result = signIn.finish("$back&state=${store.pending!!.state}") as QuestSignIn.Finished.Failed
        assertEquals("The sign-in did not finish (IllegalArgumentException)", result.reason)
        assertFalse(signIn.exchanging())
        assertNull(store.session)
    }

    @Test
    fun aRefusedExchangeSaysWhyAndKeepsNoSession() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state
        https.server.enqueue(json(400, """{"error":"Sign-in expired. Start again."}"""))
        val result = signIn.finish("$back&state=$state") as QuestSignIn.Finished.Failed
        assertTrue(result.reason, result.reason.contains("HTTP 400") && result.reason.contains("Sign-in expired"))
        assertNull(store.session)
        assertNull("a return with its state uses the sign-in up", store.pending)
    }

    @Test
    fun aReplayedCodeAStaleSignInAndALinkWithoutACodeChangeNothing() {
        signIn.begin(https.server.url("/"))
        https.server.enqueue(json(200, """{"token":"t1","email":null}"""))
        assertTrue(signIn.finish(back) is QuestSignIn.Finished.SignedIn)

        // The same return handed over again (an activity re-created with its old intent) is not a second sign-in.
        signIn.begin(https.server.url("/"))
        val waiting = store.pending
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish(back))
        assertEquals("the sign-in in progress is left as it was", waiting, store.pending)

        // A link any page could open, without a real code, cancels nothing either.
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish("com.companionintelligence.scan.quest://auth?code=nope"))
        assertEquals(waiting, store.pending)

        // A return after ten minutes is for a sign-in the app has given up on.
        now += QuestSignIn.PENDING_TTL_MS + 1
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish("com.companionintelligence.scan.quest://auth?code=${"d".repeat(43)}"))
        assertEquals("only the first sign-in reached the server", 1, https.server.requestCount)
    }

    @Test
    fun aReturnWithNoSignInWaitingIsIgnored() {
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish(back))
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun aSignInTheHeadsetCannotKeepDoesNotOpenTheBrowser() {
        val unkept = QuestSignIn(UnkeptStore(keepsPending = false), https.client, clockMs = { now })
        assertNull("its return could never finish", unkept.begin(https.server.url("/")))
        assertFalse(unkept.waiting())
    }

    @Test
    fun aSessionTheHeadsetCannotKeepIsAFailureThatSaysSo() {
        val unkeptStore = UnkeptStore(keepsPending = true)
        val unkept = QuestSignIn(unkeptStore, https.client, clockMs = { now })
        unkept.begin(https.server.url("/"))
        val state = unkeptStore.pending!!.state
        https.server.enqueue(json(200, """{"token":"test-token-made-up","email":"person@example.com"}"""))
        val result = unkept.finish("$back&state=$state") as QuestSignIn.Finished.Failed
        assertTrue(result.reason, result.reason.contains("could not keep it (Android Keystore)"))
        assertNull(unkeptStore.session)
    }

    @Test
    fun aReturnWithoutStateTheServerCouldNotAnswerKeepsTheSignInWaiting() {
        signIn.begin(https.server.url("/"))
        val waiting = store.pending!!
        https.server.enqueue(json(503, """{"error":"Starting up"}"""))
        val result = signIn.finish(back) as QuestSignIn.Finished.Failed
        assertTrue(result.reason, result.reason.contains("HTTP 503"))
        assertEquals("not a refusal of the code: the verifier is kept", waiting, store.pending)
        assertNull(store.session)

        // The real return, with its state, still signs in.
        https.server.enqueue(json(200, """{"token":"t4","email":null}"""))
        val real = "com.companionintelligence.scan.quest://auth?code=${"q".repeat(43)}&state=${waiting.state}"
        assertEquals(QuestSignIn.Finished.SignedIn(null), signIn.finish(real))
        assertEquals("t4", store.session?.token)
        assertNull(store.pending)
    }

    @Test
    fun aReturnWithAStateForASignInFromBeforeTheStateIsIgnored() {
        // A sign-in an earlier build began (it kept no state), and a return that carries one: not this sign-in's.
        val earlier = PendingSignIn("v".repeat(43), https.server.url("/").toString(), now, null)
        store.pending = earlier
        assertEquals(QuestSignIn.Finished.Ignored, signIn.finish("$back&state=${"x".repeat(43)}"))
        assertEquals(earlier, store.pending)
        assertEquals("nothing reached the server", 0, https.server.requestCount)
    }

    @Test
    fun useBrowserIsNotHeldUpByAReturnBeingTraded() {
        signIn.begin(https.server.url("/"))
        val state = store.pending!!.state
        val asked = CountDownLatch(1)
        val answer = CountDownLatch(1)
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                asked.countDown()
                answer.await(10, TimeUnit.SECONDS)
                return json(200, """{"token":"t5","email":null}""")
            }
        }
        val finished = AtomicReference<QuestSignIn.Finished>()
        val worker = Thread { finished.set(signIn.finish("$back&state=$state")) }.apply { start() }
        assertTrue(asked.await(10, TimeUnit.SECONDS))
        assertTrue("the panel says the sign-in is being finished", signIn.exchanging())

        // Use browser meanwhile returns at once: the exchange's HTTPS call holds no lock Use browser needs.
        val main = Executors.newSingleThreadExecutor()
        val again = try {
            main.submit(Callable { signIn.begin(https.server.url("/")) }).get(5, TimeUnit.SECONDS)
        } finally {
            answer.countDown()
            main.shutdown()
        }
        assertNotNull(again)
        worker.join(10_000)
        assertEquals(QuestSignIn.Finished.SignedIn(null), finished.get())
        assertFalse(signIn.exchanging())
        assertEquals("the new sign-in waits on", again!!.queryParameter("state"), store.pending?.state)
    }

    @Test
    fun theLatestTenCodesAreRemembered() {
        repeat(12) { i -> signIn.finish("com.companionintelligence.scan.quest://auth?code=${i.toString().padStart(43, 'k')}") }
        assertEquals(QuestSignIn.CODES_KEPT, store.seenCodes.size)
        assertEquals("11".padStart(43, 'k'), store.seenCodes.first())
    }

}

class SessionBearerTest {
    private val https = HttpsTestServer()
    private val store = MemoryStore()
    private val client = https.client.newBuilder().addInterceptor(SessionBearer(store)).build()

    @After
    fun tearDown() = https.close()

    private fun get(path: String, auth: String? = null) =
        client.newCall(
            Request.Builder().url(https.server.url(path)).apply { if (auth != null) header("Authorization", auth) }.build(),
        ).execute().use { it.code }

    @Test
    fun theTokenGoesToItsServerAndNoOtherOrigin() {
        store.session = ShellSession("tok", https.server.url("/").toString(), null)
        https.server.enqueue(MockResponse().setResponseCode(200))
        get("/sessions")
        assertEquals("Bearer tok", https.server.takeRequest().getHeader("Authorization"))

        // The same host on another port is another origin.
        val elsewhere = https.server.url("/").newBuilder().port(https.server.port + 1).build().toString()
        store.session = ShellSession("tok", elsewhere, null)
        https.server.enqueue(MockResponse().setResponseCode(200))
        get("/scans/a.splat.ply")
        assertNull(https.server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun aRequestsOwnAuthorizationIsKept() {
        store.session = ShellSession("tok", https.server.url("/").toString(), null)
        https.server.enqueue(MockResponse().setResponseCode(200))
        get("/sessions", auth = "Bearer other")
        assertEquals("Bearer other", https.server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun aRefusedTokenIsForgottenButARefusedAccountIsNot() {
        val mine = ShellSession("tok", https.server.url("/").toString(), "person@example.com")
        store.session = mine
        https.server.enqueue(MockResponse().setResponseCode(403))
        assertEquals(403, get("/sessions"))
        assertEquals("a 403 is the account, and a new sign-in would not change it", mine, store.session)
        https.server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(401, get("/sessions"))
        assertNull("a 401 is the token: it no longer signs in", store.session)
    }

    @Test
    fun aKeptTokenNoHeaderCanCarryIsNeverSent() {
        // Only a store that skipped AppSettings' check could hand one over: the request goes with none, and nothing throws.
        store.session = ShellSession("made-up\nsecret-part", https.server.url("/").toString(), "person@example.com")
        https.server.enqueue(MockResponse().setResponseCode(200))
        assertEquals(200, get("/sessions"))
        assertNull(https.server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun onlyATokenOfVisibleAsciiCanBeSent() {
        assertTrue(SessionBearer.sendable("eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxIn0.c2ln-_~+/="))
        for (bad in listOf(null, "", "made up", "made-up\n", "made-up\r", "made\tup", "made-up\u0000", "made-up\u007f", "made-úp")) {
            assertFalse(bad.toString(), SessionBearer.sendable(bad))
        }
    }

    @Test
    fun anUnnamedSessionIsKnownByAFingerprintOfItsTokenNeverTheToken() {
        val server = https.server.url("/").toString()
        val first = SessionBearer.unnamed(ShellSession("unnamed-token", server, null))!!
        assertTrue(first, Regex("^browser:[0-9a-f]{16}$").matches(first))
        assertEquals("the same session, the same sign-in", first, SessionBearer.unnamed(ShellSession("unnamed-token", server, null)))
        assertTrue("another session, another sign-in", first != SessionBearer.unnamed(ShellSession("another-token", server, null)))
        assertNull("a named one is known by its name", SessionBearer.unnamed(ShellSession("named-token", server, "person@example.com")))
    }

    @Test
    fun originsAreSchemeHostAndPort() {
        assertTrue(SessionBearer.sameOrigin("https://scan.example/scan/sessions".toHttpUrl(), "https://scan.example/scan/"))
        assertTrue(!SessionBearer.sameOrigin("https://scan.example:8443/sessions".toHttpUrl(), "https://scan.example/"))
        assertTrue(!SessionBearer.sameOrigin("https://other.example/sessions".toHttpUrl(), "https://scan.example/"))
        assertTrue(!SessionBearer.sameOrigin("https://scan.example/sessions".toHttpUrl(), "not a url"))
    }
}
