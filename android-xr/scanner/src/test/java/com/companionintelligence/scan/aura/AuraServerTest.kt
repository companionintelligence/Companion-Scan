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

class AuraServerTest {
    @get:Rule val temp = TemporaryFolder()

    private fun take(n: Int = 8, reset: Boolean = false, owner: String? = null): File {
        val dir = WalkStore.connected(temp.newFolder(), "https://scan.test", owner).allocate().apply { check(mkdir()) }
        File(dir, "keyframes.jsonl").bufferedWriter().use { out ->
            repeat(n) { i ->
                val name = "kf-0000$i.jpg"
                File(dir, name).writeText("DATA$i")
                out.appendLine("""{"file":"$name","index":$i,"timestamp":${10+i},"epoch":${if(reset && i>4)1 else 0},"bytes":5,"scaleMode":"native-metric","pose":{},"intrinsics":{},"receivedAt":111}""")
            }
        }
        return dir
    }

    private class Server {
        var failAt = -1
        var loseReply = -1
        var deletes = 0
        var cleanupQueued = false
        var missing: String? = null
        var owner: String? = null
        var created = 0
        var closed = false
        var redirect = false
        var badCount = false
        var failAfterClose = false
        var calls = 0
        val frames = mutableListOf<Int>()
        val session = "/sessions/sess-test"

        fun client(host: String = "https://scan.test", token: String = "") =
            AuraServer(host, token) { u ->
                object : HttpURLConnection(u) {
                    val body = ByteArrayOutputStream()
                    var reply = ""
                    override fun usingProxy() = false
                    override fun connect() {}
                    override fun disconnect() {}
                    override fun getOutputStream() = body
                    override fun getInputStream() = reply.byteInputStream()
                    override fun getErrorStream() = missing?.byteInputStream()
                    override fun getResponseCode(): Int {
                        calls++
                        assertFalse(instanceFollowRedirects)
                        if (redirect) return 307
                        if (url.path == session && missing != null) return 404
                        val who = owner?.let { ""","owner":{"sub":"$it"}""" }.orEmpty()
                        val done = if (closed) ""","registeredScanId":"aura-123","finalizedAt":"2026-11-01"""" else ""
                        reply = when (url.path) {
                            "/health" -> """{"status":"ok"}"""
                            "/authenticate/status" -> """{"enabled":${owner != null}}"""
                            "/authenticate/whoami" -> {
                                assertEquals("Bearer $token", getRequestProperty("Authorization"))
                                """{"sub":"$owner"}"""
                            }
                            "/sessions" -> {
                                created++
                                """{"sessionId":"sess-test"$who}"""
                            }
                            session -> if (requestMethod == "DELETE") {
                                assertNull(url.query)
                                assertFalse(closed)
                                deletes++
                                """{"sessionId":"sess-test","ok":true,"pending":$cleanupQueued}"""
                            } else """{"sessionId":"sess-test","keyframeCount":${if(badCount)0 else frames.size},"keyframeIndices":$frames$done$who}"""
                            "$session/keyframes" -> {
                                val raw = body.toString("UTF-8")
                                val meta = Json.parseToJsonElement(raw.substringAfter("\r\n\r\n").substringBefore("\r\n")).jsonObject
                                val i = meta.getValue("index").jsonPrimitive.int
                                assertFalse(meta.containsKey("receivedAt"))
                                assertTrue(raw.contains("DATA$i\r\n--"))
                                assertTrue(raw.contains("filename=\"kf-0000$i.jpg\""))
                                assertFalse(closed)
                                if (i == failAt) throw IOException("Transient failure")
                                frames.add(i)
                                if (loseReply == i) throw IOException("Lost reply")
                                """{"ok":true,"index":$i}"""
                            }
                            "$session/finalize" -> {
                                assertFalse(closed)
                                assertTrue(body.toString("UTF-8").contains("\"source\":\"session-stream\""))
                                closed = true
                                if (failAfterClose) throw IOException("Lost final acknowledgement")
                                """{"registeredScanId":"aura-123"}"""
                            }
                            else -> error(url.path)
                        }
                        return 200
                    }
                }
            }
    }

