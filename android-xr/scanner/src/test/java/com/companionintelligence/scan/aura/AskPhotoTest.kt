package com.companionintelligence.scan.aura

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AskPhotoTest {
    @get:Rule val folder = TemporaryFolder()
    private fun frame(origin: String = "https://scan.example", owner: String? = "test"): File =
        File(WalkStore.connected(folder.newFolder(), origin, owner).allocate().apply { check(mkdir()) }, "kf-00007.jpg").apply {
        writeBytes(byteArrayOf(-1, -40) + "testpixels".toByteArray() + byteArrayOf(-1, -39))
    }

    private class Fake {
        val requests = mutableMapOf<String, String>()
        var redirect = false
        var authenticated = true
        var signedIn = true
        var catalog = """{"defaultModel":"local","models":["qwen:9b","local"]}"""
        fun connect(url: URL): HttpURLConnection {
            return object : HttpURLConnection(url) {
                val sent = ByteArrayOutputStream()
                var reply = ""
                override fun connect() {}
                override fun usingProxy() = false
                override fun disconnect() {}
                override fun getOutputStream() = sent
                override fun getInputStream() = reply.byteInputStream()
                override fun getResponseCode(): Int {
                    assertFalse(instanceFollowRedirects)
                    assertFalse(useCaches)
                    requests[url.path] = sent.toString("UTF-8")
                    if (url.path.startsWith("/authenticate/whoami") || doOutput) {
                        assertEquals(if (authenticated) "Bearer session" else null, getRequestProperty("Authorization"))
                    }
                    reply = when (url.path) {
                        "/capture/ask/models" -> {
                            assertEquals("Bearer session", getRequestProperty("Authorization"))
                            catalog
                        }
                        "/health" -> """{"status":"ok"}"""
                        "/authenticate/status" -> """{"enabled":$authenticated}"""
                        "/authenticate/whoami" -> if (signedIn) """{"sub":"test"}""" else return 401
                        "/infer" -> if (redirect) return 307 else """
                            [{"label":"chair","confidence":0.97,"description":"private name"},
                             {"label":"chair","confidence":0.78},
                             {"label":"door","confidence":0.12},
                             {"label":"text from a label","confidence":0.8}]
                        """
                        "/capture/ask" -> """{"answer":"Two possible chairs."}"""
                        else -> error("Unexpected request")
                    }
                    return 200
                }
            }
        }
    }

    @Test fun sendsOnlyOneImageAndSummarizesTentativeDetections() {
        val f = Fake()
        val answer = AskPhoto("https://scan.example", "session", f::connect).ask(frame(), "What is here?")
        assertTrue(answer.contains("Two possible chairs."))
        val image = f.requests.getValue("/infer")
        assertTrue(image.contains("testpixels"))
        assertFalse(image.contains("What is here?"))
        assertFalse(image.contains("kf-00007"))
        val turn = Json.parseToJsonElement(f.requests.getValue("/capture/ask")).jsonObject
        assertEquals("What is here?", turn.getValue("question").jsonPrimitive.content)
        val live = turn.getValue("live").jsonObject
        assertEquals(JsonNull, live.getValue("planes"))
        assertFalse(live.getValue("tracking").jsonPrimitive.boolean)
        assertTrue(live.getValue("truncated").jsonPrimitive.boolean)
        assertEquals(1, live.getValue("photos").jsonPrimitive.int)
        assertEquals(Json.parseToJsonElement("""[{"kind":"chair","count":2,"uncertain":2}]"""),
            live.getValue("observations"))
        assertFalse(turn.toString().contains("testpixels"))
        assertFalse(turn.toString().contains("private name"))
    }

    @Test fun usbReportsOnlyTentativeLabelsWithoutSendingQuestion() {
        val f = Fake().apply { authenticated = false }
        val result = AskPhoto("http://127.0.0.1:18719", "", f::connect).ask(frame("http://127.0.0.1:18719", null), "My question")
        assertTrue(result.contains("chair × 2"))
        assertTrue(result.contains("Sign in"))
        assertFalse(f.requests.containsKey("/capture/ask"))
        assertTrue(f.requests.values.none { it.contains("My question") })
    }

    @Test fun expiredSessionCannotSendPhoto() {
        val f = Fake().apply { signedIn = false }
        assertThrows(IOException::class.java) { AskPhoto("https://scan.example", "session", f::connect).ask(frame(), "What?") }
        assertFalse(f.requests.containsKey("/infer"))
    }

    @Test fun redirectsNeverCarryCameraDataToAnotherServer() {
        val f = Fake().apply { redirect = true }
        assertThrows(IOException::class.java) { AskPhoto("https://scan.example", "session", f::connect).ask(frame(), "What?") }
        assertFalse(f.requests.containsKey("/capture/ask"))
    }

    @Test fun malformedFramesAndQuestionsNeverReachNetwork() {
        val f = Fake()
        val service = AskPhoto("https://scan.example", "session", f::connect)
        val photo = frame()
        assertThrows(IllegalArgumentException::class.java) { service.ask(photo, " ") }
        assertThrows(IllegalArgumentException::class.java) { service.ask(photo, "a".repeat(1001)) }
        photo.writeText("unrelated content")
        assertThrows(IllegalArgumentException::class.java) { service.ask(photo, "What?") }
        assertTrue(f.requests.isEmpty())
    }

    @Test fun cannotSendAnotherAccountsPhotoEvenWithoutReceipt() {
        val f = Fake()
        assertThrows(IllegalStateException::class.java) {
            AskPhoto("https://scan.example", "session", f::connect).ask(frame(owner = "other"), "What?")
        }
        assertFalse(f.requests.containsKey("/infer"))
        assertFalse(f.requests.containsKey("/capture/ask"))
    }

    @Test fun serverChoicesUseAnAuthenticatedCatalogAndOnlySendExplicitModelIds() {
        val f = Fake()
        val client = AuraServer("https://scan.example", "session", f::connect)
        val choices = client.models()
        assertEquals(listOf("local", "qwen:9b"), choices)
        AskPhoto(client.origin, "session", f::connect).ask(frame(), "What?", choices[1])
        val body = Json.parseToJsonElement(f.requests.getValue("/capture/ask")).jsonObject
        assertEquals("qwen:9b", body.getValue("modelId").jsonPrimitive.content)
        assertFalse(f.requests.getValue("/infer").contains("qwen:9b"))
        f.catalog = """{"defaultModel":"local","models":["local","https://external.invalid"]}"""
        assertThrows(IllegalArgumentException::class.java) { client.models() }
        assertThrows(IllegalStateException::class.java) { AuraServer(client.origin, "", f::connect).models() }
    }
}
