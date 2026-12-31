package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.ScanSignInNotRenewed
import com.companionintelligence.scan.quest.auth.SentAs
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.PrintWriter
import java.io.StringWriter
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/** The deletes the main page's Withdraw asks for, kept until the server confirms them: Withdrawals against a test server. */
class WithdrawalsTest {
    private class MemoryStore : WithdrawalStore {
        /** How many of the next writes throw, as a store that cannot write would. */
        var failingWrites = 0
        override var pendingDeletes: List<PendingDelete> = emptyList()
            set(value) {
                if (failingWrites > 0) {
                    failingWrites--
                    throw IllegalStateException("the store cannot write")
                }
                field = value
            }
    }

    private val https = HttpsTestServer()
    private val store = MemoryStore()
    private val server = https.server.url("/").toString()
    /** How the panel names [server]: host and port. */
    private val place = "localhost:${https.server.port}"

    /** The tasks handed to schedule, with their delays, run by hand. */
    private val scheduled = ArrayList<Pair<Long, () -> Unit>>()
    private val wall = 1_700_000_000_000L
    /** What Withdrawals logged as a warning, with the throwable as a log line starts it (its class, never its message). */
    private val warnings = ArrayList<String>()

    /** The throwables Withdrawals handed its warn, as Log.w writes them: first line, then stack. */
    private val printed = ArrayList<String>()

    @After
    fun tearDown() = https.close()

    private val guest = SentAs(server, null)
    private fun Withdrawals.view() = view(guest)
    private fun Withdrawals.withdraw(server: String, id: String) = withdraw(server, id, guest.localKey())

    private fun withdrawals(
        usable: Boolean = true,
        schedule: (Long, () -> Unit) -> Unit = { delay, task -> scheduled += delay to task },
        onClient: () -> Unit = {},
        client: () -> ScanServerClient = { https.scanClient() },
    ) = Withdrawals(
        store = store,
        clientFor = {
            onClient()
            if (usable && it == server) client().let { c -> if (c.sentAs == null) c.scanAs(null) else c } else null
        },
        schedule = schedule,
        clockMs = { wall },
        warn = { message, e ->
            warnings += "$message: $e"
            printed += StringWriter().also { e.printStackTrace(PrintWriter(it)) }.toString()
        },
    )

