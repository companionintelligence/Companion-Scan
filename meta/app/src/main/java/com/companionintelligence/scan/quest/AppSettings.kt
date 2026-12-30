package com.companionintelligence.scan.quest

import android.content.Context
import android.os.Looper
import android.util.Log
import com.companionintelligence.scan.quest.auth.AndroidKeystoreBox
import com.companionintelligence.scan.quest.auth.FoundApp
import com.companionintelligence.scan.quest.auth.FoundServers
import com.companionintelligence.scan.quest.auth.PendingSignIn
import com.companionintelligence.scan.quest.auth.PortalAccount
import com.companionintelligence.scan.quest.auth.PortalStore
import com.companionintelligence.scan.quest.auth.SecretBox
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.auth.SignInStore
import com.companionintelligence.scan.quest.upload.PendingDelete
import com.companionintelligence.scan.quest.upload.WithdrawalStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.GeneralSecurityException
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.math.min

/**
 * What the person sets on the panel, kept in the app's private preferences on the headset. The server address
 * is whatever they typed and saved; nothing is preset. The manifest sets allowBackup="false", so these are not
 * copied off the device by Android backup.
 *
 * It is also where the sign-ins are kept: the browser sign-in waiting for the browser and its session token (SignInStore),
 * and the CI Portal's tokens and the servers found with them (PortalStore). Every secret among them (the verifier, the
 * session token, the access and refresh tokens) is sealed by [box], AES-GCM with a key in the Android Keystore, and only
 * the sealed text is in the preferences. Until 2026-12-05 the session token and the verifier were plain text; a launch
 * seals what an earlier build left and removes the plain text once the sealed copy is stored. The sign-ins are written
 * with commit(), not apply(): the verifier must be on disk before the browser opens, since the system may stop the app
 * while the person signs in.
 *
 * A kept sign-in whose token no header can carry (SessionBearer.sendable) is dropped when it is read, and reads as signed
 * out: the sign-ins refuse such a token where it arrives, so only an earlier build could have kept one, and OkHttp's
 * refusal of it would quote it.
 *
 * A sealed text is otherwise dropped only when it will never open (SecretBox.Opened.NotThisBox). When the Keystore fails
 * this time (Unavailable), it is kept and reads as nothing for [RETRY_OPEN_MS], then for twice as long after each failure
 * in a row, up to [MAX_RETRY_OPEN_MS]; once the wait is over the next read opens it again: one bad moment of the Keystore
 * must not sign anyone out for good, since the Portal's refresh token cannot be had back. A read on the main thread (the
 * panel's, four times a second) never waits on the Keystore for that: it hands the open to [reopen] and reads as nothing
 * until the open lands in the cache. The first open of a key at launch is the reader's own, as before.
 *
 * Consent to send frames (ScanConsent) and the deletes a withdrawal waits on (Withdrawals) are kept here too, in plain
 * JSON: server addresses, session ids, account emails and times, nothing that signs anyone in.
 */
