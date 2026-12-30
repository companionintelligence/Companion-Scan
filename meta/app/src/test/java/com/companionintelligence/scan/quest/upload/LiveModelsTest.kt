package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

class LiveModelsTest {
    private val owner = SentAs("https://scan.example/", "a@example.org")
    private val catalog = """{"defaultModel":"first","models":["second:2","first"]}"""

    @Test fun onlyLocalUniqueModelsWithAnExplicitDefault() {
        assertEquals(listOf("first", "second:2"), LiveModels.parse(catalog))
        for (bad in listOf("first", "cloud:a", "a/cloud:model", "auto", "AUTO:2", "a://b", "../a",
            "a\n", "a b", "x".repeat(201))) {
            assertNull(LiveModels.parse(catalog.replace("second:2", bad)))
        }
        assertNull(LiveModels.parse(catalog.replaceFirst("first", "missing")))
        assertNull(LiveModels.parse("[]"))
    }

    @Test fun accountServerAndRefreshFenceTheSelectionAndLateReplies() {
        for (other in listOf(null, owner.copy(account = "b@example.org"), owner.copy(server = "https://other.example/"))) {
            val state = LiveModels()
            state.bind(owner)
            val ticket = state.begin()
            state.receive(ticket, LiveModels.parse(catalog))
            assertFalse(state.select(ticket, "unknown"))
            assertTrue(state.select(ticket, "second:2"))
            assertEquals("second:2", state.view.selected)
            val refresh = state.begin()
            assertFalse(state.select(ticket, "first"))
            state.receive(refresh, listOf("first"))
            assertTrue(state.view.blocked)
            assertEquals("second:2", state.view.selected)
            val late = state.begin()
            state.bind(other)
            state.receive(late, LiveModels.parse(catalog))
            assertNull(state.view.selected)
            assertTrue(state.view.ids.isEmpty())
            assertEquals(other != null, state.view.signedIn)
            assertFalse(state.select(late, "first"))
        }
    }

    @Test fun choosingDefaultUnpinsTheModelEvenIfTheServerLaterChangesItsDefault() {
        val models = LiveModels()
        models.bind(owner)
        val ticket = models.begin()
        models.receive(ticket, LiveModels.parse(catalog))
        assertTrue(models.select(ticket, "second:2"))
        assertTrue(models.select(ticket, "first"))
        assertNull(models.view.selected)
        assertFalse(LiveCompanion.summary("Which?", emptyList(), true, 0, null,
            modelId = models.view.selected).containsKey("modelId"))
        models.receive(models.begin(), listOf("new"))
        assertFalse(models.view.blocked)
        assertEquals("Default · new", models.view.current)
    }

    @Test fun signedInCatalogAndExplicitSelectionUseOnlyThisScanRoute() {
        val https = HttpsTestServer()
        try {
            val user = owner.copy(server = https.server.url("/team/").toString())
            val client = LiveCompanion(https.client.newBuilder().addInterceptor {
                it.proceed(it.request().newBuilder().header("Authorization", "Bearer fixture").build())
            }.build())
            fun load(response: MockResponse): List<String> {
                https.server.enqueue(response)
                val results = ArrayBlockingQueue<List<String>>(1)
                client.models(user) { results.offer(it.orEmpty()) }
                return requireNotNull(results.poll(4, TimeUnit.SECONDS))
            }
            assertEquals(listOf("first", "second:2"), load(MockResponse().setBody(catalog)))
            val get = https.server.takeRequest()
            assertEquals("GET", get.method)
            assertEquals("/team/capture/ask/models", get.path)
            assertEquals("Bearer fixture", get.getHeader("Authorization"))
            https.server.enqueue(MockResponse().setBody("""{"answer":"A chair"}"""))
            val answer = ArrayBlockingQueue<CompanionReply>(1)
            client.ask(user, "What?", emptyList(), true, 0, null, modelId = "second:2") { answer.offer(it) }
            assertTrue(requireNotNull(answer.poll(4, TimeUnit.SECONDS)).answered)
            assertTrue(https.server.takeRequest().body.readUtf8().contains(""""modelId":"second:2""""))
            assertTrue(load(MockResponse().setResponseCode(307).setHeader("Location", https.server.url("/other"))).isEmpty())
            assertTrue(load(MockResponse().setBody(catalog + " ".repeat(32768))).isEmpty())
            assertTrue(load(MockResponse().setResponseCode(403)).isEmpty())
            https.server.enqueue(MockResponse().setResponseCode(400).setBody("""{"code":"invalid-model"}"""))
            client.ask(user, "Again?", emptyList(), true, 0, null, modelId = "second:2") { answer.offer(it) }
            val refused = requireNotNull(answer.poll(4, TimeUnit.SECONDS))
            assertFalse(refused.answered)
            assertTrue(refused.modelRejected)
            assertEquals(6, https.server.requestCount) // No retry on a different model.

        } finally {
            https.close()
        }
    }
}
