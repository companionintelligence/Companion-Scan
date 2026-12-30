package com.companionintelligence.scan.aura

import java.net.HttpURLConnection
import org.junit.Assert.*
import org.junit.Test

class AuraSolveTest {
    private fun read(body: String, status: Int = 200) = AuraSolve("https://scan.test", "fixture") { url ->
        assertEquals("https://scan.test/worlds/default/jobs", url.toString())
        object : HttpURLConnection(url) {
            override fun usingProxy() = false
            override fun connect() {}
            override fun disconnect() {}
            override fun getResponseCode(): Int {
                assertFalse(instanceFollowRedirects)
                assertEquals("GET", requestMethod)
                assertEquals("Bearer fixture", getRequestProperty("Authorization"))
                return status
            }
            override fun getInputStream() = body.byteInputStream()
        }
    }.summary("scan-a")

    private val valid = """{"scanId":"scan-a","type":"colmap-poses","status":"completed","artifacts":[
        {"type":"colmap-poses","metadata":{"degenerate":false,"reviewStatus":"ready","registeredImages":18,"sessionId":"sess-a"}},
        {"type":"scan-glb","metadata":{"scanId":"scan-a","sessionId":"sess-a","pointCount":1294}}]}"""

    @Test fun requiresMatchingGeometryAndQuality() {
        assertTrue(read("[$valid]").contains("18 photos aligned · 1294 points"))
        for (bad in listOf(
            valid.replace("1294","null"), valid.replace("ready","needs-review"),
            valid.replace("false","true"), valid.replace("scan-glb","other"),
            valid.replace("sess-a\",\"pointCount", "sess-b\",\"pointCount"),
            valid.replace("scan-a\",\"sessionId","scan-b\",\"sessionId"),
        )) assertFalse(read("[$bad]").contains("ready"))
    }

    @Test fun mostRecentSolveForThisScanOnly() {
        val other = valid.replace("scan-a","scan-b")
        val training = valid.replace("colmap-poses","splat-train")
        val pending = """{"scanId":"scan-a","type":"colmap-poses","status":"processing","payload":{"frameCount":25}}"""
        assertTrue(read("[$other,$training]").contains("unavailable"))
        assertTrue(read("[$other,$training,$pending,$valid]").contains("25 photos"))
        assertTrue(read("[${pending.replace("processing","queued")}]").contains("queued"))
    }

    @Test fun skippedOrPoorGeometryNeverClaimsSuccess() {
        val skipped = """{"scanId":"scan-a","type":"colmap-poses","status":"completed","payload":{"frameCount":5},"outcome":"skipped"}"""
        assertTrue(read("[$skipped]").contains("at least 8"))
        assertTrue(read("[${valid.replace("scan-glb","colmap-poses-skip")}]").contains("skipped"))
        val poor = valid.replace("\"degenerate\":false","\"degenerate\":true,\"degenerateReasons\":[\"no-station-baseline\"]")
        assertTrue(read("[$poor]").contains("sideways"))
    }

    @Test fun doNotPrintServerMessagesOrTrustRedirects() {
        val failed = """{"scanId":"scan-a","type":"colmap-poses","status":"failed","error":"private details"}"""
        assertFalse(read("[$failed]").contains("private"))
        assertTrue(read("[$valid]", 403).contains("Sign in"))
        assertTrue(read("[$valid]", 307).contains("unavailable"))
        assertTrue(read("not json").contains("unavailable"))
        assertThrows(IllegalArgumentException::class.java) { AuraSolve("http://remote.invalid","fixture") }
    }

    @Test fun delayedRefreshKeepsTheUploadingServersCredential() {
        val requests = mutableListOf<Pair<String, String?>>()
        fun server(host: String, credential: String) = AuraServer(host, credential) { url ->
            object : HttpURLConnection(url) {
                override fun usingProxy() = false
                override fun connect() {}
                override fun disconnect() {}
                override fun getResponseCode(): Int {
                    requests.add(url.toString() to getRequestProperty("Authorization"))
                    return 200
                }
                override fun getInputStream() = "[]".byteInputStream()
            }
        }
        var active = server("https://first.test", "first")
        val delayed = active::reconstructionStatus
        active = server("https://second.test", "second")
        delayed("scan-a")
        active.reconstructionStatus("scan-b")
        assertEquals(listOf(
            "https://first.test/worlds/default/jobs" to "Bearer first",
            "https://second.test/worlds/default/jobs" to "Bearer second",
        ), requests)
    }

    @Test fun cancelledStatusCheckDoesNotOpenAConnection() {
        val client = AuraServer("https://scan.test", "fixture") { error("unexpected network") }
        Thread.currentThread().interrupt()
        try {
            assertThrows(InterruptedException::class.java) { client.reconstructionStatus("scan-a") }
        } finally {
            Thread.interrupted()
        }
    }
}