class AppSettings(
    context: Context,
    private val box: SecretBox = AndroidKeystoreBox(),
    /** Where a key the Keystore failed to open is opened again for a reader on the main thread: a background thread. */
    private val reopen: Executor = REOPEN,
    /** A monotonic clock, for waiting out a Keystore failure. */
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000L },
) : SignInStore, PortalStore, WithdrawalStore, ScanConsent.Store {
    private val prefs = context.getSharedPreferences("companion-scan-quest", Context.MODE_PRIVATE)
    // A temporarily unavailable sign-in is still an account boundary.
    internal fun hasAccount() = prefs.contains(KEY_SEALED_SESSION) ||
        prefs.contains(KEY_SEALED_PORTAL) || prefs.contains(OLD_TOKEN)

    /** On the IO executor. Persist only the time, never guesses or a record of success. */
    internal fun reserveRecoveryAttempt(now: Long = System.currentTimeMillis()): Boolean {
        val key = "guest.retryAt"
        val next = prefs.getLong(key, 0L)
        if (next > now && next - now <= 3_000L) return false
        return prefs.edit().putLong(key, now + 3_000L).commit()
    }

    internal val diagnostics = QuestDiagnostics.create(prefs, BuildConfig.SENTRY_DSN)

    // The sealed values opened once and kept here, so the panel's four reads a second do not each go to the Keystore. Only
    // held for a moment (a map read or a swap): the panel reads them on the main thread while another thread seals.
    private val cacheLock = Any()
    private val opened = HashMap<String, Any?>()
    /** Bumped at each write of a key, so a read that opened the text from before it does not keep that value. */
    private val versions = HashMap<String, Int>()
    /** When a key whose Keystore failed is tried again. */
    private val retryOpenAtMs = HashMap<String, Long>()
    /** How many times in a row the Keystore failed to open a key: each makes the next wait longer. */
    private val failures = HashMap<String, Int>()
    /** The keys being opened again now: one open again at a time per key. */
    private val reopening = HashSet<String>()
    // One write at a time, sealing and committing outside cacheLock.
    private val writeLock = Any()

    init {
        migratePlainText()
    }

    // Existing installations have already chosen a destination. A temporarily locked Keystore
    // must not turn an upgrade into a second onboarding flow or prompt for an account switch.
    internal fun offerPairingAtLaunch(): Boolean {
        if (prefs.getBoolean(KEY_WELCOME_DONE, false)) return false
        val configured = walkMode == WalkMode.LOCAL || serverAddress.isNotBlank() || recordLocalDataset ||
            listOf(KEY_SEALED_SESSION, KEY_SEALED_PORTAL, KEY_SEALED_PENDING, KEY_CONSENT,
                OLD_TOKEN, OLD_PENDING_VERIFIER).any(prefs::contains)
        if (configured) finishWelcome()
        return !configured
    }

    internal fun finishWelcome() {
        if (!prefs.getBoolean(KEY_WELCOME_DONE, false)) prefs.edit().putBoolean(KEY_WELCOME_DONE, true).apply()
    }

    /** Honor an explicit Hide room even when Quest has already granted spatial access. */
    var roomHidden: Boolean
        get() = prefs.getBoolean(KEY_ROOM_HIDDEN, false)
        set(value) = prefs.edit().putBoolean(KEY_ROOM_HIDDEN, value).apply()

    var serverAddress: String
        get() = prefs.getString(KEY_SERVER, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SERVER, value).apply()

    var walkMode: WalkMode
        get() = WalkMode.read(prefs.getString("walkMode", null))
        set(value) = prefs.edit().putString("walkMode", value.name).apply()

    var recordLocalDataset: Boolean
        get() = prefs.getBoolean(KEY_DATASET, false)
        set(value) = prefs.edit().putBoolean(KEY_DATASET, value).apply()

    /** Settings' "Identify pinched objects". On, the first pinch of a walk still asks ([identifyConsent]). */
    var identifyOnPinch: Boolean
        get() = prefs.getBoolean(KEY_IDENTIFY, true)
        set(value) = prefs.edit().putBoolean(KEY_IDENTIFY, value).apply()

    var mirrorSplat: Boolean
        get() = prefs.getBoolean(KEY_MIRROR, true)
        set(value) = prefs.edit().putBoolean(KEY_MIRROR, value).apply()

    var splatInput: String
        get() = prefs.getString(KEY_SPLAT, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SPLAT, value).apply()

    /** The wrist the wearer picked. Using a stylus temporarily overrides it without changing the preference. */
    var panelWrist: Hand
        get() = try {
            if (prefs.getString(KEY_PANEL_WRIST, null) == Hand.RIGHT.word) Hand.RIGHT else Hand.LEFT
        } catch (_: ClassCastException) {
            Hand.LEFT
        }
        set(value) = prefs.edit().putString(KEY_PANEL_WRIST, value.word).apply()

    /**
     * Settings' Stylus row: off, or the hand a Logitech MX Ink is held in. Off until it is set; a kept value this build
     * does not know, or one that is not text, reads as off.
     */
    var stylus: Stylus
        get() = Stylus.stored(
            try {
                prefs.getString(KEY_STYLUS, null)
            } catch (e: ClassCastException) {
                null
            },
        )
        set(value) = prefs.edit().putString(KEY_STYLUS, value.stored).apply()

    override var pending: PendingSignIn?
        get() = sealed(KEY_SEALED_PENDING) { json ->
            val verifier = text(json, "verifier") ?: return@sealed null
            val server = text(json, "server") ?: return@sealed null
            PendingSignIn(verifier, server, long(json, "startedAt") ?: 0L, text(json, "state"))
        }
        set(value) {
            storeSealed(KEY_SEALED_PENDING, value, ::pendingJson)
            removePlain(OLD_PENDING_KEYS)
        }

    override var session: ShellSession?
        get() = sealed(KEY_SEALED_SESSION, usable = { SessionBearer.sendable(it.token) }) { json ->
            val token = text(json, "token") ?: return@sealed null
            val server = text(json, "server") ?: return@sealed null
            ShellSession(token, server, text(json, "email"))
        }
        set(value) {
            storeSealed(KEY_SEALED_SESSION, value, ::sessionJson)
            removePlain(OLD_SESSION_KEYS)
        }

    override var portalAccount: PortalAccount?
        get() = sealed(
            KEY_SEALED_PORTAL,
            usable = { SessionBearer.sendable(it.accessToken) && (it.refreshToken == null || SessionBearer.sendable(it.refreshToken)) },
        ) { json ->
            val portal = text(json, "portal") ?: return@sealed null
            val access = text(json, "accessToken") ?: return@sealed null
            PortalAccount(
                portal = portal,
                accessToken = access,
                refreshToken = text(json, "refreshToken"),
                expiresAtMs = long(json, "expiresAt") ?: 0L,
                email = text(json, "email"),
                name = text(json, "name"),
                scope = text(json, "scope"),
                // Older sealed sessions have no local identifier. Reuse the existing opaque session
                // fingerprint until the next renewal stores it, without retaining any additional token.
                loginId = text(json, "loginId") ?: requireNotNull(SessionBearer.unnamed(ShellSession(access, portal, null))),
            )
        }
        set(value) {
            storeSealed(KEY_SEALED_PORTAL, value) {
                buildJsonObject {
                    put("portal", it.portal)
                    put("accessToken", it.accessToken)
                    put("refreshToken", it.refreshToken)
                    put("expiresAt", it.expiresAtMs)
                    put("email", it.email)
                    put("name", it.name)
                    put("scope", it.scope)
                    put("loginId", it.loginId)
                }
            }
        }

    /** Addresses, not secrets: kept in plain JSON. */
    override var foundServers: FoundServers?
        get() {
            val json = parse(prefs.getString(KEY_FOUND, null)) ?: return null
            return FoundServers(app(json["scan"]), app(json["memory"]), long(json, "at") ?: 0L)
        }
        set(value) {
            val edit = prefs.edit()
            if (value == null) {
                edit.remove(KEY_FOUND)
            } else {
                edit.putString(
                    KEY_FOUND,
                    buildJsonObject {
                        put("scan", appJson(value.scan))
                        put("memory", appJson(value.memory))
                        put("at", value.atMs)
                    }.toString(),
                )
            }
            edit.commit()
        }

    /** Base64url codes hold no comma, so the list is kept as one comma-separated string. */
    override var seenCodes: List<String>
        get() = (prefs.getString(KEY_CODES, "") ?: "").split(',').filter { it.isNotEmpty() }
        set(value) {
            prefs.edit().putString(KEY_CODES, value.joinToString(",")).commit()
        }

    override var pendingDeletes: List<PendingDelete>
        get() {
            val text = prefs.getString(KEY_DELETES, null) ?: return emptyList()
            val list = runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonArray ?: return emptyList()
            return list.mapNotNull { element ->
                val json = element as? JsonObject ?: return@mapNotNull null
                PendingDelete(
                    server = text(json, "server") ?: return@mapNotNull null,
                    sessionId = text(json, "sessionId") ?: return@mapNotNull null,
                    savedAtMs = long(json, "savedAt") ?: 0L,
                    lastStatus = long(json, "lastStatus")?.toInt(),
                    ownerKey = text(json, "ownerKey"),
                    offRoute = (json["offRoute"] as? JsonPrimitive)?.takeIf { !it.isString }?.content == "true",
                )
            }
        }
        set(value) {
            val edit = prefs.edit()
            if (value.isEmpty()) {
                edit.remove(KEY_DELETES)
            } else {
                edit.putString(
                    KEY_DELETES,
                    buildJsonArray {
                        for (d in value) {
                            add(
                                buildJsonObject {
                                    put("server", d.server)
                                    put("sessionId", d.sessionId)
                                    put("savedAt", d.savedAtMs)
                                    put("lastStatus", d.lastStatus)
                                    if (d.offRoute) put("offRoute", true)
                                    d.ownerKey?.let { put("ownerKey", it) }
                                },
                            )
                        }
                    }.toString(),
                )
            }
            edit.commit()
        }

    override var consentRecords: String?
        get() = prefs.getString(KEY_CONSENT, null)
        set(value) {
            prefs.edit().apply { if (value == null) remove(KEY_CONSENT) else putString(KEY_CONSENT, value) }.commit()
        }

    /** The answers to [ScanConsent.IDENTIFY_WORDS], kept apart from the walk's. */
    val identifyConsent: ScanConsent.Store = object : ScanConsent.Store {
        override var consentRecords: String?
            get() = prefs.getString(KEY_IDENTIFY_CONSENT, null)
            set(value) {
                prefs.edit().apply {
                    if (value == null) remove(KEY_IDENTIFY_CONSENT) else putString(KEY_IDENTIFY_CONSENT, value)
                }.commit()
            }
    }

    // ── Sealing ───────────────────────────────────────────────────────────────────────────────────────────

    /**
     * The sealed preference [key], opened and read by [read]; null when there is none, when it does not open, while the
     * Keystore fails, or when what it holds is not [usable]. Only a text that will never open, or holds what is not usable,
     * is dropped. After a failure, the open once the wait is over is the reader's own unless the reader is the main thread:
     * that one gets nothing, and [reopen] opens it into the cache.
     */
    private fun <T> sealed(key: String, usable: (T) -> Boolean = { true }, read: (JsonObject) -> T?): T? {
        val version: Int
        val again: Boolean
        synchronized(cacheLock) {
            if (opened.containsKey(key)) {
                @Suppress("UNCHECKED_CAST")
                return opened[key] as T?
            }
            val retryAt = retryOpenAtMs[key]
            again = retryAt != null
            if (retryAt != null && (clockMs() < retryAt || !reopening.add(key))) return null
            version = versions[key] ?: 0
        }
        if (!again) return open(key, version, usable, read)
        if (Looper.getMainLooper().isCurrentThread) {
            try {
                reopen.execute { openAgain(key, version, usable, read) }
            } catch (e: RejectedExecutionException) {
                synchronized(cacheLock) { reopening.remove(key) }
            }
            return null
        }
        return openAgain(key, version, usable, read)
    }

    private fun <T> openAgain(key: String, version: Int, usable: (T) -> Boolean, read: (JsonObject) -> T?): T? = try {
        open(key, version, usable, read)
    } finally {
        synchronized(cacheLock) { reopening.remove(key) }
    }

    /** Opens [key]'s text and keeps what it holds, unless it was written since [version]. */
    private fun <T> open(key: String, version: Int, usable: (T) -> Boolean, read: (JsonObject) -> T?): T? {
        val text = prefs.getString(key, null)
        val value: T? = when (val result = text?.let { box.open(key, it) }) {
            null -> null
            is SecretBox.Opened.Text -> parse(result.plain)?.let(read)?.let { opened ->
                if (usable(opened)) {
                    opened
                } else {
                    // A token no header can carry, kept by an earlier build: signed out, and gone unless a write replaced it.
                    Log.w(TAG, "a kept sign-in ($key) has a token no request can carry, so it is dropped")
                    synchronized(writeLock) {
                        if (prefs.getString(key, null) == text) prefs.edit().remove(key).commit()
                    }
                    null
                }
            }
            SecretBox.Opened.NotThisBox -> {
                // Another key sealed it (the app was reinstalled, the key is gone for good), or it was changed: it can never
                // be read, so it goes, unless a write replaced it meanwhile.
                Log.w(TAG, "a kept sign-in ($key) can never be opened, so it is dropped")
                synchronized(writeLock) {
                    if (prefs.getString(key, null) == text) prefs.edit().remove(key).commit()
                }
                null
            }
            is SecretBox.Opened.Unavailable -> {
                val wait = synchronized(cacheLock) {
                    // A write meanwhile replaced the text that failed: the write's value is the one read now.
                    if ((versions[key] ?: 0) != version) return null
                    val inARow = (failures[key] ?: 0) + 1
                    failures[key] = inARow
                    retryWaitMs(inARow).also { retryOpenAtMs[key] = clockMs() + it }
                }
                Log.w(TAG, "the Android Keystore could not open $key now (${result.why}); it is kept and tried again in ${wait / 1000} s")
                return null
            }
        }
        synchronized(cacheLock) {
            // A write meanwhile: its value is the one kept, not this read's.
            if ((versions[key] ?: 0) == version) {
                opened[key] = value
                retryOpenAtMs.remove(key)
                failures.remove(key)
            }
        }
        return value
    }

    /**
     * Seals [value] as JSON into the preference [key], or removes it for null; true when it is kept as asked. The Keystore
     * is asked twice; when it cannot seal it, nothing is kept (the sign-in then reads as signed out, and says so) rather
     * than writing it in plain text, or keeping the value it replaces. Sealing and the write happen outside the lock the
     * readers take.
     */
    private fun <T : Any> storeSealed(key: String, value: T?, write: (T) -> JsonObject): Boolean = synchronized(writeLock) {
        val sealedText = value?.let { v ->
            val plain = write(v).toString()
            sealOrNull(key, plain) ?: sealOrNull(key, plain)
        }
        val kept = value == null || sealedText != null
        prefs.edit().apply { if (sealedText == null) remove(key) else putString(key, sealedText) }.commit()
        synchronized(cacheLock) {
            opened[key] = if (kept) value else null
            versions[key] = (versions[key] ?: 0) + 1
            retryOpenAtMs.remove(key)
            failures.remove(key)
        }
        kept
    }

    private fun sealOrNull(key: String, plain: String): String? = try {
        box.seal(key, plain)
    } catch (e: GeneralSecurityException) {
        Log.e(TAG, "could not seal $key with the Android Keystore (${e.javaClass.simpleName})")
        null
    }

    /** Removes the plain-text keys an earlier build kept, once what they held is sealed, replaced or signed out of. */
    private fun removePlain(keys: List<String>) {
        if (keys.any(prefs::contains)) prefs.edit().apply { keys.forEach { remove(it) } }.commit()
    }

    /**
     * Seals a sign-in an earlier build kept in plain text, then removes the plain text: only once the sealed copy is
     * stored. When the Keystore cannot seal it now, the plain text stays for the next launch to try again, and this run
     * uses the value from it, kept in memory only.
     */
    private fun migratePlainText() {
        val token = prefs.getString(OLD_TOKEN, null)
        val tokenServer = prefs.getString(OLD_TOKEN_SERVER, null)
        // A token no header can carry is not sealed: its plain text goes, and the app is signed out.
        if (token != null && SessionBearer.sendable(token) && tokenServer != null && prefs.getString(KEY_SEALED_SESSION, null) == null) {
            migrate(KEY_SEALED_SESSION, ShellSession(token, tokenServer, prefs.getString(OLD_TOKEN_EMAIL, null)), ::sessionJson, OLD_SESSION_KEYS)
        } else {
            removePlain(OLD_SESSION_KEYS)
        }
        val verifier = prefs.getString(OLD_PENDING_VERIFIER, null)
        val pendingServer = prefs.getString(OLD_PENDING_SERVER, null)
        if (verifier != null && pendingServer != null && prefs.getString(KEY_SEALED_PENDING, null) == null) {
            migrate(KEY_SEALED_PENDING, PendingSignIn(verifier, pendingServer, prefs.getLong(OLD_PENDING_AT, 0L)), ::pendingJson, OLD_PENDING_KEYS)
        } else {
            removePlain(OLD_PENDING_KEYS)
        }
    }

    private fun <T : Any> migrate(key: String, value: T, write: (T) -> JsonObject, plainKeys: List<String>) {
        if (storeSealed(key, value, write)) {
            removePlain(plainKeys)
            Log.i(TAG, "a sign-in an earlier build kept in plain text ($key) is sealed now")
        } else {
            synchronized(cacheLock) { opened[key] = value }
            Log.w(TAG, "the Android Keystore could not seal $key: its plain text stays until the next launch tries again")
        }
    }

    private fun pendingJson(it: PendingSignIn) = buildJsonObject {
        put("verifier", it.verifier)
        put("server", it.server)
        put("startedAt", it.startedAtMs)
        put("state", it.state)
    }

    private fun sessionJson(it: ShellSession) = buildJsonObject {
        put("token", it.token)
        put("server", it.server)
        put("email", it.email)
    }

    private companion object {
        const val TAG = "AppSettings"
        const val KEY_ROOM_HIDDEN = "roomHidden"
        const val KEY_WELCOME_DONE = "welcomeCompleted"
        const val KEY_SERVER = "serverAddress"
        const val KEY_DATASET = "recordLocalDataset"
        const val KEY_MIRROR = "mirrorSplat"
        const val KEY_SPLAT = "splatInput"
        const val KEY_STYLUS = "stylus"
        const val KEY_PANEL_WRIST = "panelWrist"
        const val KEY_SEALED_PENDING = "sealed.signInPending"
        const val KEY_SEALED_SESSION = "sealed.session"
        const val KEY_SEALED_PORTAL = "sealed.portalAccount"
        const val KEY_FOUND = "portalFoundServers"
        const val KEY_CODES = "signInCodesSeen"
        const val KEY_DELETES = "withdrawalDeletes"
        const val KEY_CONSENT = "scanConsent"
        const val KEY_IDENTIFY = "identifyOnPinch"
        const val KEY_IDENTIFY_CONSENT = "identifyConsent"

        /** How long a key whose Keystore failed reads as nothing before it is tried again: the first wait. */
        const val RETRY_OPEN_MS = 5_000L

        /** The longest wait, however often in a row the Keystore failed. */
        const val MAX_RETRY_OPEN_MS = 60_000L

        /** The wait after the [inARow]th failure in a row: 5 s, 10 s, 20 s, 40 s, then a minute. */
        fun retryWaitMs(inARow: Int): Long = min(MAX_RETRY_OPEN_MS, RETRY_OPEN_MS shl (inARow - 1).coerceIn(0, 16))

        /** One background thread for every settings' re-opens, made on first use; a daemon, so it keeps no process alive. */
        val REOPEN: Executor by lazy { Executors.newSingleThreadExecutor { r -> Thread(r, "keystore-reopen").apply { isDaemon = true } } }

        // Plain text, as builds before 2026-12-05 kept them: only read to seal them, then removed.
        const val OLD_PENDING_VERIFIER = "signInVerifier"
        const val OLD_PENDING_SERVER = "signInServer"
        const val OLD_PENDING_AT = "signInStartedAt"
        const val OLD_TOKEN = "sessionToken"
        const val OLD_TOKEN_SERVER = "sessionServer"
        const val OLD_TOKEN_EMAIL = "sessionEmail"
        val OLD_SESSION_KEYS = listOf(OLD_TOKEN, OLD_TOKEN_SERVER, OLD_TOKEN_EMAIL)
        val OLD_PENDING_KEYS = listOf(OLD_PENDING_VERIFIER, OLD_PENDING_SERVER, OLD_PENDING_AT)

        fun parse(text: String?): JsonObject? =
            text?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() as? JsonObject }

        fun text(json: JsonObject, key: String): String? =
            (json[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

        fun long(json: JsonObject, key: String): Long? =
            (json[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toLongOrNull()

        fun app(element: JsonElement?): FoundApp? {
            val json = element as? JsonObject ?: return null
            val url = text(json, "url") ?: return null
            return FoundApp(url, text(json, "deviceName") ?: "", text(json, "resource"), text(json, "reach"))
        }

        fun appJson(app: FoundApp?): JsonElement = if (app == null) {
            JsonNull
        } else {
            buildJsonObject {
                put("url", app.url)
                put("deviceName", app.deviceName)
                put("resource", app.resource)
                put("reach", app.reach)
            }
        }
    }
}
