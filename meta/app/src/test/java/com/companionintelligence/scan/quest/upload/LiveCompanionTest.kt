package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.PendingSignIn
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.auth.SignInStore
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.SceneAnchor
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

class LiveCompanionTest {
    private val chair = SceneAnchor(329831L, "Chair", .9f, true, Vec3.ZERO, Quat.IDENTITY, Vec3.X)
    private val floor = RoomPlane(991L, "Floor", listOf(Vec3.Y))

    @Test
    fun localCommandsNeverEnterTheRequestOrItsHistory() {
        for (local in listOf("Rescan selected", "Rescan status", "Stop guiding", "Rescan my private nickname",
            "Rescan: my fixture-label", "Rescan, please, my fixture-label", "Rescan:my fixture-label",
            "Could you please re-scan the private nickname?", "Did we get my private nickname yet?",
            "Can you please rescan this wall?", "How about now?", "Stop guide", "Stop guiding me")) {
            assertTrue(runCatching { LiveCompanion.summary(local, emptyList(), true, 1, null) }.isFailure)
            assertTrue(runCatching {
                LiveCompanion.summary("Count chairs", emptyList(), true, 1, null, listOf(CompanionTurn(local, "Private")))
            }.isFailure)
        }
    }

    @Test
    fun onlyTwoCompletePairsStayWithinTheCurrentOwnerCaptureAndOrigin() {
        val memory = CompanionHistory()
        val owner = SentAs("https://scan.example", "owner@example.org")
        val scope = CompanionHistory.Scope(owner, 16L, 0)
        assertTrue(memory.previous(scope).isEmpty())
        for (index in 1..3) memory.remember(scope, "Question $index", CompanionReply("Companion Hub  ·  Answer $index"))
        memory.remember(scope, "Retry", CompanionReply("Unavailable", answered = false))
        val body = LiveCompanion.summary("Check again", listOf(chair), true, 1, null, memory.previous(scope))
        assertEquals(Json.parseToJsonElement("""[
          {"role":"user","content":"Question 2"},{"role":"assistant","content":"Answer 2"},
          {"role":"user","content":"Question 3"},{"role":"assistant","content":"Answer 3"}
        ]"""), body["history"])
        assertFalse(body.toString().contains("owner@example.org"))
        for (other in listOf(scope.copy(epoch = 1), scope.copy(capture = 17L),
                scope.copy(owner = owner.copy(account = "different@example.org")),
                scope.copy(owner = owner.copy(server = "https://other.example")))) {
            assertTrue(memory.previous(other).isEmpty())
            memory.remember(scope, "Stale", CompanionReply("Wrong"))
            assertTrue(memory.previous(other).isEmpty())
            memory.previous(scope)
            memory.remember(scope, "Bounded?", CompanionReply("x".repeat(999) + "📷"))
            assertEquals(999, memory.previous(scope).single().answer.length)
        }
        memory.clear()
        memory.remember(scope, "Stale", CompanionReply("Wrong"))
        assertTrue(memory.previous(scope).isEmpty())
    }

    @Test
    fun weakAndUnplacedAnchorsNeedAnotherViewOnBothWristAndServer() {
        val items = listOf(chair.copy(confidence = .65f), chair.copy(confidence = .64f),
            chair.copy(estimated = false), chair.copy(confidence = Float.NaN))
        assertEquals(listOf(false, true, true, true), items.map { it.uncertain })
        val live = LiveCompanion.summary("What?", items, true, 1, null).getValue("live").jsonObject
        val tag = live.getValue("observations").jsonArray.single().jsonObject
        assertEquals("3", tag["uncertain"].toString())
    }