    private fun AuraServer.save(dir: File) = upload(dir, "Desk") { _, _ -> }

    @Test fun originAndRedirectChecksPrecedePrivateTransfers() {
        val api = Server()
        for (bad in listOf("http://scan.test", "http://127.0.0.1:18720", "https://a@b", "https://site/path",
            "https://site/#secret", "https://site?x=y", "https://site:65536", "https://site\\@evil")) {
            assertThrows(IllegalArgumentException::class.java) { api.client(bad) }
        }
        assertThrows(IllegalArgumentException::class.java) { api.client("http://127.0.0.1:18719", "secret") }
        assertThrows(IllegalArgumentException::class.java) { api.client(token = "bad\r\nheader") }
        val local = api.client("http://127.0.0.1:18719")
        assertTrue(local.check().contains("USB"))
        api.redirect = true
        assertThrows(IOException::class.java) { local.save(take()) }
        assertEquals(0, api.created)
    }

    @Test fun mixedEpochShortAndUnsafeRecordingsNeverReachNetwork() {
        val api = Server()
        val bad = take()
        val f = File(bad, "keyframes.jsonl")
        f.writeText(f.readText().replace("kf-00002.jpg", "../escape.jpg"))
        for (dir in listOf(bad, take(7), take(reset = true))) {
            assertThrows(IllegalArgumentException::class.java) { api.client().save(dir) }
        }
        assertEquals(0, api.calls)
    }

    @Test fun retriesAreBoundToTheTakeServerAndSubject() {
        val dir = take(owner = "alice")
        val api = Server().apply { owner = "alice"; failAt = 3 }
        val first = api.client(token = "secret")
        assertThrows(IOException::class.java) { first.save(dir) }
        assertEquals(listOf(0,1,2), api.frames)
        assertFalse(File(dir, ".transfer.json").readText().contains("secret"))
        api.failAt = -1
        api.owner = "robin"
        assertThrows(IllegalStateException::class.java) { api.client(token = "other").save(dir) }
        api.owner = "alice"
        assertThrows(IllegalStateException::class.java) { api.client("https://different.test", "secret").save(dir) }
        val f = File(dir, "kf-00002.jpg")
        f.writeText("other")
        assertThrows(IllegalStateException::class.java) { first.save(dir) }
        f.writeText("DATA2")
        assertEquals("aura-123", api.client(token = "fresh").save(dir))
        assertEquals(1, api.created)
        assertEquals((0..7).toList(), api.frames)
    }

    @Test fun stopAfterAFrameNeverStartsAnotherRequest() {
        val dir = take()
        val api = Server()
        try {
            assertThrows(InterruptedException::class.java) {
                api.client().upload(dir, "Desk") { done, _ -> if (done == 2) Thread.currentThread().interrupt() }
            }
        } finally {
            Thread.interrupted()
        }
        assertEquals(listOf(0, 1), api.frames)
        assertFalse(api.closed)
        assertEquals("aura-123", api.client().save(dir))
        assertEquals(1, api.created)
    }

    @Test fun responseLostAfterCommitDoesNotRegisterAgain() {
        val dir = take()
        val api = Server().apply { failAfterClose = true }
        val client = api.client()
        assertThrows(IOException::class.java) { client.save(dir) }
        assertEquals("aura-123", client.save(dir))
        assertEquals(1, api.created)
        api.badCount = true
        assertThrows(IllegalStateException::class.java) { client.save(dir) }
    }

