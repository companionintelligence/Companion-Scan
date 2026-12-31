package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.PanelFixtures
import com.companionintelligence.scan.quest.PanelStatus
import com.companionintelligence.scan.quest.ScanConsent
import com.companionintelligence.scan.quest.ScanStarts
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.GuestKey
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.MemoryPortalStore
import com.companionintelligence.scan.quest.auth.MemoryStore
import com.companionintelligence.scan.quest.auth.PortalAccount
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.jwt
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.auth.ScanSignInRequired
import javax.crypto.spec.SecretKeySpec
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomCapture
import com.companionintelligence.scan.quest.scene.RoomPlane
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class PendingWalkTest {
    @get:Rule val temp = TemporaryFolder()
    private val https = HttpsTestServer()
    private val server = https.scanClient()
    private val alice = server.scanAs("alice@example.org")
    private val owner = alice.sentAs!!
    private val consent = ScanConsent(object : ScanConsent.Store { override var consentRecords: String? = null })
        .apply { grant(owner.server, owner.account) }
    private val grant = consent.grantId(owner.server, owner.account)!!
    private val jpeg = byteArrayOf(-1, -40, 0, 51, -40, -1, -39)
    private val meta = """{"index":0,"epoch":7}"""
    private fun uploader() = KeyframeUploader(recoveryDir = { temp.root }, maxAttempts = 1)
    private fun respond(code: Int, json: String) = https.server.enqueue(MockResponse().setResponseCode(code).setBody(json))
    private fun request() = https.server.takeRequest(15, TimeUnit.SECONDS)!!
    private fun journal() = PendingWalk.acquire(temp.root, owner, grant, alice.plan(null, null))!!
    private fun waitFor(u: KeyframeUploader, condition: (KeyframeUploader.Status) -> Boolean): KeyframeUploader.Status {
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        while (true) {
            val view = u.status()
            if (condition(view)) return view
            check(System.nanoTime() < until) { "unexpected state ${view.state}" }
            Thread.sleep(5)
        }
    }
    private fun restore(starts: ScanStarts) {
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (true) {
            try {
                assertTrue(starts.restore(owner) { alice })
                return
            } catch (ex: java.io.IOException) {
                if (System.nanoTime() >= until) throw ex
                Thread.sleep(5)
            }
        }
    }

    private fun guest(code: String, server: String = owner.server, device: Int = 1): SentAs {
        val key = SecretKeySpec(ByteArray(32) { device.toByte() }, "HmacSHA256")
        return SentAs(server, null, guest = GuestKey.derive(server, code, key))
    }

    @Test fun privateGuestWalkNeedsOriginalDeviceCodeServerAndConsentThenAnExplicitRetry() {
        val code = "012345678901"
        val guest = guest(code)
        val target = ScanServerClient(server.baseUrl, https.client, guest)
        assertFalse(guest.signedIn())
        assertFalse(guest.allows(owner.account, null))
        assertFalse(guest.toString().contains(code))
        assertTrue(runCatching { guest.copy(account = owner.account) }.isFailure)
        assertTrue(runCatching { guest.copy(server = owner.server + "other/") }.isFailure)
        assertTrue(runCatching { guest("1234") }.isFailure)
        assertTrue(runCatching { guest("01234567890a") }.isFailure)
        consent.grant(owner.server, null)
        uploader().use {
            val starts = ScanStarts(consent, it)
            assertTrue(starts.start(target, owner.account) is ScanStarts.Start.Refused)
            assertTrue(starts.start(target, null) is ScanStarts.Start.AskConsent)
        }
        consent.grant(owner.server, guest.consentAccount)
        val id = consent.grantId(owner.server, guest.consentAccount)!!
        val plan = target.plan(null, null)
        PendingWalk.acquire(temp.root, guest, id, plan)!!.apply {
            put(0, jpeg, meta)
            seal(plan)
            release()
        }
        assertFalse(temp.root.walk().filter { it.isFile }.any {
            val data = it.readText()
            data.contains(code) || data.contains(meta) || data.contains(plan.toString())
        })
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            for (other in listOf(owner, SentAs(owner.server, null), guest("123456789012"),
                guest(code, device = 2), guest(code, server = owner.server + "other/"))) {
                assertFalse(starts.restore(other) { ScanServerClient(server.baseUrl, https.client, it) })
            }
            val restored = guest(code)
            assertTrue(starts.restore(restored) { ScanServerClient(server.baseUrl, https.client, it) })
            assertTrue(u.status().canRetrySave)
            assertFalse(starts.retrySave(owner))
            assertFalse(starts.retrySave(null))
            assertFalse(starts.retrySave(guest("123456789012")))
            assertEquals(0, https.server.requestCount)
            respond(201, """{"sessionId":"sess-g"}""")
            respond(200, """{"ok":true,"index":0}""")
            https.server.enqueue(https.finalized("sess-g", 1))
            assertTrue(starts.retrySave(restored))
            waitFor(u) { it.finalized }
            repeat(3) {
                val req = request()
                assertNull(req.getHeader("Authorization"))
                assertFalse(req.body.readUtf8().contains(code))
            }
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun guestRetryStopsBeforeNetworkWhenASignInArrives() {
        val store = MemoryStore()
        val client = https.client.newBuilder().addInterceptor(SessionBearer(store)).build()
        val req = okhttp3.Request.Builder().url(server.baseUrl).tag(SentAs::class.java, guest("012345678901")).build()
        store.session = ShellSession("test", owner.server, owner.account)
        respond(200, "{}")
        val failure = runCatching { client.newCall(req).execute().close() }.exceptionOrNull()
        assertTrue(failure is ScanSignInRequired)
        assertEquals(0, https.server.requestCount)
        store.session = null
        client.newCall(req).execute().close()
        assertNull(request().getHeader("Authorization"))
    }

    @Test fun offlineGuestStartAndWithdrawSurviveABackgroundLock() {
        val guest = guest("987654321012")
        val target = ScanServerClient(server.baseUrl, https.client, guest)
        respond(503, "{}")
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(target, null) is ScanStarts.Start.AskConsent)
            assertEquals(0, https.server.requestCount)
            starts.answer(true)
            assertTrue(starts.start(target, null) is ScanStarts.Start.Started)
            waitFor(u) { it.holdingPhotos }
            assertTrue(u.offer(jpeg) { meta })
            u.finish()
            waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(starts.hideReviewIfNeeded { null })
            assertFalse(starts.mayWithdraw(owner))
            assertFalse(starts.retrySave(guest))
            assertTrue(starts.restore(guest) { target })
            assertFalse(starts.mayWithdraw(owner))
            assertTrue(starts.mayWithdraw(guest))
            starts.withdraw()
            assertFalse(starts.retrySave(guest))
            assertFalse(consent.isGranted(owner.server, guest.consentAccount))
            assertTrue(temp.root.listFiles()!!.isEmpty())
            assertEquals(1, https.server.requestCount)
        }
    }

    @Test fun protectedGuestRecordRejectsTamperingAndRevokedConsent() {
        val guest = guest("012345678901")
        consent.grant(owner.server, guest.consentAccount)
        val id = consent.grantId(owner.server, guest.consentAccount)!!
        val walk = PendingWalk.acquire(temp.root, guest, id, alice.plan(null, null))!!
        walk.put(0, jpeg, meta)
        assertArrayEquals(jpeg, walk.frame(0).jpeg)
        val file = temp.root.walk().first { it.name == "0.frame" }
        file.writeBytes(file.readBytes().apply { this[lastIndex] = (last().toInt() xor 1).toByte() })
        assertTrue(runCatching { walk.frame(0) }.isFailure)
        walk.release()
        consent.withdraw(owner.server, guest.consentAccount)
        uploader().use { u ->
            assertFalse(ScanStarts(consent, u).restore(guest) { error("withdrawn") })
            assertEquals(0, https.server.requestCount)
        }
    }

    @After fun stop() = https.close()

    @Test fun rotatingConsentHistoryNeverStrandsTheFirstWalkEvenWhenEverySlotIsFull() {
        val store = object : ScanConsent.Store { override var consentRecords: String? = null }
        val approvals = ScanConsent(store, pendingGrants = { PendingWalk.grants(temp.root) })
        fun approve(id: SentAs): String {
            approvals.grant(id.server, id.account)
            return approvals.grantId(id.server, id.account)!!
        }
        val first = approve(owner)
        val plan = alice.plan(null, null)
        PendingWalk.acquire(temp.root, owner, first, plan)!!.apply { put(0, jpeg, meta); release() }
        repeat(32) { approve(owner.copy(account = "transient-$it")) }
        assertEquals(first, approvals.grantId(owner.server, owner.account))
        repeat(15) {
            val user = owner.copy(account = "other-$it")
            PendingWalk.acquire(temp.root, user, approve(user), plan)!!.apply { put(0, jpeg, meta); release() }
        }
        val last = owner.copy(account = "cannot-fit")
        val lastGrant = approve(last)
        assertTrue(runCatching { PendingWalk.acquire(temp.root, last, lastGrant, plan) }.isFailure)
        assertEquals(first, approvals.grantId(owner.server, owner.account))
        assertTrue(Json.parseToJsonElement(store.consentRecords!!).jsonObject.size <= 32)
        uploader().use { u ->
            val starts = ScanStarts(approvals, u)
            restore(starts)
            assertTrue(u.status().canRetrySave)
            assertEquals(0, https.server.requestCount)
        }
    }

    @Test fun transientOwnerSwitchDoesNotHideTheOriginalRetryForever() {
        journal().apply { put(0, jpeg, meta); release() }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            assertTrue(starts.hideReviewIfNeeded { owner.copy(account = "other") })
            assertFalse(starts.retrySave(owner))
            restore(starts)
            assertFalse(starts.reviewHidden)
            assertTrue(u.status().canRetrySave)
            assertEquals(0, https.server.requestCount)
        }
    }

    @Test fun restartReapsRetiredFoldersWithoutTouchingActiveOrPendingWalks() {
        val abandoned = File(temp.root, "retired-" + java.util.UUID.randomUUID())
        assertTrue(abandoned.mkdir())
        File(abandoned, "0.frame").writeBytes(jpeg)
        val other = File(temp.root, "other-user-data")
        other.writeText("keep")
        val walk = journal()
        walk.put(0, jpeg, meta)
        PendingWalk.reap(temp.root)
        assertFalse(abandoned.exists())
        assertTrue(other.exists())
        assertArrayEquals(jpeg, walk.frame(0).jpeg)
        walk.release()
        PendingWalk.reap(temp.root)
        val resumed = PendingWalk.acquire(temp.root, owner, grant)!!
        assertArrayEquals(jpeg, resumed.frame(0).jpeg)
        resumed.retire()
    }

    @Test fun switchingAccountsCannotAccumulateUnlimitedWalksOrEvictAnInterruptedOne() {
        repeat(16) {
            val walk = PendingWalk.acquire(temp.root, owner.copy(account = "user-$it"), grant, alice.plan(null, null))!!
            walk.put(0, jpeg, meta)
            walk.release()
        }
        assertTrue(runCatching { journal() }.isFailure)
        assertEquals(16, temp.root.listFiles()!!.size)
        val first = PendingWalk.acquire(temp.root, owner.copy(account = "user-0"), grant)!!
        assertArrayEquals(jpeg, first.frame(0).jpeg)
        first.retire()
        journal().retire()
    }

    @Test fun aDetachedVolumeCannotReportSuccessfulRemovalOrRestoreAfterReconsent() {
        val walk = journal()
        walk.opened("sess-a")
        walk.put(0, jpeg, meta)
        walk.release()
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            val folder = temp.root.listFiles()!!.single()
            val detached = File(temp.root, "detached")
            assertTrue(folder.renameTo(detached))
            u.onWithdrawn = { _, _ -> }
            starts.withdraw()
            assertTrue(u.status().cleanupFailed)
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = u.status()))
            assertTrue(panel.message!!.contains("Could not remove"))
            assertTrue(detached.renameTo(folder))
        }
        consent.grant(owner.server, owner.account)
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertFalse(starts.restore(owner) { alice })
            assertFalse(starts.retrySave(owner))
            assertEquals(0, https.server.requestCount)
        }
    }

    @Test fun diskWriteRefusalIsVisibleAndThePhotoNeverCountsOrLeaves() {
        respond(201, """{"sessionId":"sess-6"}""")
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Started)
            waitFor(u) { it.state == KeyframeUploader.State.ACTIVE }
            val target = File(temp.root.listFiles()!!.single(), "0.frame.new")
            assertTrue(target.mkdir()) // simulate a failed write without filling the host disk
            assertFalse(u.offer(jpeg) { meta })
            val status = u.status()
            assertTrue(status.storageBlocked)
            assertFalse(u.hasRoom())
            assertEquals(0, status.sent)
            assertEquals(0, status.queued)
            assertEquals(1, status.failed)
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = status))
            assertTrue(panel.message!!.contains("Storage"))
            assertEquals(1, https.server.requestCount)
            starts.withdraw()
        }
    }

    @Test fun lateCameraWriteCannotFinalizeOrLeaveAnUnreportedFrameAfterTheDrainDeadline() {
        respond(201, """{"sessionId":"sess-7"}""")
        respond(200, """{"ok":true,"index":0}""")
        KeyframeUploader(recoveryDir = { temp.root }, drainTimeoutMs = 100, maxAttempts = 1).use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Started)
            assertTrue(u.offer(jpeg) { meta })
            waitFor(u) { it.sent == 1 }
            assertFalse(u.offer(jpeg) {
                u.finish()
                waitFor(u) { it.state == KeyframeUploader.State.FAILED }
                """{"index":1,"epoch":7}"""
            })
            assertTrue(u.status().canRetrySave)
            assertFalse(u.status().finalized)
            assertEquals(2, https.server.requestCount)
            assertFalse(temp.root.walk().any { it.extension == "frame" })
            https.server.enqueue(https.finalized("sess-7", 1))
            assertTrue(starts.retrySave(owner))
            assertEquals(1, waitFor(u) { it.finalized }.sent)
            assertEquals(3, https.server.requestCount)
        }
    }

    @Test fun offlineCaptureOutlivesTheThreeFrameRamLimitAndReplaysInOrder() {
        respond(503, "{}")
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Started)
            waitFor(u) { it.holdingPhotos }
            repeat(18) { index ->
                assertTrue(u.hasRoom())
                assertTrue(u.offer(jpeg) { """{"index":$index,"epoch":7}""" })
            }
            u.finish()
            val held = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertEquals(18, held.queued)
            assertTrue(held.canRetrySave)
            assertFalse(held.finalized)
            assertEquals("/sessions", request().path)
            assertEquals(1, https.server.requestCount)
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            assertEquals(18, u.status().queued)
            respond(201, """{"sessionId":"sess-5"}""")
            repeat(18) { respond(200, """{"ok":true,"index":$it}""") }
            https.server.enqueue(https.finalized("sess-5", 18))
            assertTrue(starts.retrySave(owner))
            val saved = waitFor(u) { it.finalized }
            assertEquals(18, saved.sent)
            assertEquals(0, saved.queued)
            assertEquals("/sessions", request().path)
            repeat(18) { assertTrue(request().body.readUtf8().contains("""{"index":$it,""")) }
            assertEquals("/sessions/sess-5/finalize", request().path)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun beforeOpeningAnyConnectionThePendingJpegIsAlreadyReadableAfterRestart() {
        val walk = journal()
        walk.put(0, jpeg, meta)
        walk.release()
        val after = PendingWalk.acquire(temp.root, owner, grant)!!
        assertArrayEquals(jpeg, after.frame(0).jpeg)
        assertEquals(meta, after.frame(0).meta)
        assertNull(after.session)
        assertFalse(temp.root.walk().any { it.name.contains("alice") ||
            (it.isFile && it.readText().contains("alice@example.org")) })
        after.release()
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            assertEquals(0, https.server.requestCount)
            assertTrue(u.status().canRetrySave)
            respond(201, """{"sessionId":"sess-a"}""")
            respond(200, """{"ok":true,"index":0}""")
            https.server.enqueue(https.finalized("sess-a", 1))
            assertTrue(starts.retrySave(owner))
            assertFalse(starts.retrySave(owner))
            waitFor(u) { it.finalized }
            assertEquals("/sessions", request().path)
            assertEquals("/sessions/sess-a/keyframes", request().path)
            assertEquals("/sessions/sess-a/finalize", request().path)
            assertNull(PendingWalk.acquire(temp.root, owner, grant))
        }
    }

    /** Signed in as Alice, with an access token that ran out while the Portal gives no answer. */
    private class SilentPortal(private val found: String) : SessionBearer.PortalBearer {
        @Volatile var token: String? = null
        override fun foundScanServer() = found
        override fun refuses(server: String) = false
        override fun markRefused(server: String) = Unit
        override fun accessToken() = token
        override fun awaitsRenewal() = token == null
        override fun renewAfterUnauthorized(refused: String) = false
        override fun account() = "alice@example.org"
        override fun unnamed(): String? = null
    }

    @Test fun aWalkGoesOnWhileThePortalCannotRenewItsSignIn() {
        val portal = SilentPortal(owner.server).apply { token = "portal-1" }
        val http = https.client.newBuilder().addInterceptor(SessionBearer(MemoryStore(), portal)).build()
        respond(201, """{"sessionId":"sess-1"}""")
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(ScanServerClient(server.baseUrl, http), owner.account) is ScanStarts.Start.Started)
            waitFor(u) { it.sessionId == "sess-1" }
            portal.token = null
            assertTrue(u.offer(jpeg) { meta })
            val held = waitFor(u) { it.failed == 1 }
            assertFalse(held.signInRequired)
            assertEquals(KeyframeUploader.State.ACTIVE, held.state)
            assertFalse("the walk is not hidden", starts.hideReviewIfNeeded { owner })
            assertTrue(u.offer(jpeg) { """{"index":1,"epoch":7}""" })
            u.finish()
            assertTrue(waitFor(u) { it.state == KeyframeUploader.State.FAILED }.canRetrySave)
            assertEquals("nothing was sent without the sign-in", 1, https.server.requestCount)
            portal.token = "portal-2"
            repeat(2) { respond(200, """{"ok":true,"index":$it}""") }
            https.server.enqueue(https.finalized("sess-1", 2))
            assertTrue(starts.retrySave(owner))
            assertEquals(2, waitFor(u) { it.finalized }.sent)
            assertEquals("Bearer portal-1", request().getHeader("Authorization"))
            repeat(3) { assertEquals("Bearer portal-2", request().getHeader("Authorization")) }
        }
    }

    /**
     * The Portal goes away while the token is still good for half an hour. The Scan server keeps the Portal's keys for ten
     * minutes (server/portal_auth.ts) and then refuses every token, until the Portal is back.
     */
    @Test fun aWalkGoesOnWhenItsServerCannotCheckAGoodTokenWhileThePortalIsAway() {
        val url = https.server.url("/")
        val away = AtomicBoolean(false)
        fun json(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                return when {
                    path.startsWith("/api/users/me/apps?slug=ci-web-xr-scan") ->
                        json(200, """{"apps":[{"slug":"ci-web-xr-scan","url":"$url","deviceName":"Hub","deviceSlug":"hub","reach":"public"}]}""")
                    path.startsWith("/api/users/me/apps") -> json(200, """{"apps":[]}""")
                    path.startsWith("/api/") -> json(503, """{"error":"server_error"}""")
                    path == "/health" -> json(200, """{"status":"ok"}""")
                    away.get() -> json(401, """{"error":"Sign in with your Companion Account to use this Scan.","code":"needs-session"}""")
                    path == "/sessions" -> json(201, """{"sessionId":"sess-1"}""")
                    path.endsWith("/finalize") -> https.finalized("sess-1", 2)
                    else -> json(200, """{"ok":true,"index":${if (request.body.readUtf8().contains("\"index\":1")) 1 else 0}}""")
                }
            }
        }
        val wall = 1_800_000_000_000L
        val kept = MemoryPortalStore().apply {
            portalAccount = PortalAccount(
                PortalSignIn.originOf(url), jwt("""{"email":"alice@example.org"}"""), "refresh-1", wall + 1_800_000, "alice@example.org", null, null,
            )
        }
        val portal = PortalSignIn(kept, https.client, url, "Meta Quest 3", "Android 14", { it.run() }, { 0L }, { wall }, {}, probes = { it.run() }, scanBusy = { false })
        portal.discover()
        assertEquals(owner.server, portal.foundScanServer())
        val http = https.client.newBuilder().addInterceptor(SessionBearer(MemoryStore(), portal)).build()
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(ScanServerClient(server.baseUrl, http), owner.account) is ScanStarts.Start.Started)
            waitFor(u) { it.sessionId == "sess-1" }
            away.set(true)
            assertTrue(u.offer(jpeg) { """{"index":0,"epoch":7}""" })
            val held = waitFor(u) { it.failed == 1 || it.state == KeyframeUploader.State.FAILED }
            assertEquals(held.lastError, KeyframeUploader.State.ACTIVE, held.state)
            assertFalse(held.signInRequired)
            assertTrue("the walk still takes photos", u.offer(jpeg) { """{"index":1,"epoch":7}""" })
            u.finish()
            val stopped = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(stopped.canRetrySave)
            assertEquals("both photos are still here", 2, stopped.queued)
            away.set(false)
            assertTrue(starts.retrySave(owner))
            val saved = waitFor(u) { it.finalized || it.state == KeyframeUploader.State.FAILED }
            assertTrue(saved.lastError, saved.finalized)
            assertEquals(2, saved.sent)
        }
    }

    @Test fun aLostAcknowledgementHoldsTheWalkAndRestoresRoomAndPlaceUnderTheOriginalOwnerOnly() {
        val planes = listOf(RoomPlane(-1, "Floor", listOf(Vec3.ZERO, Vec3.X, Vec3.X + Vec3.Z, Vec3.Z)))
        val room = RoomCapture.begin(7, planes)!!.snapshot(7, planes)!!.approve(true, 7, true)!!
        val target = JoinedRoom.parse(
            """{"projectId":"p1","projectName":"Secret","areaId":"a1","areaName":"My room","sessionLabel":"Walk"}""", owner,
        )!!
        respond(201, """{"sessionId":"sess-1"}""")
        respond(200, """{"ok":true,"index":47}""")
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.startWalk(server, owner.account, null, target) is ScanStarts.Start.Started)
            assertTrue(u.offer(jpeg) { meta })
            u.finish(room, destination = target)
            val held = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(held.canRetrySave)
            assertFalse(held.finalized)
            assertEquals(0, held.sent)
            assertEquals(2, https.server.requestCount)
            assertEquals("/sessions", request().path)
            assertEquals("/sessions/sess-1/keyframes", request().path)
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = held, cameraNeedsAction = true))
            assertTrue(panel.canRetrySave && panel.canWithdraw && panel.canStart && !panel.canEnableCamera)
            assertFalse(panel.savedWalk)
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            val bob = server.scanAs("bob@example.org")
            consent.grant(owner.server, bob.sentAs!!.account)
            assertFalse(starts.restore(bob.sentAs) { bob })
            assertFalse(starts.restore(null) { error("never") })
            restore(starts)
            assertFalse(starts.retrySave(bob.sentAs))
            assertFalse(starts.mayWithdraw(bob.sentAs))
            assertTrue(starts.mayWithdraw(owner))
            assertFalse(starts.retrySave(owner.copy(server = owner.server + "other/")))
            assertEquals(2, https.server.requestCount)
            respond(200, """{"ok":true,"index":0}""")
            respond(200, """{"sessionId":"sess-1","keyframeCount":1,"finalizedAt":"today","roomPlaneCount":1,"roomPlaneStatus":"saved","projectId":"p1","areaId":"a1"}""")
            assertTrue(starts.retrySave(owner))
            val saved = waitFor(u) { it.finalized }
            assertEquals(1, saved.sent)
            assertTrue(saved.room!!.complete)
            val replay = request()
            assertEquals("/sessions/sess-1/keyframes", replay.path)
            assertTrue(replay.body.readUtf8().contains(meta))
            val finish = request()
            assertEquals("/sessions/sess-1/finalize", finish.path)
            val record = Json.parseToJsonElement(finish.body.readUtf8()).jsonObject
            assertEquals("p1", record.getValue("projectId").jsonPrimitive.content)
            assertEquals("a1", record.getValue("areaId").jsonPrimitive.content)
            assertTrue("room" in record)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    private val gone = """{"error":"Session not found"}"""

    @Test fun aWalkTheServerNoLongerHasBecomesANewScanOnlyWhenItsWearerSaysSo() {
        journal().apply {
            opened("sess-gone")
            put(0, jpeg, meta)
            confirm(0, 7)
            put(1, jpeg, """{"index":1,"epoch":7}""")
            put(3, jpeg, """{"index":3,"epoch":7}""")
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            // Something in front of the server says nothing about the walk. The same save can still work later.
            respond(404, "<html>Not here</html>")
            assertTrue(starts.retrySave(owner))
            val proxy = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(proxy.canRetrySave && !proxy.sessionGone && !proxy.canSaveAsNew)
            assertFalse(starts.retrySave(owner, asNew = true))
            respond(404, gone)
            assertTrue(starts.retrySave(owner))
            val lost = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(lost.canRetrySave && lost.canSaveAsNew)
            assertEquals(2, lost.queued)
            repeat(2) { assertEquals("/sessions/sess-gone/keyframes", request().path) }
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = lost, cameraNeedsAction = true))
            assertTrue(panel.saveAsNew && panel.canStart && panel.canWithdraw)
            assertTrue(panel.message, panel.message!!.contains("the 2 photos still on this headset"))
            // It may have been deleted there on purpose. A press meant for a retry sends nothing.
            assertFalse(starts.retrySave(owner))
            assertEquals(2, https.server.requestCount)
            respond(201, """{"sessionId":"sess-new"}""")
            respond(200, """{"ok":true,"index":1}""")
            respond(200, """{"ok":true,"index":3}""")
            https.server.enqueue(https.finalized("sess-new", 2))
            assertTrue(starts.retrySave(owner, asNew = true))
            assertEquals(2, waitFor(u) { it.finalized }.sent)
            assertEquals("/sessions", request().path)
            for (index in listOf(1, 3)) {
                val sent = request()
                assertEquals("/sessions/sess-new/keyframes", sent.path)
                assertTrue(sent.body.readUtf8().contains("""{"index":$index,"""))
            }
            assertEquals("/sessions/sess-new/finalize", request().path)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun theChoiceOfANewScanOutlivesAnOutageAndARestart() {
        journal().apply {
            opened("sess-gone")
            put(0, jpeg, meta)
            confirm(0, 7)
            put(1, jpeg, """{"index":1,"epoch":7}""")
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            respond(404, gone)
            assertTrue(starts.retrySave(owner))
            waitFor(u) { it.canSaveAsNew }
            respond(503, "{}")
            assertTrue(starts.retrySave(owner, asNew = true))
            val offline = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(offline.canRetrySave && !offline.sessionGone)
            assertEquals(1, offline.queued)
        }
        repeat(2) { request() }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            respond(201, """{"sessionId":"sess-new"}""")
            respond(200, """{"ok":true,"index":1}""")
            https.server.enqueue(https.finalized("sess-new", 1))
            assertTrue(starts.retrySave(owner))
            assertEquals(1, waitFor(u) { it.finalized }.sent)
            assertEquals("/sessions", request().path)
            assertEquals("/sessions/sess-new/keyframes", request().path)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun aLostWalkWithNoPhotosLeftHereIsKeptUntilItIsWithdrawn() {
        journal().apply {
            opened("sess-gone")
            put(0, jpeg, meta)
            confirm(0, 7)
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            val withdrawn = java.util.concurrent.atomic.AtomicReference<String?>()
            u.onWithdrawn = { _, id -> withdrawn.set(id) }
            restore(starts)
            respond(404, gone)
            assertTrue(starts.retrySave(owner))
            val lost = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertEquals("/sessions/sess-gone/finalize", request().path)
            assertTrue(lost.canRetrySave && lost.sessionGone && !lost.canSaveAsNew)
            assertFalse(starts.retrySave(owner, asNew = true))
            assertEquals(1, temp.root.listFiles()!!.size)
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = lost))
            assertTrue(panel.canWithdraw && !panel.saveAsNew)
            assertTrue(panel.message, panel.message!!.contains("none of its photos are left on this headset"))
            starts.withdraw()
            assertEquals("sess-gone", withdrawn.get())
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun photosTakenAfterTheServerLostTheWalkStayOnTheHeadset() {
        respond(201, """{"sessionId":"sess-1"}""")
        respond(200, """{"ok":true,"index":0}""")
        respond(404, gone)
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Started)
            assertTrue(u.offer(jpeg) { meta })
            waitFor(u) { it.sent == 1 }
            assertTrue(u.offer(jpeg) { """{"index":1,"epoch":7}""" })
            waitFor(u) { it.failed == 1 }
            assertTrue("the walk goes on", u.offer(jpeg) { """{"index":2,"epoch":7}""" })
            u.finish()
            val lost = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertTrue(lost.canSaveAsNew)
            assertEquals(2, lost.queued)
            assertEquals(3, https.server.requestCount)
        }
    }

    @Test fun aWalkWhosePlaceOrAreaIsGoneIsSavedWithoutItWhereTheServerRefusesIt() {
        val target = JoinedRoom.parse(
            """{"projectId":"p1","projectName":"Studio","areaId":"a1","areaName":"Booth","sessionLabel":"Walk"}""", owner,
        )!!
        for ((refused, kept) in listOf("Selected Place was not found" to null, "Selected Area was not found in this Place" to "p1")) {
            PendingWalk.acquire(temp.root, owner, grant, alice.plan(null, target))!!.apply {
                opened("sess-1")
                put(0, jpeg, meta)
                confirm(0, 7)
                release()
            }
            uploader().use { u ->
                val starts = ScanStarts(consent, u)
                restore(starts)
                val place = if (kept == null) "" else ""","projectId":"$kept""""
                respond(404, """{"error":"$refused"}""")
                respond(200, """{"sessionId":"sess-1","keyframeCount":1,"finalizedAt":"today"$place}""")
                assertTrue(starts.retrySave(owner))
                val saved = waitFor(u) { it.finalized || it.state == KeyframeUploader.State.FAILED }
                assertTrue("${saved.lastError}", saved.finalized)
                assertEquals("Check Place in editor", saved.room!!.message)
                assertFalse(saved.room!!.complete)
                fun named(key: String, body: kotlinx.serialization.json.JsonObject) = body[key]?.jsonPrimitive?.content
                val (first, second) = List(2) { Json.parseToJsonElement(request().body.readUtf8()).jsonObject }
                assertEquals("p1" to "a1", named("projectId", first) to named("areaId", first))
                assertEquals(kept to null, named("projectId", second) to named("areaId", second))
                assertTrue(temp.root.listFiles()!!.isEmpty())
            }
        }
    }

    @Test fun onlyTheUnacknowledgedTailReplaysAndTheServerMustConfirmAllFrames() {
        val walk = journal()
        walk.opened("sess-2")
        walk.put(0, jpeg, meta)
        val first = temp.root.walk().first { it.name == "0.frame" }
        val orphan = first.readBytes()
        walk.confirm(0, 7)
        first.writeBytes(orphan) // death between durable receipt and unlink
        walk.put(2, jpeg, """{"index":2,"epoch":7}""")
        walk.release()
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            respond(200, """{"ok":true,"index":2}""")
            https.server.enqueue(https.finalized("sess-2", 1))
            assertTrue(starts.retrySave(owner))
            val refused = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertFalse(refused.finalized)
            assertEquals(2, refused.sent)
            assertTrue(request().body.readUtf8().contains("\"index\":2"))
            assertEquals("/sessions/sess-2/finalize", request().path)
            https.server.enqueue(https.finalized("sess-2", 2))
            assertTrue(starts.retrySave(owner))
            waitFor(u) { it.finalized }
            assertEquals("/sessions/sess-2/finalize", request().path)
            assertEquals(3, https.server.requestCount)
        }
    }

    private fun metaOf(index: Int) = """{"index":$index,"epoch":7}"""
    private fun taken(index: Int) = respond(200, """{"ok":true,"index":$index}""")
    private fun tooLarge() = respond(413, """{"error":"keyframe exceeds 1000 bytes","maxBytes":1000}""")
    private fun settled(u: KeyframeUploader) = waitFor(u) { it.finalized || it.state == KeyframeUploader.State.FAILED }

    @Test fun aPhotoTheServerRefusesForGoodIsLeftOutAndTheWalkIsSaved() {
        respond(201, """{"sessionId":"sess-1"}""")
        tooLarge()
        taken(1)
        respond(400, """{"error":"Empty image field"}""")
        https.server.enqueue(https.finalized("sess-1", 1))
        uploader().use { u ->
            assertTrue(ScanStarts(consent, u).start(server, owner.account) is ScanStarts.Start.Started)
            repeat(3) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            u.finish()
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(1, saved.sent)
            assertEquals(2, saved.failed)
            assertEquals(0, saved.queued)
            val panel = PanelStatus.snapshot(PanelFixtures.ready().copy(upload = saved))
            assertTrue(panel.upload.value, panel.upload.value.contains("2 frames missing"))
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun retrySaveTriesEveryPhotoOnceMoreAndLeavesOutThoseRefusedAgain() {
        journal().apply {
            opened("sess-1")
            repeat(6) { put(it, jpeg, metaOf(it)) }
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            tooLarge()
            taken(1)
            repeat(4) { respond(413, "<html>413 Request Entity Too Large</html>") }
            https.server.enqueue(https.finalized("sess-1", 1))
            assertTrue(starts.retrySave(owner))
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(1, saved.sent)
            assertEquals(5, saved.failed)
            assertEquals(7, https.server.requestCount)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun aServerWithNoRoomForMoreSavesWhatItHas() {
        journal().apply {
            opened("sess-1")
            repeat(4) { put(it, jpeg, metaOf(it)) }
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            taken(0)
            respond(413, """{"error":"session keyframes would exceed 2147483648 bytes","maxBytes":2147483648}""")
            https.server.enqueue(https.finalized("sess-1", 1))
            assertTrue(starts.retrySave(owner))
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(1, saved.sent)
            assertEquals(3, saved.failed)
            assertEquals("the photos after it are not sent", 3, https.server.requestCount)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun aPhotoLeftOutBeforeARestartStillCountsAsMissing() {
        respond(201, """{"sessionId":"sess-1"}""")
        taken(0)
        tooLarge()
        taken(2)
        respond(503, "{}")
        uploader().use { u ->
            assertTrue(ScanStarts(consent, u).start(server, owner.account) is ScanStarts.Start.Started)
            repeat(4) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            u.finish()
            assertEquals("only the photo of the outage waits", 1, settled(u).queued)
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            taken(3)
            https.server.enqueue(https.finalized("sess-1", 3))
            assertTrue(starts.retrySave(owner))
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(3, saved.sent)
            assertEquals(1, saved.failed)
        }
    }

    @Test fun aWalkOfWhichTheServerTookNothingStaysOnTheHeadsetUntilItCanBeSaved() {
        val refuse = java.util.concurrent.atomic.AtomicBoolean(true)
        https.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val index = Regex("\"index\":(\\d+)").find(request.body.readUtf8())?.groupValues?.get(1)
                return when {
                    request.path == "/sessions" -> MockResponse().setResponseCode(201).setBody("""{"sessionId":"sess-1"}""")
                    index == null -> https.finalized("sess-1", 5)
                    refuse.get() -> MockResponse().setResponseCode(413).setBody("<html>413 Request Entity Too Large</html>")
                    else -> MockResponse().setBody("""{"ok":true,"index":$index}""")
                }
            }
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Started)
            repeat(4) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            waitFor(u) { it.holdingPhotos }
            assertTrue("the walk goes on", u.offer(jpeg) { index -> metaOf(index) })
            u.finish()
            repeat(2) {
                val held = settled(u)
                assertTrue(held.canRetrySave && !held.finalized)
                assertEquals(5, held.queued)
                if (it == 1) refuse.set(false)
                assertTrue(starts.retrySave(owner))
            }
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(5, saved.sent)
            assertEquals(0, saved.failed)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun aFullScanIsSaidWhileWalkingAndStopSavesWhatTheServerHas() {
        respond(201, """{"sessionId":"sess-1"}""")
        taken(0)
        respond(413, """{"error":"session keyframes would exceed 2147483648 bytes","maxBytes":2147483648}""")
        https.server.enqueue(https.finalized("sess-1", 1))
        uploader().use { u ->
            assertTrue(ScanStarts(consent, u).start(server, owner.account) is ScanStarts.Start.Started)
            repeat(2) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            val full = waitFor(u) { it.failed == 1 }
            assertFalse("no more photos are taken", u.hasRoom())
            assertEquals("Scan full · Stop to save it", PanelStatus.snapshot(PanelFixtures.ready().copy(upload = full)).upload.value)
            u.finish()
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(1, saved.sent)
        }
    }

    @Test fun aSaveWhoseAnswerWasLostIsFinishedByRetrySaveAndStillCountsWhatIsMissing() {
        respond(201, """{"sessionId":"sess-1"}""")
        taken(0)
        tooLarge()
        taken(2)
        tooLarge()
        // The server saved the room, but a proxy in front of it gave up waiting.
        respond(504, "{}")
        uploader().use { u ->
            assertTrue(ScanStarts(consent, u).start(server, owner.account) is ScanStarts.Start.Started)
            repeat(4) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            u.finish()
            val lost = settled(u)
            assertTrue("${lost.state}", lost.canRetrySave && !lost.finalized)
            assertEquals(1, lost.queued)
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            // The server had saved the room, so it takes no photo of this scan any more.
            respond(409, """{"error":"room-finalized"}""")
            https.server.enqueue(https.finalized("sess-1", 2))
            assertTrue(starts.retrySave(owner))
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(2, saved.sent)
            assertEquals(2, saved.failed)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun anOutageAfterARefusedPhotoKeepsEveryPhotoTheServerLacks() {
        respond(201, """{"sessionId":"sess-1"}""")
        taken(0)
        tooLarge()
        respond(503, "{}")
        uploader().use { u ->
            assertTrue(ScanStarts(consent, u).start(server, owner.account) is ScanStarts.Start.Started)
            repeat(4) { assertTrue(u.offer(jpeg) { index -> metaOf(index) }) }
            u.finish()
            val held = settled(u)
            assertTrue(held.canRetrySave && !held.finalized)
            assertEquals("the refused one, the one of the outage and the one after it", 3, held.queued)
            assertEquals("no save was asked for", 4, https.server.requestCount)
        }
    }

    @Test fun anAppKilledBetweenTheCheckpointAndTheDeleteCountsEachPhotoOnce() {
        journal().apply {
            opened("sess-1")
            repeat(3) { put(it, jpeg, metaOf(it)) }
            val left = temp.root.walk().filter { it.name == "0.frame" || it.name == "1.frame" }.associateWith { it.readBytes() }
            assertEquals(2, left.size)
            confirm(2, 7, listOf(0, 1))
            left.forEach { (file, bytes) -> file.writeBytes(bytes) }
            release()
        }
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            https.server.enqueue(https.finalized("sess-1", 1))
            assertTrue(starts.retrySave(owner))
            val saved = settled(u)
            assertTrue("${saved.lastError}", saved.finalized)
            assertEquals(1, saved.sent)
            assertEquals(2, saved.failed)
            assertEquals("no photo is sent again", 1, https.server.requestCount)
            assertTrue(temp.root.listFiles()!!.isEmpty())
        }
    }

    @Test fun regrantCannotReviveAnEarlierWithdrawnQueue() {
        val walk = journal()
        walk.opened("sess-3")
        walk.put(0, jpeg, meta)
        walk.release()
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            var deleted = ""
            u.onWithdrawn = { _, id ->
                assertTrue("the deletion is recorded before retirement", temp.root.walk().any { it.name == "checkpoint" })
                assertNull(consent.grantId(owner.server, owner.account))
                deleted = id.orEmpty()
            }
            restore(starts)
            assertEquals(KeyframeUploader.Withdrawn.DELETING, starts.withdraw())
            assertEquals("sess-3", deleted)
            assertFalse(starts.retrySave(owner))
            assertTrue(temp.root.listFiles()!!.isEmpty())
            assertEquals(0, https.server.requestCount)
            consent.grant(owner.server, owner.account)
            assertFalse(grant == consent.grantId(owner.server, owner.account))
        }
    }

    @Test fun changedIdentityAndConsentBlockReplaysEvenWithAValidLocalRecord() {
        val walk = journal()
        walk.put(0, jpeg, meta)
        walk.release()
        assertNull(PendingWalk.acquire(temp.root, owner.copy(server = owner.server + "other/"), grant))
        assertNull(PendingWalk.acquire(temp.root, owner.copy(account = "other"), grant))
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            consent.withdraw(owner.server, owner.account)
            assertFalse(starts.retrySave(owner))
            assertTrue(starts.hideReviewIfNeeded { null })
            assertEquals(KeyframeUploader.Withdrawn.NOTHING_SENT, starts.withdraw())
            assertEquals(0, https.server.requestCount)
        }
    }

    @Test fun aDamagedFrameIsNeitherPostedNorFinalized() {
        val walk = journal()
        walk.opened("sess-4")
        walk.put(0, jpeg, meta)
        walk.release()
        val file = temp.root.walk().first { it.name == "0.frame" }
        val bytes = file.readBytes()
        bytes[bytes.size - 1] = 8
        file.writeBytes(bytes.copyOf(bytes.size - 2))
        uploader().use { u ->
            val starts = ScanStarts(consent, u)
            restore(starts)
            assertTrue(starts.retrySave(owner))
            val state = waitFor(u) { it.state == KeyframeUploader.State.FAILED }
            assertFalse(state.finalized)
            assertEquals(0, https.server.requestCount)
            assertTrue(file.exists())
        }
    }

    @Test fun unavailableStorageDoesNotOpenAnUnrecoverableWalkOrFallBackToAnonymous() {
        val file = File(temp.root, "file")
        file.writeText("not a directory")
        KeyframeUploader(recoveryDir = { file }).use { u ->
            val starts = ScanStarts(consent, u)
            assertTrue(starts.start(server, owner.account) is ScanStarts.Start.Refused)
            assertEquals(0, https.server.requestCount)
        }
    }
}
