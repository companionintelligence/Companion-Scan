package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.ControlPanel
import com.companionintelligence.scan.quest.PanelFixtures
import com.companionintelligence.scan.quest.PanelStatus
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomCapture
import com.companionintelligence.scan.quest.scene.RoomPlane
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.PrintWriter
import java.io.StringWriter
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class KeyframeUploaderTest {
    private val https = HttpsTestServer()
    private val sleeps: MutableList<Long> = Collections.synchronizedList(ArrayList())
    private var uploader: KeyframeUploader? = null

    @After
    fun tearDown() {
        uploader?.close()
        https.close()
    }

    private fun newUploader(maxQueued: Int = 4, drainMs: Long = 5_000) =
        KeyframeUploader(maxQueuedFrames = maxQueued, drainTimeoutMs = drainMs, sleeper = { sleeps.add(it) }).also { uploader = it }

    private fun json(code: Int, body: String = "{}") =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun awaitState(
        u: KeyframeUploader,
        vararg states: KeyframeUploader.State,
        timeoutMs: Long = 15_000,
    ): KeyframeUploader.Status {
        val started = System.nanoTime()
        while (System.nanoTime() - started < TimeUnit.MILLISECONDS.toNanos(timeoutMs)) {
            val s = u.status()
            if (s.state in states) return s
            Thread.sleep(10)
        }
        fail("uploader never reached ${states.toList()}; status ${u.status()}")
        error("unreachable")
    }

    private fun metaIndex(request: RecordedRequest): Int {
        val body = request.body.readUtf8()
        val start = body.indexOf("{\"index\"")
        val text = body.substring(start, body.indexOf('}', start) + 1)
        return (Json.parseToJsonElement(text) as JsonObject)["index"]!!.jsonPrimitive.int
    }

    @Test
    fun questionsRequireTheActiveUploadAndItsOriginalSignIn() {
        holdingServer()
        val u = newUploader()
        val client = https.scanClient().scanAs("me@example.org")
        assertEquals(null, u.questionOwner())
        assertTrue(u.start(client))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertEquals(client.sentAs, u.questionOwner())
        u.finish()
        assertEquals(null, u.questionOwner())
        awaitState(u, KeyframeUploader.State.FINISHED)
        assertTrue(u.start(https.scanClient().scanAs(null)))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertEquals(null, u.questionOwner())
        u.withdraw()
        assertEquals(null, u.questionOwner())
    }

    @Test
    fun savedQuestionsWaitForTheConfirmedHttpsWalkAndExpireOnWithdrawal() {
        https.server.enqueue(json(201, """{"sessionId":"saved-1"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(https.finalized("saved-1", 1))
        val u = newUploader()
        val client = https.scanClient("/team/").scanAs("first@example.org")
        assertTrue(u.start(client))
        val active = awaitState(u, KeyframeUploader.State.ACTIVE)
        val owner = requireNotNull(u.questionOwner())
        assertTrue(u.offer(byteArrayOf(1)) { index -> """{"index":$index,"epoch":7}""" })
        val counts = WalkCounts(emptyList(), true, null)
        val saved = SavedAsk(owner, "approved", requireNotNull(active.sessionId), 6L, 7, 0, counts)
        fun ready(status: KeyframeUploader.Status) =
            saved.sameWalk(owner, "approved", 6L, 7, status, false) && saved.verified(status)
        assertFalse(ready(active))
        u.finish()
        assertEquals(null, u.questionOwner())
        val confirmed = awaitState(u, KeyframeUploader.State.FINISHED)
        assertTrue(ready(confirmed))
        assertEquals(1, confirmed.sent)
        assertEquals(3, https.server.requestCount)
        u.withdraw()
        assertFalse(ready(u.status()))
    }

    @Test
    fun aPinchedObjectsPictureGoesOnlyToTheActiveWalksServer() {
        holdingServer()
        val u = newUploader()
        assertEquals(null, u.walkOwner())
        val signedOut = https.scanClient().scanAs(null)
        assertTrue(u.start(signedOut))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertEquals("a server with sign-in off still takes it", signedOut.sentAs, u.walkOwner())
        u.finish()
        assertEquals(null, u.walkOwner())
        awaitState(u, KeyframeUploader.State.FINISHED)
        assertTrue(u.start(https.scanClient().scanAs("me@example.org")))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        u.withdraw()
        assertEquals(null, u.walkOwner())
    }

    @Test
    fun finishCannotPassTheLastReservedFrameOfAReviewedRoom() {
        val planes = listOf(RoomPlane(-1, "Floor", listOf(Vec3.ZERO, Vec3.X, Vec3.X + Vec3.Z, Vec3.Z)))
        val approved = RoomCapture.begin(7, planes)!!.snapshot(7, planes)!!.approve(true, 7, true)!!
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(json(200,
            """{"sessionId":"sess-1","keyframeCount":1,"finalizedAt":"2026-12-15T10:30:00.000Z","roomPlaneCount":1,"roomPlaneStatus":"saved"}"""))
        val u = newUploader()
        assertTrue(u.start(https.scanClient()))
        // Force Stop into exactly the gap between reserving the frame and publishing its metadata.
        assertTrue(u.offer(byteArrayOf(1)) { index ->
            u.finish(approved)
            u.finish()
            """{"index":$index,"epoch":7}"""
        })
        assertEquals("/sessions", https.server.takeRequest(5, TimeUnit.SECONDS)?.path)
        assertEquals("/sessions/sess-1/keyframes", https.server.takeRequest(5, TimeUnit.SECONDS)?.path)
        val finalize = https.server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/sessions/sess-1/finalize", finalize.path)
        assertEquals(approved.document(), (Json.parseToJsonElement(finalize.body.readUtf8()) as JsonObject)["room"])
        val status = awaitState(u, KeyframeUploader.State.FINISHED)
        assertEquals(1, status.sent)
        assertEquals(0, status.queued)
        assertTrue(status.room!!.complete)
    }

    @Test
    fun failedMetadataReleasesTheReservationExactlyOnceBeforeFinalize() {
        holdingServer()
        val u = newUploader()
        assertTrue(u.start(https.scanClient()))
        assertFalse(u.offer(byteArrayOf(1)) {
            u.finish()
            throw IllegalArgumentException("bad metadata")
        })
        val status = awaitState(u, KeyframeUploader.State.FINISHED)
        assertEquals(1, status.failed)
        assertEquals(0, status.queued)
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun aStalledReservationCannotHoldFinalizeOrSendAfterTheDeadline() {
        holdingServer()
        val u = newUploader(drainMs = 100)
        assertTrue(u.start(https.scanClient()))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertFalse(u.offer(byteArrayOf(1)) {
            u.finish()
            val status = awaitState(u, KeyframeUploader.State.FINISHED, timeoutMs = 3000)
            assertEquals(0, status.queued)
            assertEquals(1, status.failed)
            """{"index":$it}"""
        })
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun withdrawalReleasesTheWorkerEvenWhenThePreviousMetadataNeverFinishes() {
        holdingServer()
        val u = newUploader()
        val client = https.scanClient()
        assertTrue(u.start(client))
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertFalse(u.offer(byteArrayOf(1)) {
            u.finish()
            assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
            assertTrue(u.start(client))
            awaitState(u, KeyframeUploader.State.ACTIVE, timeoutMs = 3000)
            """{"index":$it}"""
        })
        assertEquals(0, u.status().queued)
        assertEquals(0, u.status().failed)
        assertEquals(2, https.server.requestCount)
    }

    @Test
    fun opensSendsInOrderAndFinalizes() {
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":1}"""))
        https.server.enqueue(https.finalized("sess-1", 2))
        val u = newUploader()
        assertTrue(u.start(https.scanClient()))
        assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertTrue(u.offer(byteArrayOf(2)) { i -> """{"index":$i}""" })
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(KeyframeUploader.State.FINISHED, status.state)
        assertEquals(2, status.sent)
        assertTrue(status.finalized)
        assertEquals("sess-1", status.sessionId)

        assertEquals("/sessions", https.server.takeRequest().path)
        val first = https.server.takeRequest()
        assertEquals("/sessions/sess-1/keyframes", first.path)
        assertEquals(0, metaIndex(first))
        assertEquals(1, metaIndex(https.server.takeRequest()))
        assertEquals("/sessions/sess-1/finalize", https.server.takeRequest().path)
    }

    @Test
    fun aFinalizeThatLostAcknowledgedFramesCannotReportSaved() {
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(https.finalized("sess-1", 0))
        val u = newUploader()
        u.start(https.scanClient())
        assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        u.finish()
        val result = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(KeyframeUploader.State.FAILED, result.state)
        assertFalse(result.finalized)
        assertEquals("sess-1", result.sessionId)
        assertTrue(result.lastError.orEmpty().contains("keyframe"))
    }

    @Test
    fun onlyAConfirmedPhotoAdvancesGuidanceOnceEvenAfterRetries() {
        https.server.enqueue(json(201, """{"sessionId":"sess-8"}"""))
        https.server.enqueue(json(413, """{"error":"keyframe exceeds 1000 bytes","maxBytes":1000}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":42}"""))
        https.server.enqueue(json(503))
        https.server.enqueue(json(200, """{"ok":true,"index":2}"""))
        https.server.enqueue(https.finalized("sess-8", 1))
        val u = newUploader()
        val views = Collections.synchronizedList(mutableListOf<Int>())
        u.start(https.scanClient())
        repeat(3) { shot ->
            assertTrue(u.offer(byteArrayOf(1), onAcknowledged = { views.add(shot) }) { i -> """{"index":$i}""" })
        }
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(1, status.sent)
        assertEquals(2, status.failed)
        assertEquals(listOf(2), views)
    }

    @Test
    fun retriesWithExponentialBackoff() {
        https.server.enqueue(json(201, """{"sessionId":"sess-2"}"""))
        https.server.enqueue(json(503))
        https.server.enqueue(json(503))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(https.finalized("sess-2", 1))
        val u = newUploader()
        u.start(https.scanClient())
        u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(1, status.sent)
        assertEquals(0, status.failed)
        assertEquals(listOf(500L, 1000L), sleeps.toList())
        assertEquals(5, https.server.requestCount)
    }

    @Test
    fun aServerWithSignInOnStopsTheCapture() {
        https.server.enqueue(json(401, """{"error":"A Companion session is required"}"""))
        val u = newUploader()
        u.start(https.scanClient())
        val status = awaitState(u, KeyframeUploader.State.FAILED)
        assertTrue(status.signInRequired)
        assertEquals(ScanServerClient.SIGN_IN_MESSAGE, status.lastError)
        assertFalse("nothing more is accepted", u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertEquals("no retries for a 4xx", 1, https.server.requestCount)
    }

    @Test
    fun theWebClientsNumbersAreTheDefaults() {
        // src/capture/keyframes.ts: maxQueue 3, UPLOAD_RETRIES 3. A fourth frame offered while three wait is skipped.
        val u = KeyframeUploader(sleeper = { sleeps.add(it) }).also { uploader = it }
        https.server.enqueue(json(201, """{"sessionId":"sess-7"}""").setBodyDelay(2, java.util.concurrent.TimeUnit.SECONDS))
        u.start(https.scanClient())
        repeat(3) { assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }) }
        assertFalse(u.hasRoom())
        assertFalse(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertEquals(1, u.status().skipped)
    }

    @Test
    fun aFrameOverTheFrameCapIsSkippedAndTheCaptureGoesOn() {
        // The server names the cap it hit: a body this size cannot be under a 1000-byte cap, so it was this frame (FN-168).
        https.server.enqueue(json(201, """{"sessionId":"sess-8"}"""))
        https.server.enqueue(json(413, """{"error":"keyframe exceeds 1000 bytes","maxBytes":1000}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":1}"""))
        https.server.enqueue(https.finalized("sess-8", 1))
        val u = newUploader()
        u.start(https.scanClient())
        u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }
        val deadline = System.currentTimeMillis() + 15_000
        while (u.status().failed == 0 && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue("the next frame is still taken", u.hasRoom())
        assertTrue(u.offer(byteArrayOf(2)) { i -> """{"index":$i}""" })
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(KeyframeUploader.State.FINISHED, status.state)
        assertEquals(1, status.sent)
        assertEquals(1, status.failed)
        assertEquals(4, https.server.requestCount)
    }

    @Test
    fun threeRefusedFramesInARowEndTheOffersEvenWithoutALimitNamed() {
        https.server.enqueue(json(201, """{"sessionId":"sess-9"}"""))
        repeat(3) { https.server.enqueue(json(413, """{"error":"too large"}""")) }
        https.server.enqueue(https.finalized("sess-9", 0))
        val u = newUploader()
        u.start(https.scanClient())
        repeat(3) { assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }) }
        val deadline = System.currentTimeMillis() + 15_000
        while (u.status().failed < 3 && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertFalse(u.hasRoom())
        u.finish()
        assertEquals(KeyframeUploader.State.FINISHED, awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED).state)
    }

    @Test
    fun aRefusedAccountIsSaidSo() {
        https.server.enqueue(json(403, """{"error":"Not authorized for this scanner"}"""))
        val u = newUploader()
        u.start(https.scanClient())
        val status = awaitState(u, KeyframeUploader.State.FAILED)
        assertTrue(status.signInRequired)
        assertEquals(ScanServerClient.NOT_ALLOWED_MESSAGE, status.lastError)
    }

    @Test
    fun aFullSessionStopsOfferingButStillFinalizes() {
        // The session's byte budget names its own limit, which a one-byte frame is far under: nothing later would fit.
        https.server.enqueue(json(201, """{"sessionId":"sess-3"}"""))
        https.server.enqueue(json(413, """{"error":"session keyframes would exceed 2147483648 bytes","maxBytes":2147483648}"""))
        https.server.enqueue(https.finalized("sess-3", 0))
        val u = newUploader()
        u.start(https.scanClient())
        u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }
        val deadline = System.currentTimeMillis() + 15_000
        while (u.status().failed == 0 && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertFalse(u.hasRoom())
        assertFalse(u.offer(byteArrayOf(2)) { i -> """{"index":$i}""" })
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals(KeyframeUploader.State.FINISHED, status.state)
        assertTrue(status.lastError!!.contains("would exceed"))
        assertEquals(3, https.server.requestCount)
    }

    @Test
    fun theIndexStopsAt1999() {
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/sessions" -> json(201, """{"sessionId":"sess-4"}""")
                "/sessions/sess-4/keyframes" -> json(200, """{"ok":true,"index":${metaIndex(request)}}""")
                "/sessions/sess-4/finalize" -> https.finalized("sess-4", 2000)
                else -> json(404)
            }
        }
        // 2000 frames queued at once drain for longer than a capture's 5 s: this test is of the index, so its drain is long.
        val drainMs = 120_000L
        val u = newUploader(maxQueued = 2_100, drainMs = drainMs)
        u.start(https.scanClient())
        val indexes = ArrayList<Int>()
        repeat(KeyframeMeta.MAX_INDEX + 1) {
            assertTrue(u.offer(byteArrayOf(1)) { i -> indexes.add(i); """{"index":$i}""" })
        }
        assertFalse(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertEquals((0..1999).toList(), indexes)
        assertTrue(u.status().lastError!!.contains("2000"))
        u.finish()
        // Allow the configured drain period plus the final acknowledgement on slow CI hosts.
        val status = awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED, timeoutMs = drainMs + 5_000)
        assertEquals(KeyframeUploader.State.FINISHED, status.state)
        assertEquals(2000, status.sent)
        assertEquals(0, status.failed)
    }

    // ── Withdraw ───────────────────────────────────────────────────────────────────────────────────────

    /** The sessions handed to onWithdrawn, in order: a null when a withdrawn capture never opened one. */
    private fun recordWithdrawn(u: KeyframeUploader): MutableList<String?> =
        Collections.synchronizedList(ArrayList<String?>()).also { list -> u.onWithdrawn = { _, id -> list.add(id) } }

    /** A server that opens "sess-1", "sess-2" … and holds each frame's answer until [frames] is released (and each open's until [opens] is). */
    private fun holdingServer(opens: CountDownLatch = CountDownLatch(0), frames: CountDownLatch = CountDownLatch(0)) {
        val opened = AtomicInteger()
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/sessions" -> {
                    opens.await(15, TimeUnit.SECONDS)
                    json(201, """{"sessionId":"sess-${opened.incrementAndGet()}"}""")
                }
                request.path!!.endsWith("/keyframes") -> {
                    frames.await(15, TimeUnit.SECONDS)
                    json(200, """{"ok":true,"index":${metaIndex(request)}}""")
                }
                else -> https.finalized(request.path!!.split('/')[2], 0)
            }
        }
    }

    private fun awaitSize(list: List<*>, size: Int) {
        val deadline = System.currentTimeMillis() + 15_000
        while (list.size < size && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertEquals(size, list.size)
    }

    @Test
    fun withdrawingAnOpenCaptureSendsNothingMoreAndHandsItsSessionOver() {
        val frames = CountDownLatch(1)
        holdingServer(frames = frames)
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(https.scanClient())
        assertEquals("sess-1", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
        repeat(3) { assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }) }
        assertEquals("/sessions", https.server.takeRequest().path)
        // The first frame is on its way and held there; the other two wait in the queue.
        assertEquals("/sessions/sess-1/keyframes", https.server.takeRequest().path)

        assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        val status = u.status()
        assertEquals(KeyframeUploader.State.WITHDRAWN, status.state)
        assertEquals(0, status.queued)
        assertEquals(null, status.sessionId)
        assertFalse(status.withdrawOpening)
        assertFalse("a withdrawn capture takes no more frames", u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        u.finish()

        // The next capture's open is the next request: the two waiting frames and a finalize were dropped, not sent.
        frames.countDown()
        assertTrue(u.start(https.scanClient()))
        assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
        assertEquals("sess-2", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
    }

    @Test
    fun aCaptureWithdrawnWhileItsSessionOpensHasItDeletedOnceItExists() {
        val opens = CountDownLatch(1)
        holdingServer(opens = opens)
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(https.scanClient())
        assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertEquals("/sessions", https.server.takeRequest().path)

        assertEquals(KeyframeUploader.Withdrawn.OPENING, u.withdraw())
        assertTrue("Start waits while the session is being opened", u.status().withdrawOpening)
        assertEquals(KeyframeUploader.State.WITHDRAWN, u.status().state)
        assertTrue(withdrawn.isEmpty())

        opens.countDown()
        awaitSize(withdrawn, 1)
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        assertFalse(u.status().withdrawOpening)
        assertEquals(KeyframeUploader.State.WITHDRAWN, u.status().state)
        assertEquals("the frame was never sent", null, https.server.takeRequest(300, TimeUnit.MILLISECONDS))
    }

    @Test
    fun aCaptureWithdrawnBeforeItsSessionWasAskedForOpensNone() {
        // The worker is held on the first capture's open, so the second capture's open is still waiting when it is withdrawn.
        val opens = CountDownLatch(1)
        holdingServer(opens = opens)
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(https.scanClient())
        assertEquals("/sessions", https.server.takeRequest().path)
        assertEquals(KeyframeUploader.Withdrawn.OPENING, u.withdraw())
        assertTrue(u.start(https.scanClient()))
        assertEquals(KeyframeUploader.Withdrawn.OPENING, u.withdraw())

        opens.countDown()
        awaitSize(withdrawn, 2)
        assertEquals(listOf("sess-1", null), withdrawn.toList())
        assertFalse(u.status().withdrawOpening)
        assertEquals("only the first capture asked for a session", 1, https.server.requestCount)
    }

    @Test
    fun aFinishedCaptureIsWithdrawnToo() {
        https.server.enqueue(json(201, """{"sessionId":"sess-10"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        https.server.enqueue(https.finalized("sess-10", 1))
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(https.scanClient())
        u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }
        u.finish()
        assertEquals(KeyframeUploader.State.FINISHED, awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED).state)

        assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
        assertEquals(listOf<String?>("sess-10"), withdrawn.toList())
        assertEquals("a second press finds nothing more", KeyframeUploader.Withdrawn.NOTHING_SENT, u.withdraw())
        assertEquals(1, withdrawn.size)
    }

    @Test
    fun withdrawingWhenNothingWasSentHandsNothingOver() {
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        assertEquals(KeyframeUploader.Withdrawn.NOTHING_SENT, u.withdraw())

        https.server.enqueue(json(401, """{"error":"A Companion session is required"}"""))
        u.start(https.scanClient())
        awaitState(u, KeyframeUploader.State.FAILED)
        assertEquals("a refused open made no session", KeyframeUploader.Withdrawn.NOTHING_SENT, u.withdraw())
        assertEquals(KeyframeUploader.State.WITHDRAWN, u.status().state)
        assertTrue(withdrawn.isEmpty())
    }

    @Test
    fun anotherCaptureCannotStartWhileOneIsOpen() {
        https.server.enqueue(json(201, """{"sessionId":"sess-5"}"""))
        https.server.enqueue(https.finalized("sess-5", 0))
        val u = newUploader()
        assertTrue(u.start(https.scanClient()))
        assertFalse(u.start(https.scanClient()))
        u.finish()
        awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        https.server.enqueue(json(201, """{"sessionId":"sess-6"}"""))
        assertTrue("a finished capture can be followed by a new one", u.start(https.scanClient()))
    }

    // ── Withdraw stops sending at once (review 2026-12-05, majors 0 and 1) ─────────────────────────────

    @Test
    fun aFrameOnItsWayIsCancelledByWithdrawAndNotSentAgain() {
        val frames = CountDownLatch(1)
        holdingServer(frames = frames)
        try {
            val u = newUploader()
            recordWithdrawn(u)
            u.start(https.scanClient())
            awaitState(u, KeyframeUploader.State.ACTIVE)
            assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
            assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
            assertEquals("/sessions/sess-1/keyframes", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)

            assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
            // The frame's answer is still held: only a cancelled call lets the worker reach the next capture's open.
            assertTrue(u.start(https.scanClient()))
            assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
            assertEquals("sess-2", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
            assertTrue("no retry was waited for", sleeps.isEmpty())
            assertEquals("the cancelled frame was not sent again", 3, https.server.requestCount)
            assertEquals(0, u.status().failed)
        } finally {
            frames.countDown()
        }
    }

    @Test
    fun aRetryWaitingWhenTheCaptureIsWithdrawnIsNotSent() {
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        https.server.enqueue(json(503, """{"error":"busy"}"""))
        https.server.enqueue(json(201, """{"sessionId":"sess-2"}"""))
        val sleeping = CountDownLatch(1)
        val wake = CountDownLatch(1)
        val u = KeyframeUploader(sleeper = { ms ->
            sleeps.add(ms)
            sleeping.countDown()
            wake.await(15, TimeUnit.SECONDS)
        }).also { uploader = it }
        recordWithdrawn(u)
        u.start(https.scanClient())
        awaitState(u, KeyframeUploader.State.ACTIVE)
        assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        assertTrue("the frame's first attempt failed and its retry waits", sleeping.await(15, TimeUnit.SECONDS))

        assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
        wake.countDown()
        assertTrue(u.start(https.scanClient()))
        assertEquals("sess-2", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
        assertEquals("/sessions", https.server.takeRequest().path)
        assertEquals("/sessions/sess-1/keyframes", https.server.takeRequest().path)
        assertEquals("the retry was dropped: the next request is the next capture's open", "/sessions", https.server.takeRequest().path)
        assertEquals(listOf(500L), sleeps.toList())
    }

    @Test
    fun aWithdrawWhileTheCaptureIsSavedDropsItsFinalize() {
        val frames = CountDownLatch(1)
        holdingServer(frames = frames)
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(https.scanClient())
        awaitState(u, KeyframeUploader.State.ACTIVE)
        repeat(3) { assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" }) }
        assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
        assertEquals("/sessions/sess-1/keyframes", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)

        // Stop, as the app's Stop does: the capture is being saved, then withdrawn.
        u.finish()
        assertEquals(KeyframeUploader.State.FINALIZING, u.status().state)
        assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
        assertEquals(listOf<String?>("sess-1"), withdrawn.toList())
        frames.countDown()

        assertTrue(u.start(https.scanClient()))
        assertEquals("the next request is the next capture's open", "/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
        u.finish()
        awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        val paths = generateSequence { https.server.takeRequest(300, TimeUnit.MILLISECONDS) }.map { it.path!! }.toList()
        assertEquals("only the second capture is finalized", listOf("/sessions/sess-2/finalize"), paths.filter { it.endsWith("/finalize") })
    }

    @Test
    fun forgetEndsTheLastCapturesHoldOnItsSession() {
        https.server.enqueue(json(201, """{"sessionId":"sess-10"}"""))
        https.server.enqueue(https.finalized("sess-10", 0))
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        val client = https.scanClient()
        u.start(client)
        assertEquals(client.baseUrl, u.status().server)
        assertFalse("not while the capture is open", u.forget())
        u.finish()
        awaitState(u, KeyframeUploader.State.FINISHED, KeyframeUploader.State.FAILED)
        assertEquals("a finished capture's server is still named", client.baseUrl, u.status().server)

        // A scan that sends nothing starts: Withdraw no longer reaches the last scan's session.
        assertTrue(u.forget())
        val status = u.status()
        assertEquals(KeyframeUploader.State.IDLE, status.state)
        assertEquals(null, status.sessionId)
        assertEquals(null, status.server)
        assertEquals(KeyframeUploader.Withdrawn.NOTHING_SENT, u.withdraw())
        assertTrue(withdrawn.isEmpty())
    }

    @Test
    fun aListenerThatThrowsEndsNeitherWithdrawNorTheWorker() {
        val opens = CountDownLatch(1)
        holdingServer(opens = opens)
        val logged = Collections.synchronizedList(ArrayList<String>())
        val u = KeyframeUploader(sleeper = { sleeps.add(it) }, log = { logged.add(it) }).also { uploader = it }
        u.onWithdrawn = { _, _ -> throw IllegalStateException("the app is closing") }
        u.start(https.scanClient())
        assertEquals("/sessions", https.server.takeRequest(15, TimeUnit.SECONDS)!!.path)
        assertEquals(KeyframeUploader.Withdrawn.OPENING, u.withdraw())
        // The late session is handed over on the worker, and the listener throws there.
        opens.countDown()
        val deadline = System.currentTimeMillis() + 15_000
        while (u.status().withdrawOpening && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertFalse(u.status().withdrawOpening)

        assertTrue(u.start(https.scanClient()))
        assertEquals("the worker goes on", "sess-2", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
        // And on the caller's thread: a session known at once is handed over there.
        assertEquals(KeyframeUploader.Withdrawn.DELETING, u.withdraw())
        assertEquals(2, logged.count { it.contains("could not be handed over") })
    }

    // ── A job that throws (pass 4) ─────────────────────────────────────────────────────────────────────

    /**
     * The test server's client, with an interceptor that sets a token with a line break in it on the requests [throwsOn]
     * picks (after [before]), so OkHttp's header check throws an IllegalArgumentException, which no IOException catch takes.
     */
    private fun throwingClient(throwsOn: (path: String) -> Boolean, before: () -> Unit = {}): ScanServerClient {
        val http = https.client.newBuilder().addInterceptor { chain ->
            if (throwsOn(chain.request().url.encodedPath)) {
                before()
                chain.request().newBuilder().header("Authorization", "Bearer made-up\ntoken")
            }
            chain.proceed(chain.request())
        }.build()
        return ScanServerClient(https.server.url("/"), http)
    }

    /** The selected server is still the one this test sent to, so its badge reports this upload. */
    private fun badge(status: KeyframeUploader.Status, capturing: Boolean = false) =
        PanelStatus.snapshot(
            PanelFixtures.inputs(
                capture = PanelFixtures.capture(capturing = capturing),
                upload = status,
                serverAddress = https.server.url("/").toString(),
            ),
        ).badge.value

    /** [e] as Log.w writes it under its message: its first line, then its stack. */
    private fun printed(e: Throwable) = StringWriter().also { e.printStackTrace(PrintWriter(it)) }.toString()

    /** Nothing of the token [throwingClient] sets, nor of its header, is in [text]. */
    private fun assertNoToken(text: String) =
        assertFalse(text, text.contains("made-up") || text.contains("Bearer") || text.contains("Authorization"))

    /** What the panel shows of [status] that a thrown job's words reach: the Upload row and the Details page's line. */
    private fun panelWords(status: KeyframeUploader.Status) =
        PanelStatus.snapshot(PanelFixtures.inputs(upload = status)).let { "${it.upload.value}\n${it.details.upload}" }

    @Test
    fun anOpenThatThrowsFailsTheCaptureAndSaysWhy() {
        val warned = Collections.synchronizedList(ArrayList<Pair<String, Throwable>>())
        val u = KeyframeUploader(sleeper = { sleeps.add(it) }, warn = { message, e -> warned.add(message to e) })
            .also { uploader = it }
        u.start(throwingClient({ it == "/sessions" }))
        val status = awaitState(u, KeyframeUploader.State.FAILED)
        // The exception's class, never its message: OkHttp's quotes the whole Authorization header, token and all.
        assertEquals("Could not open a session (IllegalArgumentException)", status.lastError)
        assertNoToken(panelWords(status))
        assertFalse(status.withdrawOpening)
        assertTrue("not CONNECTING for the rest of the scan", badge(status, capturing = true).startsWith(ControlPanel.DOT))
        assertEquals("OFFLINE", badge(status))
        // Nor does the Server row say it is still connecting to the server the scan was to go to.
        val row = PanelStatus.snapshot(
            PanelFixtures.inputs(
                capture = PanelFixtures.capture(capturing = true),
                upload = status,
                serverAddress = https.server.url("/").toString(),
            ),
        ).server
        assertEquals(ControlPanel.Status("localhost:${https.server.port} · could not connect", ControlPanel.Tone.BAD), row)
        assertEquals("nothing reached the server", 0, https.server.requestCount)
        assertEquals(1, warned.size)
        // The log gets the class and the stack alone, so logcat has no token either.
        val (message, thrown) = warned.single()
        assertEquals("java.lang.IllegalArgumentException", thrown.toString())
        assertTrue(printed(thrown), printed(thrown).contains("\tat "))
        assertNoToken(message)
        assertNoToken(printed(thrown))

        // The worker goes on: the next capture opens its session.
        https.server.enqueue(json(201, """{"sessionId":"sess-2"}"""))
        assertTrue(u.start(https.scanClient()))
        assertEquals("sess-2", awaitState(u, KeyframeUploader.State.ACTIVE).sessionId)
    }

    @Test
    fun anOpenThatThrowsAfterAWithdrawIsHandedOverWithNoSession() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val u = newUploader()
        val withdrawn = recordWithdrawn(u)
        u.start(
            throwingClient({ it == "/sessions" }) {
                entered.countDown()
                release.await(15, TimeUnit.SECONDS)
            },
        )
        assertTrue(entered.await(15, TimeUnit.SECONDS))
        assertEquals(KeyframeUploader.Withdrawn.OPENING, u.withdraw())
        assertEquals("WITHDRAWING", badge(u.status()))

        release.countDown()
        awaitSize(withdrawn, 1)
        assertEquals("no session was opened, so there is nothing to delete", listOf<String?>(null), withdrawn.toList())
        val status = u.status()
        assertFalse(status.withdrawOpening)
        assertEquals(KeyframeUploader.State.WITHDRAWN, status.state)
        assertEquals("not WITHDRAWING until a restart", "READY", badge(status))
        assertEquals(0, https.server.requestCount)
    }

    @Test
    fun aFinalizeThatThrowsFailsTheCaptureInsteadOfLeavingItSaving() {
        https.server.enqueue(json(201, """{"sessionId":"sess-1"}"""))
        https.server.enqueue(json(200, """{"ok":true,"index":0}"""))
        val u = newUploader()
        u.start(throwingClient({ it.endsWith("/finalize") }))
        assertTrue(u.offer(byteArrayOf(1)) { i -> """{"index":$i}""" })
        u.finish()
        val status = awaitState(u, KeyframeUploader.State.FAILED)
        assertEquals("Finalize failed (IllegalArgumentException)", status.lastError)
        assertNoToken(panelWords(status))
        assertEquals(1, status.sent)
        assertEquals("the session is kept, so Withdraw still reaches it", "sess-1", status.sessionId)
        assertEquals("not SAVING", "NOT FINALIZED", badge(status))
        assertEquals("the open and the frame; the finalize never left", 2, https.server.requestCount)
    }
}