    @Test
    fun summaryCountsOnlyKnownNounsAndTrackingGatesObservationsAndPlanes() {
        val items = listOf(chair, chair.copy(id = 10L, estimated = false),
            chair.copy(id = 11L, label = "Alice's chair"), chair.copy(id = 12L, label = "person"))
        val sent = LiveCompanion.summary("What?", items, true, 5, listOf(floor))
        assertEquals(Json.parseToJsonElement("""
            {"question":"What?","live":{"tracking":true,"photos":5,"truncated":false,
              "observations":[{"kind":"chair","count":2,"uncertain":1},{"kind":"object","count":2,"uncertain":0}],
              "planes":{"floors":1,"walls":0,"ceilings":0}}}
        """), sent)
        val lost = LiveCompanion.summary("What?", items, false, 100001, listOf(floor))
        assertEquals(Json.parseToJsonElement("""
            {"question":"What?","live":{"tracking":false,"photos":100000,"truncated":true,"observations":[],"planes":null}}
        """), lost)
        val many = ("bicycle car motorcycle airplane bus train truck boat bench bird cat dog horse sheep cow elephant " +
            "bear zebra giraffe backpack umbrella handbag tie suitcase frisbee skis snowboard kite bottle cup fork knife spoon")
            .split(" ").mapIndexed { i, name -> chair.copy(id = i.toLong(), label = name) }
        val clipped = LiveCompanion.summary("What?", many, true, 2, null).getValue("live").jsonObject
        assertEquals(32, clipped.getValue("observations").jsonArray.size)
        assertEquals("true", clipped.getValue("truncated").toString())
        assertEquals("null", clipped.getValue("planes").toString())
    }

    @Test
    fun authenticatedPostUsesScanAccountAndPathAndRejectsChangedAccountsAndRedirects() {
        val https = HttpsTestServer()
        try {
            val owner = SentAs(https.server.url("/team/").toString(), "me@example.org")
            val store = object : SignInStore {
                override var pending: PendingSignIn? = null
                override var session: ShellSession? = ShellSession("sample", owner.server, owner.account)
                override var seenCodes = emptyList<String>()
            }
            val client = LiveCompanion(https.client.newBuilder().addInterceptor(SessionBearer(store)).build())
            fun ask(): CompanionReply {
                val q = ArrayBlockingQueue<CompanionReply>(1)
                client.ask(owner, "How many?", listOf(chair), true, 1, null) { q.offer(it) }
                return requireNotNull(q.poll(4, TimeUnit.SECONDS))
            }
            https.server.enqueue(MockResponse().setBody("""
                {"answer":"One chair.","mode":"evidence","actions":[{"id":"find:chair"},{"id":"guide"},{"id":"delete"}]}
            """))
            assertEquals(CompanionReply("Scan evidence  ·  One chair.", "chair", true), ask())
            val request = https.server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/team/capture/ask", request.path)
            assertEquals("Bearer sample", request.getHeader("Authorization"))
            assertEquals(LiveCompanion.summary("How many?", listOf(chair), true, 1, null).toString(), request.body.readUtf8())
            https.server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", https.server.url("/elsewhere")))
            https.server.enqueue(MockResponse().setBody("x".repeat(66000)))
            assertTrue(ask().text.contains("unavailable"))
            assertTrue(ask().text.contains("unavailable"))
            store.session = ShellSession("other", owner.server, "someone@example.org")
            assertTrue(ask().text.contains("unavailable"))
            assertEquals(3, https.server.requestCount)
        } finally {
            https.close()
        }
    }

    @Test
    fun aRefusalSaysWhetherAnotherSignInWouldHelp() {
        val https = HttpsTestServer()
        try {
            val owner = SentAs(https.server.url("/").toString(), "me@example.org")
            val signedIn = https.client.newBuilder().addInterceptor {
                it.proceed(it.request().newBuilder().header("Authorization", "Bearer sample").build())
            }.build()
            val refusals = mapOf(
                401 to "Check your sign-in after saving.",
                // A server with its sign-in off knows nobody, whatever token comes (server/scene_agent/routes.ts).
                403 to "Hub answers need a server with sign-in on. The local guide still works.",
            )
            for ((status, words) in refusals) {
                https.server.enqueue(MockResponse().setResponseCode(status).setBody("private detail"))
                val q = ArrayBlockingQueue<CompanionReply>(1)
                LiveCompanion(signedIn).ask(owner, "What is here?", emptyList(), true, 1, null) { q.offer(it) }
                assertEquals(CompanionReply(words, answered = false), q.poll(4, TimeUnit.SECONDS))
            }
        } finally {
            https.close()
        }
    }

    @Test
    fun noActionsFromModelProseOrArbitraryNames() {
        val result = LiveCompanion.reply("""
            {"answer":"find:chair, guide","actions":[{"id":"find:Bob's Chair"},{"id":"guide:remote"},{"id":"navigate"}]}
        """)
        assertNull(result.find)
        assertFalse(result.guide)
    }
}