    private fun answer(code: Int, body: String = "{}") =
        https.server.enqueue(MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body))

    /** The route's own answers (server/session_deletion.ts, deleteSessionWithScans). */
    private fun deleted(id: String = "s1") = answer(200, """{"ok":true,"sessionId":"$id","scans":["kitchen.splat.ply"]}""")
    private fun notFound() = answer(404, """{"error":"Session not found"}""")

    /** Runs the first task waiting, and returns the delay it was scheduled with. */
    private fun runNext(): Long {
        val (delay, task) = scheduled.removeAt(0)
        task()
        return delay
    }

    @Test
    fun unownedLegacyDeletesStayPrivateAndDormantAcrossSignIns() {
        val old = PendingDelete(server, "legacy", wall)
        store.pendingDeletes = listOf(old)
        val login = https.scanClient().scanAs("bob@example.org")
        val w = withdrawals(client = { login })
        w.resume()
        assertTrue(w.view().waiting.isEmpty())
        assertTrue(w.view(null).waiting.isEmpty())
        assertTrue(w.view(login.sentAs).waiting.isEmpty())
        assertTrue(scheduled.isEmpty())
        assertEquals(0, https.server.requestCount)
        assertEquals(listOf(old), store.pendingDeletes)
    }

    @Test
    fun aPendingDeleteNeverUsesTheNextAccountsSignIn() {
        val original = https.scanClient().scanAs("alice@example.org")
        val next = https.scanClient().scanAs("bob@example.org")
        var current = next
        val w = withdrawals(client = { current })
        w.withdraw(server, "s1", original.sentAs!!.localKey())
        runNext()
        assertEquals(0, https.server.requestCount)
        assertEquals(401, store.pendingDeletes.single().lastStatus)
        assertTrue(w.view(next.sentAs).waiting.isEmpty())
        assertNull(w.view(next.sentAs).message)
        assertNull(w.view(next.sentAs).server)
        assertEquals(1, w.view(original.sentAs).waiting.size)
        assertTrue(scheduled.isEmpty())
        current = original
        deleted()
        withdrawals(client = { current }).resume()
        runNext()
        assertEquals(1, https.server.requestCount)
        assertTrue(store.pendingDeletes.isEmpty())
    }

    @Test
    fun aWithdrawalDeletesTheSessionAndEveryScanMadeFromIt() {
        deleted()
        val w = withdrawals()
        w.begin()
        w.withdraw(server, "s1")
        assertEquals(listOf(PendingDelete(server, "s1", wall, ownerKey = guest.localKey())), store.pendingDeletes)
        assertEquals(
            Withdrawals.View(withdrawing = true, server = server, unconfirmed = true, waiting = store.pendingDeletes, message = Withdrawals.DELETING),
            w.view(),
        )

        assertEquals("asked at once", 0L, runNext())
        val request = https.server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", request.method)
        assertEquals("/sessions/s1?withScans=1", request.path)

        assertTrue(store.pendingDeletes.isEmpty())
        val view = w.view()
        assertFalse(view.withdrawing)
        assertFalse(view.unconfirmed)
        assertTrue(view.waiting.isEmpty())
        assertEquals("names the server it deleted on", server, view.server)
        assertEquals("Consent withdrawn: this scan's frames and model are deleted on the server at $place.", view.message)
        assertTrue("nothing more is asked", scheduled.isEmpty())
    }

    @Test
    fun aSessionTheServerDoesNotHaveIsGoneToo() {
        notFound()
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(w.view().message!!.contains("are deleted on the server at $place"))
        assertTrue(scheduled.isEmpty())
    }

    @Test
    fun anAnswerThatIsNotTheRoutesOwnConfirmsNothingAndTheDeleteIsKept() {
        // A server from before the route answers its plain 404; one that ignores withScans, or something on the way,
        // a 200 without the scans; a redirect is not followed (it would turn the DELETE into a GET) and confirms nothing.
        for ((code, body) in listOf(404 to """{"error":"Not Found"}""", 200 to """{"ok":true}""", 204 to "", 302 to "")) {
            store.pendingDeletes = emptyList()
            scheduled.clear()
            https.server.enqueue(
                MockResponse().setResponseCode(code).setBody(body).apply { if (code == 302) setHeader("Location", "/elsewhere") },
            )
            val w = withdrawals()
            w.withdraw(server, "s1")
            runNext()
            assertEquals("$code", code, store.pendingDeletes.single().lastStatus)
            assertTrue("$code: noted as answered off the route", store.pendingDeletes.single().offRoute)
            val view = w.view()
            assertTrue("$code", view.unconfirmed)
            assertTrue("$code: ${view.message}", view.message!!.contains("does not confirm the delete"))
            assertTrue("$code: ${view.message}", view.message!!.contains("may be too old to delete scans"))
            assertTrue("$code: not asked again in this run on its own", scheduled.isEmpty())
            assertEquals("DELETE", https.server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        }
        assertEquals("the redirect was not followed", 4, https.server.requestCount)

        // The next resume asks again, and the route's own answer confirms it.
        deleted()
        val again = withdrawals()
        again.resume()
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
    }

    @Test
    fun aServerThatKeepsTheModelsIsNeverSaidToHaveDeletedThem() {
        // A server from before withScans: its delete takes the session's frames and answers without the scans, which it
        // keeps; asked again, it has no such session, and its 404 is in the route's own words.
        answer(200, """{"ok":true,"sessionId":"s1","bytes":482133}""")
        notFound()
        val w = withdrawals()
        w.begin()
        w.withdraw(server, "s1")
        runNext()
        assertEquals(PendingDelete(server, "s1", wall, ownerKey = guest.localKey(), lastStatus = 200, offRoute = true), store.pendingDeletes.single())
        assertTrue(w.view().message!!, w.view().message!!.contains("does not confirm the delete"))

        // The next resume (a sign-in, a discovery, a launch): the session is gone, which says nothing of the scans made from it.
        w.resume()
        runNext()
        assertTrue("asking again cannot help: it is settled", store.pendingDeletes.isEmpty())
        assertTrue(scheduled.isEmpty())
        val view = w.view()
        assertFalse(view.unconfirmed)
        assertEquals(
            "Consent withdrawn: this scan's frames are deleted on the server at $place, but it never confirmed that the scans " +
                "made from them are: it may be too old to delete them. Delete them on the server.",
            view.message,
        )
        assertFalse(view.message!!, view.message!!.contains("model are deleted"))
        assertEquals(listOf("s1"), view.framesOnly.map { it.sessionId })
        assertEquals(
            "On $place, a withdrawn scan's frames are deleted, but the server never confirmed deleting the scans made from them: " +
                "it may be too old to. Delete them on the server.",
            Withdrawals.describe(view.waiting, view.framesOnly),
        )
    }

    @Test
    fun aDeleteAnsweredOffTheRouteIsSettledInTheSameWordsAfterARestart() {
        store.pendingDeletes = listOf(PendingDelete(server, "s1", wall, ownerKey = guest.localKey(), lastStatus = 200, offRoute = true))
        // The same session withdrawn again keeps what its server answered: that is about the server, not the ask.
        withdrawals(usable = false, schedule = { _, _ -> }).withdraw(server, "s1")
        assertTrue(store.pendingDeletes.single().offRoute)

        notFound()
        val next = withdrawals()
        next.resume()
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
        assertNull("no withdrawal in this run: nothing under the rows", next.view().message)
        val details = Withdrawals.describe(next.view().waiting, next.view().framesOnly)!!
        assertTrue(details, details.endsWith("never confirmed deleting the scans made from them: it may be too old to. Delete them on the server."))
    }

    @Test
    fun anAskThatThrowsIsKeptAndAskedAgainWithTheGrowingWait() {
        deleted()
        // A token with a line break in it: OkHttp's header check throws an IllegalArgumentException, not an IOException.
        var throwing = true
        val broken = https.client.newBuilder().addInterceptor { chain ->
            if (throwing) {
                throwing = false
                chain.request().newBuilder().header("Authorization", "Bearer made-up\ntoken")
            }
            chain.proceed(chain.request())
        }.build()
        val w = withdrawals(client = { ScanServerClient(https.server.url("/"), broken) })
        w.begin()
        w.withdraw(server, "s1")
        runNext()
        assertEquals("kept, as an ask with no answer", 0, store.pendingDeletes.single().lastStatus)
        val view = w.view()
        assertFalse("the first ask is over: the badge leaves WITHDRAWING", view.withdrawing)
        assertTrue(view.unconfirmed)
        assertTrue(view.message!!, view.message!!.contains("has not confirmed the delete yet"))
        assertTrue(view.message!!, view.message!!.endsWith("Last answer: the delete could not be sent (IllegalArgumentException)."))
        assertEquals(1, warnings.size)
        assertTrue(warnings.single(), warnings.single().endsWith("java.lang.IllegalArgumentException"))
        // The token is in the exception's message, which goes neither to the panel nor to the log.
        for (text in listOf(view.message!!, warnings.single(), printed.single())) {
            assertFalse(text, text.contains("made-up") || text.contains("Bearer") || text.contains("Authorization"))
        }
        assertEquals("nothing reached the server", 0, https.server.requestCount)

        // One chain still: a resume meanwhile starts no second, and the retry waits the first step.
        w.resume()
        assertEquals(1, scheduled.size)
        assertEquals(500L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(w.view().message!!, w.view().message!!.contains("confirms now"))
    }

    @Test
    fun aDeleteThatWaitsForTheSignInsRenewalSaysSoInOneSentence() {
        val waits = https.client.newBuilder().addInterceptor { throw ScanSignInNotRenewed(received = false) }.build()
        val w = withdrawals(client = { ScanServerClient(https.server.url("/"), waits) })
        w.begin()
        w.withdraw(server, "s1")
        runNext()
        val message = w.view().message!!
        assertTrue(message, message.endsWith("Last answer: Your sign-in could not be renewed yet."))
        assertEquals("asked again by itself", 1, scheduled.size)
    }

    @Test
    fun anAskThatFailsOnTheHeadsetIsKeptAndAskedAgainOnTheSameChain() {
        // The DELETE went through, but keeping its answer threw: the ask ends with no verdict, the delete is kept as it was,
        // and the server's next answer settles it.
        deleted()
        notFound()
        val w = withdrawals()
        w.begin()
        w.withdraw(server, "s1")
        store.failingWrites = 1
        assertEquals(0L, runNext())
        assertEquals("kept as it was", listOf(PendingDelete(server, "s1", wall, ownerKey = guest.localKey())), store.pendingDeletes)
        val view = w.view()
        assertFalse("the first ask is over: the badge leaves WITHDRAWING", view.withdrawing)
        assertTrue(view.unconfirmed)
        assertTrue(view.message!!, view.message!!.contains("has not confirmed the delete yet"))
        assertTrue(view.message!!, view.message!!.endsWith("Last answer: the app failed while asking (IllegalStateException)."))
        assertEquals(1, warnings.size)
        assertTrue(warnings.single(), warnings.single().endsWith("IllegalStateException"))

        // Still queued: a resume meanwhile starts no second chain, and the next ask waits the first step.
        w.resume()
        assertEquals(1, scheduled.size)
        assertEquals(500L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(w.view().message!!, w.view().message!!.contains("confirms now"))
        assertTrue(scheduled.isEmpty())
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun anAcceptedDeleteIsAskedAgainUntilTheServerConfirmsIt() {
        // The route's own 202 (deleteSessionWithScans): it lists the scans it waits to delete.
        answer(202, """{"ok":true,"pending":true,"sessionId":"s1","scans":[{"filename":"kitchen.splat.ply","status":202}]}""")
        deleted()
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        assertEquals(listOf(PendingDelete(server, "s1", wall, ownerKey = guest.localKey(), lastStatus = 202)), store.pendingDeletes)
        assertTrue(w.view().message!!.contains("once the jobs using it have stopped"))
        assertFalse(w.view().withdrawing)
        assertTrue(w.view().unconfirmed)

        assertEquals(500L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertEquals(
            "Consent withdrawn: the server at $place confirms now that this scan's frames and model are deleted.",
            w.view().message,
        )
        assertTrue(scheduled.isEmpty())
    }

    @Test
    fun aDeleteAcceptedOffTheRouteIsNeverSaidToHaveDeletedTheModel() {
        // The frames' own route's 202 (a job reads them): no scans listed. Asked again, the session is gone, which says
        // nothing of the scans made from it.
        answer(202, """{"ok":true,"pending":true,"sessionId":"s1","running":[]}""")
        notFound()
        val w = withdrawals()
        w.begin()
        w.withdraw(server, "s1")
        runNext()
        assertEquals(PendingDelete(server, "s1", wall, ownerKey = guest.localKey(), lastStatus = 202, offRoute = true), store.pendingDeletes.single())
        assertTrue(w.view().message!!, w.view().message!!.contains("once the jobs using it have stopped"))

        assertEquals(500L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(scheduled.isEmpty())
        val view = w.view()
        assertTrue(view.message!!, view.message!!.startsWith("Consent withdrawn: this scan's frames are deleted on the server at $place, but"))
        assertFalse(view.message!!, view.message!!.contains("model are deleted"))
        assertEquals(listOf("s1"), view.framesOnly.map { it.sessionId })
    }

    @Test
    fun aDeleteWithNoAnswerIsAskedAgainWithAGrowingWait() {
        answer(503, """{"error":"busy"}""")
        answer(409, """{"error":"an upload is still made from this session"}""")
        answer(500)
        deleted()
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        val first = w.view().message!!
        assertTrue(first, first.contains("the server at $place has not confirmed the delete yet"))
        assertTrue(first, first.endsWith("Last answer: HTTP 503: busy."))
        assertEquals(503, store.pendingDeletes.single().lastStatus)

        assertEquals(500L, runNext())
        assertEquals("a later failure leaves the first words", first, w.view().message)
        assertEquals(409, store.pendingDeletes.single().lastStatus)
        assertEquals(1_000L, runNext())
        assertEquals(2_000L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(w.view().message!!.contains("confirms now"))
        assertEquals(4, https.server.requestCount)
    }

    @Test
    fun aDeleteThatNeedsASignInWaitsForOne() {
        answer(401, """{"error":"A Companion session is required"}""")
        deleted()
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        assertEquals(401, store.pendingDeletes.single().lastStatus)
        assertTrue(w.view().message!!.contains("the server at $place asks for sign-in before it deletes this scan"))
        assertTrue("not asked again on its own", scheduled.isEmpty())

        // After a sign-in (ImmersiveActivity.finishSignIn), or once a Portal discovery has ended, the delete is asked again.
        w.resume()
        assertEquals(0L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(w.view().message!!.contains("the server at $place confirms now"))
    }

    @Test
    fun aRefusedDeleteIsForgottenAndSaid() {
        answer(400, """{"error":"bad session id"}""")
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
        assertEquals("Consent withdrawn, but the server at $place refused to delete this scan (HTTP 400: bad session id).", w.view().message)
        assertTrue(scheduled.isEmpty())
    }

    @Test
    fun theDeletesWaitingAreAskedAgainAfterARestart() {
        // The first launch cannot reach the server: the delete is kept with no answer.
        val before = withdrawals(usable = false)
        before.withdraw(server, "s1")
        runNext()
        assertEquals(0, store.pendingDeletes.single().lastStatus)
        assertTrue(before.view().message!!.contains("the server's address is not usable"))
        scheduled.clear()

        // The next launch asks again for what was kept, once, however often it is told to.
        deleted()
        val after = withdrawals()
        assertEquals(Withdrawals.View(withdrawing = false, server = null, unconfirmed = false, waiting = store.pendingDeletes, message = null), after.view())
        after.resume()
        after.resume()
        assertEquals(1, scheduled.size)
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
        assertEquals("/sessions/s1?withScans=1", https.server.takeRequest(5, TimeUnit.SECONDS)!!.path)
        assertNull("no withdrawal in this run: nothing to say", after.view().message)
    }

    @Test
    fun aResumeWhileADeleteIsAskedOrWaitsStartsNoSecondChain() {
        answer(503)
        answer(503)
        deleted()
        lateinit var w: Withdrawals
        var resumes = 0
        // A resume (a sign-in, a discovery) lands while the ask is under way, and again while its retry waits.
        w = withdrawals(onClient = { if (resumes++ == 0) w.resume() })
        w.withdraw(server, "s1")
        w.resume()
        assertEquals("one ask scheduled", 1, scheduled.size)
        runNext()
        assertEquals("one retry, not two", 1, scheduled.size)
        w.resume()
        assertEquals(1, scheduled.size)
        assertEquals(500L, runNext())
        assertEquals(1_000L, runNext())
        assertTrue(store.pendingDeletes.isEmpty())
        assertTrue(scheduled.isEmpty())
        assertEquals(3, https.server.requestCount)
    }

    @Test
    fun theMessageFollowsTheLatestWithdrawalOnly() {
        answer(503, """{"error":"busy"}""")
        deleted("s2")
        deleted("s1")
        val w = withdrawals()
        w.begin()
        w.withdraw(server, "s1")
        runNext()
        assertTrue(w.view().unconfirmed)

        // A second scan is withdrawn: its own answer is the message, and the first's later one does not replace it.
        w.begin()
        w.withdraw(server, "s2")
        assertEquals(2, scheduled.size)
        scheduled.sortBy { it.first }
        runNext()
        val latest = "Consent withdrawn: this scan's frames and model are deleted on the server at $place."
        assertEquals(latest, w.view().message)
        runNext()
        assertEquals("the first scan's delete confirmed later says nothing here", latest, w.view().message)
        assertTrue(store.pendingDeletes.isEmpty())
        assertFalse(w.view().unconfirmed)
    }

    @Test
    fun theLatestWithdrawalIsNotUnconfirmedBecauseAnOlderOneWaits() {
        answer(401)
        deleted("s2")
        val w = withdrawals()
        w.withdraw(server, "s1")
        runNext()
        w.begin()
        w.withdraw(server, "s2")
        runNext()
        val view = w.view()
        assertFalse("this scan's delete is confirmed", view.unconfirmed)
        assertEquals(listOf("s1"), view.waiting.map { it.sessionId })
        assertTrue(view.message!!.contains("are deleted on the server at $place"))
    }

    @Test
    fun aDeleteTheClosingAppCannotScheduleIsKeptForTheNextLaunch() {
        val closing = withdrawals(schedule = { _, _ -> throw RejectedExecutionException("shut down") })
        closing.begin()
        closing.withdraw(server, "s1")
        assertEquals(listOf(PendingDelete(server, "s1", wall, ownerKey = guest.localKey())), store.pendingDeletes)
        assertFalse("no ask is under way", closing.view().withdrawing)
        closing.resume()
        assertEquals(0, https.server.requestCount)

        deleted()
        val next = withdrawals()
        next.resume()
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
    }

    @Test
    fun atMost64DeletesAreKeptTheOldestDroppedFirst() {
        val w = withdrawals(usable = false)
        for (n in 0..64) w.withdraw(server, "s$n")
        assertEquals(Withdrawals.MAX_DELETES, store.pendingDeletes.size)
        assertEquals("s1", store.pendingDeletes.first().sessionId)
        assertEquals("s64", store.pendingDeletes.last().sessionId)
    }

    @Test
    fun withdrawingTheSameSessionAgainKeepsOneDeleteAndOneChain() {
        answer(503)
        deleted()
        val w = withdrawals()
        w.withdraw(server, "s1")
        w.withdraw(server, "s1")
        assertEquals(1, store.pendingDeletes.size)
        assertEquals(1, scheduled.size)
        runNext()
        runNext()
        assertTrue(store.pendingDeletes.isEmpty())
    }

    @Test
    fun aWithdrawalThatSentNothingOnlySaysSo() {
        val w = withdrawals()
        w.begin()
        assertEquals("until the uploader says", Withdrawals.DELETING, w.view().message)
        w.nothingSent()
        assertEquals(Withdrawals.View.NONE.copy(message = Withdrawals.NOTHING_SENT), w.view())
        assertTrue(scheduled.isEmpty())
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun theDeletesWaitingAreDescribedByServer() {
        val other = "https://scan.example.org:5173/"
        val waiting = listOf(
            PendingDelete(server, "s1", wall, ownerKey = guest.localKey(), lastStatus = 401),
            PendingDelete(other, "s2", wall),
            PendingDelete(server, "s3", wall, lastStatus = 503),
            PendingDelete(other, "s4", wall, lastStatus = 200),
        )
        assertEquals(
            "Withdrawal not confirmed yet on $place: the frames and models of 2 scans (the server asks for a sign-in). " +
                "The app asks again until the server confirms, also after a restart.\n" +
                "Withdrawal not confirmed yet on scan.example.org:5173: the frames and models of 2 scans (the server's " +
                "answer, HTTP 200, does not confirm it). The app asks again until the server confirms, also after a restart.",
            Withdrawals.describe(waiting),
        )
        assertTrue(Withdrawals.describe(listOf(PendingDelete(other, "s2", wall)))!!.contains("a scan's frames and model (not asked yet)"))
        assertTrue(Withdrawals.describe(listOf(PendingDelete(other, "s2", wall, lastStatus = 0)))!!.contains("(no answer from the server)"))
        assertNull(Withdrawals.describe(emptyList()))
    }

    @Test
    fun eachStatusHasItsVerdictAsUnityReadsIt() {
        assertEquals(DeleteVerdict.DONE, DeleteVerdict.of(200))
        assertEquals(DeleteVerdict.DONE, DeleteVerdict.of(204))
        assertEquals(DeleteVerdict.DONE, DeleteVerdict.of(404))
        assertEquals(DeleteVerdict.ACCEPTED, DeleteVerdict.of(202))
        for (status in listOf(0, 408, 409, 429, 500, 502, 503)) assertEquals("$status", DeleteVerdict.TRY_AGAIN, DeleteVerdict.of(status))
        assertEquals(DeleteVerdict.WAITING, DeleteVerdict.of(401))
        assertEquals(DeleteVerdict.WAITING, DeleteVerdict.of(403))
        for (status in listOf(400, 405, 410, 413, 422)) assertEquals("$status", DeleteVerdict.REFUSED, DeleteVerdict.of(status))
    }

    @Test
    fun onlyTheRoutesOwnAnswerIsDone() {
        fun of(status: Int, route: Boolean = false) = DeleteVerdict.of(ScanServerClient.Deleted(status, "HTTP $status", route))
        assertEquals(DeleteVerdict.DONE, of(200, route = true))
        assertEquals(DeleteVerdict.DONE, of(404, route = true))
        assertEquals(DeleteVerdict.UNCONFIRMED, of(200))
        assertEquals(DeleteVerdict.UNCONFIRMED, of(204))
        assertEquals(DeleteVerdict.UNCONFIRMED, of(404))
        for (status in listOf(301, 302, 307, 308)) assertEquals("$status", DeleteVerdict.UNCONFIRMED, of(status))
        assertEquals(DeleteVerdict.ACCEPTED, of(202))
        assertEquals(DeleteVerdict.ACCEPTED, of(202, route = true))
        assertEquals(DeleteVerdict.WAITING, of(401))
        assertEquals(DeleteVerdict.TRY_AGAIN, of(0))
        assertEquals(DeleteVerdict.TRY_AGAIN, of(503))
        assertEquals(DeleteVerdict.REFUSED, of(400))
        // A delete its server once answered off the route: the route's 404 confirms the frames only, its 200 with the scans both.
        fun offRoute(status: Int, route: Boolean = true) =
            DeleteVerdict.of(ScanServerClient.Deleted(status, "HTTP $status", route), offRoute = true)
        assertEquals(DeleteVerdict.FRAMES_ONLY, offRoute(404))
        assertEquals(DeleteVerdict.DONE, offRoute(200))
        assertEquals(DeleteVerdict.UNCONFIRMED, offRoute(404, route = false))
        assertEquals(DeleteVerdict.UNCONFIRMED, offRoute(200, route = false))
        assertEquals(DeleteVerdict.TRY_AGAIN, offRoute(503, route = false))
    }

    @Test
    fun theWaitDoublesFromHalfASecondUpToAMinute() {
        assertEquals(listOf(500L, 1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L, 60_000L), (0..8).map(Withdrawals::retryMs))
        assertEquals(Withdrawals.MAX_RETRY_MS, Withdrawals.retryMs(1_000))
    }
}