    @Test fun liveSendsJustCommittedRowsThenManualSaveResumesAfterRestart() {
        val dir = take()
        val manifest = File(dir, "keyframes.jsonl")
        val rows = manifest.readLines()
        manifest.writeText(rows.first()+"\n{")
        val api = Server()
        val stream = api.client().live(dir)
        assertEquals(0, stream.send(0))
        assertEquals(0, api.calls)
        assertEquals(1, stream.send(1))
        assertEquals(listOf(0), api.frames)
        assertTrue(AuraServer.hasPendingUpload(dir))
        assertFalse(api.closed)
        manifest.appendText(rows.drop(1).joinToString("\n", postfix = "\n").drop(1))
        assertEquals(4, stream.send(4))
        assertEquals(4, stream.send(4))
        assertEquals((0..3).toList(), api.frames)
        stream.cancel()
        assertThrows(InterruptedException::class.java) { stream.send(8) }
        assertFalse(api.closed)
        assertEquals("aura-123", api.client().save(dir))
        assertEquals((0..7).toList(), api.frames)
        assertFalse(AuraServer.hasPendingUpload(dir))
        assertEquals(1, api.created)
        assertThrows(IllegalStateException::class.java) { api.client().withdraw(dir) }
        assertEquals(0, api.deletes)
    }

    @Test fun liveLostReplyReconcilesBeforeRetryAndNeverFinalizesByItself() {
        val dir = take()
        val api = Server().apply { loseReply = 1 }
        val client = api.client()
        val stream = client.live(dir)
        assertThrows(IOException::class.java) { stream.send(3) }
        assertEquals(8, stream.send(8))
        assertFalse(api.closed)
        assertEquals((0..7).toList(), api.frames)
        assertEquals("aura-123", client.save(dir))
        assertEquals(1, api.created)
    }

    @Test fun failedLivePinsEvenUnacknowledgedPhotoAndRejectsServerAndAccountDrift() {
        val dir = take(owner = "alice")
        val api = Server().apply { owner = "alice"; failAt = 2 }
        val a = api.client(token = "private")
        assertThrows(IOException::class.java) { a.live(dir).send(3) }
        api.failAt = -1
        assertThrows(IllegalStateException::class.java) { api.client("https://other.test", "private").save(dir) }
        api.owner = "bob"
        val b = api.client(token = "different")
        assertThrows(IllegalStateException::class.java) { b.live(dir).send(8) }
        assertThrows(IllegalStateException::class.java) { b.withdraw(dir) }
        api.owner = "alice"
        File(dir, "kf-00002.jpg").writeText("other")
        assertThrows(IllegalStateException::class.java) { a.save(dir) }
        assertEquals(1, api.created)
        assertEquals(0, api.deletes)
        assertEquals(listOf(0,1), api.frames)
        assertFalse(File(dir, ".transfer.json").readText().contains("private"))
    }

    @Test fun shortWalkCannotFinalizeAndOnlyConfirmedWithdrawalClearsPendingState() {
        val dir = take(2)
        val api = Server().apply { cleanupQueued = true }
        val client = api.client()
        client.live(dir).send(2)
        assertThrows(IllegalArgumentException::class.java) { client.save(dir) }
        assertThrows(IllegalStateException::class.java) { client.withdraw(dir) }
        assertTrue(AuraServer.hasPendingUpload(dir))
        api.cleanupQueued = false
        client.withdraw(dir)
        assertFalse(AuraServer.hasPendingUpload(dir))
        assertTrue(File(dir,"kf-00001.jpg").isFile)
        assertFalse(api.closed)
        assertEquals(2, api.deletes)
    }

    @Test fun anotherEpochIsNeverAddedToALiveSession() {
        val dir = take(reset = true)
        val api = Server()
        val stream = api.client().live(dir)
        assertEquals(5,stream.send(5))
        assertThrows(IllegalArgumentException::class.java) { stream.send(6) }
        assertEquals((0..4).toList(),api.frames)
        assertFalse(api.closed)
    }

