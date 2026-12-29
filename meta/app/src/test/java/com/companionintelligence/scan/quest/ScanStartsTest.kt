package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.upload.HttpsTestServer
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.ScanServerClient
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.Collections
import java.util.concurrent.TimeUnit

/**
 * Start's consent gate and Withdraw's target (ScanStarts), with the app's own ScanConsent and KeyframeUploader against a
 * test server: consent before the first frame leaves the headset, the scan's requests tagged with what it was given for,
 * and Withdraw reaching only what the current or last scan sent (review 2026-12-05, finding 17 and major 0; pass 4).
 */
class ScanStartsTest {
    private val https = HttpsTestServer()
    private val consent = ScanConsent(
        object : ScanConsent.Store {
            override var consentRecords: String? = null
        },
    )
    private val uploader = KeyframeUploader(sleeper = {})
    private val withdrawn: MutableList<String?> = Collections.synchronizedList(ArrayList())
    private val starts = ScanStarts(consent, uploader)
    private val server = https.server.url("/").toString()
    private val alice = "alice@example.org"

    init {
        uploader.onWithdrawn = { _, id -> withdrawn.add(id) }
    }

    @After
    fun tearDown() {
        uploader.close()
        https.close()
    }

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun awaitState(vararg states: KeyframeUploader.State): KeyframeUploader.Status {
        val deadline = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < deadline) {
            val s = uploader.status()
            if (s.state in states) return s
            Thread.sleep(10)
        }
        fail("never reached ${states.toList()}: ${uploader.status()}")
        error("unreachable")
    }

    /** A scan to the test server as [account], with consent granted first, opened as [session]. */
    private fun scanned(account: String? = alice, session: String = "sess-1") {
        consent.grant(server, account)
        https.server.enqueue(json(201, """{"sessionId":"$session"}"""))
        assertEquals(ScanStarts.Start.Started(ScanStarts.Grant(server, account)), starts.start(https.scanClient(), account))
        assertEquals(session, awaitState(KeyframeUploader.State.ACTIVE).sessionId)
    }

    @Test
    fun aRefusedFinalSaveHidesTheReviewEvenBeforeTheOwnerChanges() {
        scanned()
        val owner = SentAs(server, alice)
        assertFalse(starts.hideReviewIfNeeded { owner })
        https.server.enqueue(json(401, """{"error":"sign in"}"""))
        uploader.finish()
        assertTrue(awaitState(KeyframeUploader.State.FAILED).signInRequired)
        assertTrue(starts.hideReviewIfNeeded { owner })
        assertTrue(starts.reviewHidden)
        assertFalse(starts.hideReviewIfNeeded { owner })
        assertNull(starts.consentedFor)
        assertEquals(KeyframeUploader.Withdrawn.NOTHING_SENT, starts.withdraw())
        assertTrue(withdrawn.isEmpty())
        assertTrue(consent.isGranted(server, alice))
        assertEquals("sess-1", uploader.status().sessionId)
        assertEquals(ScanStarts.Start.Started(null), starts.startLocal { null })
        assertFalse(starts.reviewHidden)
    }

    @Test
    fun aSavedReviewIsNotTransferredToAnotherUserOnTheSameServer() {
        scanned()
        https.server.enqueue(https.finalized("sess-1", 0))
        uploader.finish()
        awaitState(KeyframeUploader.State.FINISHED)
        assertFalse(starts.hideReviewIfNeeded { SentAs(server, alice) })
        assertTrue(starts.hideReviewIfNeeded { SentAs(server, "another@example.org") })
        assertFalse(starts.hideReviewIfNeeded { null })
        assertTrue(starts.reviewHidden)
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun aWalkThatBeganPublicRemainsAvailable() {
        scanned(account = null)
        assertFalse(starts.hideReviewIfNeeded { null })
        assertFalse(starts.reviewHidden)
    }

    @Test
    fun anUnidentifiedSignInCannotBorrowAPublicOrAnotherLoginsApproval() {
        consent.grant(server, null)
        assertTrue(starts.start(https.scanClient(), null, "portal:first") is ScanStarts.Start.AskConsent)
        starts.answer(true)
        assertTrue(starts.start(https.scanClient(), null, "portal:second") is ScanStarts.Start.AskConsent)
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun anUngrantedServerAndAccountAreAskedAboutAndNothingIsOpened() {
        val start = starts.start(https.scanClient(), alice)
        assertEquals(ScanStarts.Start.AskConsent(ScanStarts.Grant(server, alice)), start)
        assertEquals(ScanStarts.Grant(server, alice), starts.asking)
        assertEquals(KeyframeUploader.State.IDLE, uploader.status().state)
        assertNull("no POST /sessions", https.server.takeRequest(300, TimeUnit.MILLISECONDS))
    }

    @Test
    fun notNowSendsNothingAndGrantsNothing() {
        starts.start(https.scanClient(), alice)
        assertEquals(ScanStarts.Grant(server, alice), starts.answer(allowed = false))
        assertNull(starts.asking)
        assertFalse(consent.isGranted(server, alice))
        assertNull("a second answer finds nothing asked", starts.answer(allowed = true))
        assertFalse(consent.isGranted(server, alice))
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun allowGrantsExactlyWhatWasAskedAndTheNextStartOpensTheSession() {
        starts.start(https.scanClient(), alice)
        starts.answer(allowed = true)
        assertTrue(consent.isGranted(server, alice))
        assertFalse("another account on the same server is asked", consent.isGranted(server, "bob@example.org"))
        assertFalse("the same account on another server is asked", consent.isGranted("https://scan.example.org:5173/", alice))

        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        assertEquals(ScanStarts.Start.Started(ScanStarts.Grant(server, alice)), starts.start(https.scanClient(), alice))
        assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
        assertEquals(ScanStarts.Grant(server, alice), starts.consentedFor)
    }

    @Test
    fun aStartAsAnotherAccountAfterAllowIsAskedAgain() {
        starts.start(https.scanClient(), alice)
        starts.answer(allowed = true)
        // Signed in as someone else meanwhile: the page asks again, for them.
        assertEquals(ScanStarts.Start.AskConsent(ScanStarts.Grant(server, "bob@example.org")), starts.start(https.scanClient(), "bob@example.org"))
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun withdrawWithdrawsTheConsentTheScanRanUnderAndDeletesItsSession() {
        scanned()
        assertEquals(KeyframeUploader.Withdrawn.DELETING, starts.withdraw())
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        assertFalse("the next scan asks again", consent.isGranted(server, alice))
    }

    @Test
    fun aScanThatSendsNothingMakesWithdrawForgetTheLastScan() {
        scanned()
        https.server.enqueue(https.finalized("sess-1", 0))
        uploader.finish()
        awaitState(KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)

        // A local dataset alone, then Withdraw during it: nothing of the last scan is withdrawn or deleted.
        assertEquals(ScanStarts.Start.Started(null), starts.startLocal { null })
        assertNull(starts.consentedFor)
        assertEquals(KeyframeUploader.Withdrawn.NOTHING_SENT, starts.withdraw())
        assertTrue(withdrawn.isEmpty())
        assertTrue("the last scan's consent stands", consent.isGranted(server, alice))
    }

    @Test
    fun aStartRefusedWhileTheLastScanIsSentLeavesWithdrawOnTheLastScan() {
        scanned()
        // The last scan is still open: neither a local scan nor another server scan starts, and nothing is forgotten.
        var captureStarted = false
        assertEquals(ScanStarts.Start.Busy, starts.startLocal { captureStarted = true; null })
        assertFalse("the capture is not started either", captureStarted)
        consent.grant(server, "bob@example.org")
        assertEquals(ScanStarts.Start.Busy, starts.start(https.scanClient(), "bob@example.org"))
        assertEquals(ScanStarts.Grant(server, alice), starts.consentedFor)

        assertEquals(KeyframeUploader.Withdrawn.DELETING, starts.withdraw())
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        assertFalse(consent.isGranted(server, alice))
        assertTrue("bob's consent was never used", consent.isGranted(server, "bob@example.org"))
    }

    @Test
    fun aLocalScanTheCameraRefusesLeavesWithdrawOnTheLastScan() {
        scanned()
        https.server.enqueue(https.finalized("sess-1", 0))
        uploader.finish()
        awaitState(KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)

        // The camera closed between the check and the start: nothing started, so the last scan is still Withdraw's.
        assertEquals(ScanStarts.Start.Refused("The camera is not open yet"), starts.startLocal { "The camera is not open yet" })
        assertEquals(ScanStarts.Grant(server, alice), starts.consentedFor)
        assertEquals("sess-1", uploader.status().sessionId)
        assertEquals(KeyframeUploader.Withdrawn.DELETING, starts.withdraw())
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        assertFalse(consent.isGranted(server, alice))
    }

    @Test
    fun aScansRequestsCarryTheServerAndAccountItsConsentWasGivenFor() {
        val tags: MutableList<SentAs?> = Collections.synchronizedList(ArrayList())
        val tagged = https.client.newBuilder().addInterceptor { chain ->
            tags += chain.request().tag(SentAs::class.java)
            chain.proceed(chain.request())
        }.build()
        consent.grant(server, alice)
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        assertEquals(ScanStarts.Start.Started(ScanStarts.Grant(server, alice)), starts.start(ScanServerClient(https.server.url("/"), tagged), alice))
        awaitState(KeyframeUploader.State.ACTIVE)
        https.server.enqueue(https.finalized("sess-1", 0))
        uploader.finish()
        awaitState(KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        // The open and the finalize: SessionBearer sends them with Ana's sign-in for this server, or none.
        assertEquals(listOf<SentAs?>(SentAs(server, alice), SentAs(server, alice)), tags.toList())
    }

    @Test
    fun aScanToAnotherServerAsksForConsentAgain() {
        // Allowed for the address typed in Settings; then the account's own Scan server answers and is the one in use.
        val typed = https.scanClient("/")
        val accounts = HttpsTestServer()
        try {
            val accountServer = accounts.scanClient("/")
            consent.grant(typed.baseUrl.toString(), alice)
            val choice = ServerChoice.of(typed.baseUrl.toString(), accountServer.baseUrl.toString())
            assertEquals(accountServer.baseUrl, choice.baseUrl)
            val grant = ScanStarts.Grant(accountServer.baseUrl.toString(), alice)
            assertEquals(ScanStarts.Start.AskConsent(grant), starts.start(accountServer, alice))
            assertEquals(KeyframeUploader.State.IDLE, uploader.status().state)
            assertEquals("nothing is sent to either", 0, https.server.requestCount + accounts.server.requestCount)
        } finally {
            accounts.close()
        }
    }

    @Test
    fun aScanBegunWithASignInThatNamesNoOneIsTaggedWithThatSignInOnly() {
        val tags: MutableList<SentAs?> = Collections.synchronizedList(ArrayList())
        val tagged = https.client.newBuilder().addInterceptor { chain ->
            tags += chain.request().tag(SentAs::class.java)
            chain.proceed(chain.request())
        }.build()
        consent.grant(server, null)
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        val target = ScanServerClient(https.server.url("/"), tagged)
        assertTrue(starts.start(target, null, "browser:0123456789abcdef") is ScanStarts.Start.AskConsent)
        assertEquals(0, https.server.requestCount)
        starts.answer(true)
        assertTrue(starts.start(target, null, "browser:0123456789abcdef") is ScanStarts.Start.Started)
        awaitState(KeyframeUploader.State.ACTIVE)
        val tag = tags.single()!!
        assertEquals(SentAs(server, null, "browser:0123456789abcdef"), tag)
        // SessionBearer sends it with that sign-in, and with no other that arrives during it, named or not.
        assertTrue(tag.allows(null, "browser:0123456789abcdef"))
        assertFalse(tag.allows(null, "browser:fedcba9876543210"))
        assertFalse(tag.allows(null, "portal:1"))
        assertFalse(tag.allows(alice, null))
        // A scan begun with no sign-in gets none at all.
        assertFalse(SentAs(server, null).allows(null, null))
        assertFalse(SentAs(server, null).allows(null, "portal:1"))
        assertFalse(SentAs(server, null).allows(alice, null))
    }

    @Test
    fun startWaitsForTheLookUpRatherThanScanToTheTypedServer() {
        // Unity's Start_WaitsForTheLookUp_RatherThanScanToTheTypedServer: signed in, an address typed in Settings that could
        // take the scan, and the account's Scan server still being looked for when Start is pressed.
        val typed = https.scanClient("/")
        val accounts = HttpsTestServer()
        try {
            val accountServer = accounts.scanClient("/")
            consent.grant(typed.baseUrl.toString(), alice)
            consent.grant(accountServer.baseUrl.toString(), alice)
            var found: String? = null
            var lookingUp = true
            var clock = 0L
            val wait = StartWait(
                clockMs = { clock },
                now = { StartWait.Now(finishing = false, signedIn = true, serverFound = found != null, lookingUp = lookingUp, typedUsable = true) },
                // As ImmersiveActivity.startNow: the server chosen at the moment it starts.
                start = {
                    val choice = ServerChoice.of(typed.baseUrl.toString(), found)
                    starts.start(if (choice.found) accountServer else typed, alice)
                },
            )
            wait.press()
            assertTrue(wait.waiting)
            clock += StartWait.MAX_LOOK_UP_WAIT_MS - 1
            wait.tick()
            assertEquals(KeyframeUploader.State.IDLE, uploader.status().state)
            assertEquals("no session is opened on the typed server", 0, https.server.requestCount)
            // The look-up ends with the account's server answering: the scan goes there.
            accounts.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
            found = accountServer.baseUrl.toString()
            lookingUp = false
            wait.tick()
            assertFalse(wait.waiting)
            assertEquals("sess-1", awaitState(KeyframeUploader.State.ACTIVE).sessionId)
            assertEquals("/sessions", accounts.server.takeRequest(5, TimeUnit.SECONDS)!!.path)
            assertEquals("nothing reached the typed server", 0, https.server.requestCount)
        } finally {
            uploader.withdraw()
            accounts.close()
        }
    }
}

/**
 * Start's wait (StartWait), as Unity's ScanAccountServerTests: for a sign-in being finished, and for the look-up of the
 * account's Scan server, ten seconds at most while a typed address could take the scan.
 */
class StartWaitTest {
    private var clock = 1_000L
    private var now = StartWait.Now(finishing = false, signedIn = true, serverFound = false, lookingUp = true, typedUsable = true)
    private var started = 0
    private val wait = StartWait({ clock }, { now }, { started++ })

    @Test
    fun aStartWithNothingToWaitForStartsAtOnce() {
        now = now.copy(lookingUp = false)
        wait.press()
        assertEquals(1, started)
        assertFalse(wait.waiting)
        // Signed out, or the account's server known already: nothing to wait for either.
        now = now.copy(lookingUp = true, signedIn = false)
        wait.press()
        now = now.copy(signedIn = true, serverFound = true)
        wait.press()
        assertEquals(3, started)
    }

    @Test
    fun startWaitsForTheLookUpNoLongerThanItsTimeWithATypedServerToFallBackTo() {
        wait.press()
        assertTrue(wait.waiting)
        wait.press()
        clock += StartWait.MAX_LOOK_UP_WAIT_MS - 1
        wait.tick()
        assertEquals("a second press starts nothing, nor does the wait before its time", 0, started)
        clock += 1
        wait.tick()
        assertEquals("the Portal kept nobody from scanning: the typed address takes it", 1, started)
        assertFalse(wait.waiting)
        wait.tick()
        assertEquals("started once", 1, started)
    }

    @Test
    fun withNoTypedServerStartWaitsForAsLongAsTheLookUpIsOut() {
        now = now.copy(typedUsable = false)
        wait.press()
        clock += 60_000
        wait.tick()
        assertEquals(0, started)
        assertTrue(wait.waiting)
        now = now.copy(lookingUp = false)
        wait.tick()
        assertEquals("the look-up ended: Start goes with what it found, or says why not", 1, started)
    }

    @Test
    fun startWaitsForASignInBeingFinishedThenForItsLookUpsWholeTime() {
        // The consent page's Allow while a sign-in held for the scan just saved is being kept.
        now = now.copy(finishing = true, lookingUp = false)
        wait.press()
        clock += 30_000
        wait.tick()
        assertEquals(0, started)
        // Kept: its servers are looked for, and the ten seconds count from now, not from the press.
        now = now.copy(finishing = false, lookingUp = true)
        clock += StartWait.MAX_LOOK_UP_WAIT_MS - 1
        wait.tick()
        assertEquals(0, started)
        clock += 1
        wait.tick()
        assertEquals(1, started)
    }

    @Test
    fun aPauseForgetsTheStartThatWaits() {
        wait.press()
        wait.cancel()
        assertFalse(wait.waiting)
        now = now.copy(lookingUp = false)
        wait.tick()
        assertEquals(0, started)
    }
}
