package com.companionintelligence.scan.quest

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The yes to sending frames: per Scan server and account, for these words, and withdrawn by Withdraw. */
class ScanConsentTest {
    private class MemoryStore : ScanConsent.Store {
        override var consentRecords: String? = null
    }

    private val store = MemoryStore()
    private var now = 1_700_000_000_000L
    private val consent = ScanConsent(store) { now }

    private val server = "https://scan.example.org:5173/"
    private val other = "https://lab.example.org:5173/"

    @Test
    fun nothingIsGrantedUntilThePersonSaysYes() {
        assertFalse(consent.isGranted(server, "ada@example.org"))
        assertFalse(consent.isGranted(server, null))
    }

    @Test
    fun aYesIsForThatServerAndThatAccountOnly() {
        consent.grant(server, "ada@example.org")
        assertTrue(consent.isGranted(server, "ada@example.org"))
        assertFalse("another account on the headset is asked", consent.isGranted(server, "grace@example.org"))
        assertFalse("no account is another account", consent.isGranted(server, null))
        assertFalse("another server is asked", consent.isGranted(other, "ada@example.org"))

        consent.grant(other, null)
        assertTrue(consent.isGranted(other, null))
        assertTrue("an earlier yes stays", consent.isGranted(server, "ada@example.org"))
    }

    @Test
    fun withdrawingAsksAgainNextTime() {
        consent.grant(server, "ada@example.org")
        now += 60_000
        consent.withdraw(server, "ada@example.org")
        assertFalse(consent.isGranted(server, "ada@example.org"))
        val record = Json.parseToJsonElement(store.consentRecords!!) as JsonObject
        val kept = record.values.single() as JsonObject
        assertEquals("withdrawn", (kept["state"] as JsonPrimitive).content)
        assertEquals(now.toString(), (kept["at"] as JsonPrimitive).content)

        consent.grant(server, "ada@example.org")
        assertTrue(consent.isGranted(server, "ada@example.org"))
    }

    @Test
    fun aYesToOtherWordsIsNotAYesToThese() {
        store.consentRecords = buildJsonObject {
            put(
                "$server ada@example.org",
                buildJsonObject {
                    put("state", "granted")
                    put("at", now)
                    put("version", ScanConsent.VERSION - 1)
                },
            )
        }.toString()
        assertFalse(consent.isGranted(server, "ada@example.org"))
    }

    @Test
    fun aDamagedRecordIsNoYesAndIsReplaced() {
        store.consentRecords = "{not json"
        assertFalse(consent.isGranted(server, null))
        consent.grant(server, null)
        assertTrue(consent.isGranted(server, null))
    }

    @Test
    fun onlyTheLatestAnswersAreKept() {
        for (i in 0 until 20) {
            now += 1_000
            consent.grant("https://scan-$i.example.org:5173/", null)
        }
        assertEquals(16, (Json.parseToJsonElement(store.consentRecords!!) as JsonObject).size)
        assertFalse("the oldest went first", consent.isGranted("https://scan-0.example.org:5173/", null))
        assertTrue(consent.isGranted("https://scan-19.example.org:5173/", null))

        // Answering again for a kept server makes it the latest, so it outlasts the others.
        consent.grant("https://scan-4.example.org:5173/", null)
        for (i in 20 until 35) consent.grant("https://scan-$i.example.org:5173/", null)
        assertTrue(consent.isGranted("https://scan-4.example.org:5173/", null))
        assertFalse(consent.isGranted("https://scan-5.example.org:5173/", null))
    }

    @Test
    fun theButtonsReadAsUnitysDo() {
        assertEquals("Allow", ScanConsent.ALLOW)
        assertEquals("Not now", ScanConsent.DECLINE)
        assertTrue(ScanConsent.WORDS.details.any { it.contains("only to your Scan server") })
    }

    @Test
    fun aYesToPinchedObjectsIsItsOwnAndForgettingAllAsksAgain() {
        val pinched = MemoryStore()
        val identify = ScanConsent(pinched, ScanConsent.IDENTIFY_VERSION) { now }
        consent.grant(server, "ada@example.org")
        assertFalse("the walk's yes is not a yes to pinched objects", identify.isGranted(server, "ada@example.org"))
        identify.grant(server, "ada@example.org")
        assertTrue(identify.isGranted(server, "ada@example.org"))
        assertFalse("a yes to older words is not a yes to new ones",
            ScanConsent(pinched, ScanConsent.IDENTIFY_VERSION + 1) { now }.isGranted(server, "ada@example.org"))
        identify.forgetAll()
        assertFalse(identify.isGranted(server, "ada@example.org"))
        assertTrue("the walk's own record is apart", consent.isGranted(server, "ada@example.org"))
    }

    @Test
    fun thePinchedObjectWordsSayTheServersModelMayBeElsewhereAndOlderYesesAreAskedAgain() {
        assertTrue(ScanConsent.IDENTIFY_WORDS.line.contains("vision model it is set up to use, which may be on another computer"))
        assertTrue(ControlPanel.IDENTIFY_HINT.contains("may be on another computer"))
        val pinched = MemoryStore()
        ScanConsent(pinched, 1) { now }.grant(server, "ada@example.org")
        assertFalse("a yes to version 1's words",
            ScanConsent(pinched, ScanConsent.IDENTIFY_VERSION) { now }.isGranted(server, "ada@example.org"))
    }
}
