package com.companionintelligence.scan.quest

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The person's yes to sending camera frames, asked on the panel's consent page before the first keyframe leaves the
 * headset, and kept per Scan server and account: the answer, when, and the version of the words. A yes for one server or
 * account is not a yes for another, and a yes to older words is not a yes to these. Modelled on companion-unity's
 * ScanConsent (Assets/Apps/Scan/Scripts/ScanConsent.cs at 2b99aa8), which keeps it per server as the web client does
 * (src/capture/keyframe-consent.ts); this app adds the account, so a second person signed in on the headset is asked too.
 *
 * Withdrawing (the main page's Withdraw) records "withdrawn", so the next scan asks again. Recording only a local dataset
 * sends nothing and asks nothing.
 */
class ScanConsent(
    private val store: Store,
    /** The version of the words this yes is to: [VERSION] for the walk's, [IDENTIFY_VERSION] for pinched objects. */
    private val version: Int = VERSION,
    private val pendingGrants: () -> Set<String>? = { emptySet() },
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    /** Where the answers are kept: AppSettings, as one JSON text; the tests keep it in memory. */
    interface Store {
        var consentRecords: String?
    }

    /** What the consent page says: the question, the line under it, and the details. */
    data class Words(val title: String, val line: String, val details: List<String>)

    /** True when the person said yes to these words for [server] (its base address) and [account] (an email, or null). */
    fun isGranted(server: String, account: String?): Boolean {
        val record = records()[key(server, account)] as? JsonObject ?: return false
        return text(record, "state") == GRANTED && (record["version"] as? JsonPrimitive)?.content == version.toString()
    }

    internal fun grantId(server: String, account: String?): String? {
        val record = records()[key(server, account)] as? JsonObject ?: return null
        if (text(record, "state") != GRANTED || (record["version"] as? JsonPrimitive)?.content != version.toString()) return null
        return text(record, "grantId")
    }

    fun grant(server: String, account: String?) = keep(server, account, GRANTED)

    fun withdraw(server: String, account: String?) = keep(server, account, WITHDRAWN)

    /** Every server's and account's answer is forgotten, so each is asked again. */
    fun forgetAll() {
        store.consentRecords = null
    }

    private fun keep(server: String, account: String?, state: String) {
        val now = clockMs()
        val all = records().toMutableMap()
        all.remove(key(server, account))
        all[key(server, account)] = buildJsonObject {
            put("state", state)
            put("at", now)
            if (state == GRANTED) put("grantId", java.util.UUID.randomUUID().toString())
            put("version", version)
        }
        // Keep the most recent answers plus the at most 16 queued walks. A later approval
        // cannot strand another account's walk, even if every queue slot has been used.
        if (all.size > MAX_RECORDS) {
            val pending = pendingGrants()
            if (pending == null && state == GRANTED) return
            if (pending != null) {
                val old = all.keys.toList().dropLast(MAX_RECORDS)
                for (k in old) {
                    val id = (all[k] as? JsonObject)?.let { text(it, "grantId") }
                    if (id == null || id !in pending) all.remove(k)
                }
            }
        }
        store.consentRecords = JsonObject(all).toString()
    }

    private fun records(): Map<String, JsonElement> =
        (store.consentRecords?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() } as? JsonObject).orEmpty()

    companion object {
        /**
         * The version of [WORDS]. Bump it when they change, so everyone is asked again. Version 1, 2026-12-05: what this
         * app sends (the left passthrough camera's photos, each with its time, head pose and the camera's calibration, as
         * KeyframeMeta builds it), and no room layout, depth or device details, which Unity's Quest words name because
         * Unity's capture sends them.
         */
        // Version 2 adds on-device object labels and frame-relative boxes to shared keyframes.
        // Version 3 clarifies which room data stays on the headset.
        // Version 4 offers separate per-scan permission to include structural room boundaries.
        // Version 5 adds a separate opt-in for the detailed mesh, which can reveal belongings.
        // Version 6 moves the room and optional mesh choices before capture and explains automatic save.
        // Version 7 explains local recovery and binds the queue to this individual grant.
        const val VERSION = 7

        /** Unity's ScanConsent.Allow and Decline: the two apps' buttons read alike. */
        const val ALLOW = "Allow"
        const val DECLINE = "Not now"

        val WORDS = Words(
            title = "Send camera frames?",
            line = "While you scan, sends photos from the headset's left passthrough camera, and where the headset was for " +
                "each, to your Scan server, to build a 3D model of the room. Stop any time.",
            details = listOf(
                "Photos can show people, screens and papers in the room.",
                "Depth images and device details stay on the headset. Choose room outlines before scanning. Stop or pause sends them with any sync point. An optional 3D mesh can reveal belongings.",
                "The headset suggests object labels. Saved photos include these labels, image boxes, capture time and camera calibration.",
                "It all goes only to your Scan server. Withdrawing stops sending at once and deletes this scan's frames and model there.",
                "Signed in? Unsent photos stay on this headset for Retry save. Withdraw clears them. Earlier scans stay on your server until deleted.",
            ),
        )

        internal val GUEST_WORDS = WORDS.copy(details = WORDS.details.dropLast(1) +
            "Unsent photos stay encrypted here. Use your private code to retry or withdraw. Earlier scans stay on your server until deleted.")

        /**
         * Asked the first time an object is pinched during a walk, apart from [WORDS]: the walk's yes covers its photos,
         * not a second use of them by a vision model. Bump [IDENTIFY_VERSION] when the words change.
         */
        // Version 2 says the server passes the picture to its vision model, which may be on another computer.
        const val IDENTIFY_VERSION = 2

        val IDENTIFY_WORDS = Words(
            title = "Identify objects?",
            line = "When you pinch or click an object during a scan, sends a picture of it and what is around it to " +
                "your Scan server. The server gives the picture to the vision model it is set up to use, which may be " +
                "on another computer, to name the object and say one thing about it.",
            details = listOf(
                "Nothing is sent when a person or your hand is detected in the picture, but the check can miss one.",
                "The object keeps its box label if your server cannot be reached.",
                "Turn this off in Settings between scans.",
            ),
        )

        private const val GRANTED = "granted"
        private const val WITHDRAWN = "withdrawn"
        private const val MAX_RECORDS = 16

        private fun key(server: String, account: String?) = "$server ${account.orEmpty()}"

        private fun text(json: JsonObject, key: String): String? =
            (json[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
}