    @Test fun withdrawalRecognizesCompletedCleanupButNeverTrustsAProxy404() {
        val dir = take(1)
        val api = Server().apply { cleanupQueued = true }
        val client = api.client()
        client.live(dir).send(1)
        assertThrows(IllegalStateException::class.java) { client.withdraw(dir) }
        api.missing = "<html>Not Found</html>"
        assertThrows(IOException::class.java) { client.withdraw(dir) }
        assertTrue(AuraServer.hasPendingUpload(dir))
        api.missing = """{"error":"Session not found"}"""
        client.withdraw(dir)
        assertFalse(AuraServer.hasPendingUpload(dir))
        assertEquals(1, api.deletes)
    }

    @Test fun noReceiptNeverTransfersAcrossUsersServersOrAnonymousSessions() {
        val dir = take(owner = "alice")
        val api = Server()
        val base = requireNotNull(dir.parentFile?.parentFile)
        assertTrue(api.client().library(base).entries().isEmpty())
        assertThrows(IllegalStateException::class.java) { api.client().save(dir) }
        api.owner = "bob"
        assertTrue(api.client(token = "second").library(base).entries().isEmpty())
        assertThrows(IllegalStateException::class.java) { api.client(token = "second").live(dir).send(1) }
        api.owner = "alice"
        assertThrows(IllegalStateException::class.java) { api.client("https://other.test", "a").save(dir) }
        assertEquals(0, api.created)
        assertEquals(dir, api.client(token = "fresh").library(base).entries().single().dir)
        assertEquals("aura-123", api.client(token = "fresh").save(dir))
    }

    @Test fun legacyReceiptRecoveryOnlyMovesVerifiedWalkForOriginalAccount() {
        val dir = take(owner = "alice")
        val base = requireNotNull(dir.parentFile?.parentFile)
        val api = Server().apply { owner = "alice" }
        api.client(token = "old").live(dir).send(2)
        val legacy = File(base, dir.name)
        check(dir.renameTo(legacy))
        val unrelated = File(base, take().name)
        check(take().renameTo(unrelated))
        api.owner = "bob"
        assertTrue(api.client(token = "other").library(base).entries().isEmpty())
        assertTrue(legacy.exists())
        api.owner = "alice"
        assertTrue(api.client("https://other.test", "fresh").library(base).entries().isEmpty())
        val restored = api.client(token = "fresh").library(base)
        assertEquals(dir, restored.entries().single().dir)
        assertTrue(unrelated.exists())
        assertEquals("aura-123", api.client(token = "fresh").save(dir))
        assertEquals(1, api.created)
    }

    @Test fun withdrawalChecksOnlyTheReceiptPrefixWhenTheNextLocalWriteWasInterrupted() {
        for (tornLine in listOf(true, false)) {
            val dir = take(3, owner = "alice")
            val api = Server().apply { owner = "alice" }
            val client = api.client(token = "original")
            client.live(dir).send(2)
            val journal = File(dir, "keyframes.jsonl")
            if (tornLine) journal.writeText(journal.readText().dropLast(8))
            else check(File(dir, "kf-00002.jpg").delete())
            val contents = journal.readText()
            assertTrue(AuraServer.hasPendingUpload(dir))
            assertThrows(IllegalArgumentException::class.java) { client.save(dir) }
            client.withdraw(dir)
            assertEquals(1, api.deletes)
            assertFalse(AuraServer.hasPendingUpload(dir))
            assertEquals(contents, journal.readText())
            assertTrue(File(dir, "kf-00001.jpg").exists())
        }
    }

    @Test fun withdrawalRefusesChangedPinnedPhotoAndRemoteExtrasEvenWithAnInterruptedTail() {
        val dir = take(2)
        val api = Server()
        val client = api.client()
        client.live(dir).send(2)
        File(dir,"keyframes.jsonl").appendText("{")
        api.frames.add(2)
        assertThrows(IllegalStateException::class.java) { client.withdraw(dir) }
        api.frames.removeAt(2)
        File(dir,"kf-00001.jpg").writeText("other")
        assertThrows(IllegalStateException::class.java) { client.withdraw(dir) }
        assertEquals(0, api.deletes)
        assertTrue(AuraServer.hasPendingUpload(dir))
    }
}
