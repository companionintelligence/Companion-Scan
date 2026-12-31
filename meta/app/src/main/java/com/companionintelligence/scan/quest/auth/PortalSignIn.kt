package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.ServerAddress
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.Base64
import java.util.Locale
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * A CI Portal sign-in kept on the headset (AppSettings seals it with the Android Keystore): the client's own OAuth tokens
 * from the device grant, and who they are for, read from the access token's claims.
 */
data class PortalAccount(
    /** The Portal's origin (`https://host`, with the port when it is not 443) the tokens were issued by. */
    val portal: String,
    val accessToken: String,
    /** Each one works once (the Portal rotates it at every renewal); null when the Portal sent none. */
    val refreshToken: String?,
    /** When the access token runs out, on the headset's wall clock in Unix milliseconds; 0 when the Portal did not say. */
    val expiresAtMs: Long,
    val email: String?,
    val name: String?,
    val scope: String?,
    /** Opaque, local identifier for one approval. Kept sealed with the account across token renewals. */
    val loginId: String = java.util.UUID.randomUUID().toString(),
) {
    /** The Memory the person picked when approving: the access token's `urn:ci:device:<id>` audience, or null. */
    val audience: String? get() = JwtClaims.deviceAudience(accessToken)

    /** Never the tokens: this may end up in a log. */
    override fun toString() = "PortalAccount(portal=$portal, email=$email)"
}

/** One app GET /api/users/me/apps listed: its address, the appliance it runs on, and how far it can be reached. */
data class FoundApp(
    /** The base address, as ServerAddress gives it (https, ending in a slash). */
    val url: String,
    val deviceName: String,
    /** The appliance's audience, `urn:ci:device:<id>`. */
    val resource: String?,
    /**
     * How a headset reaches [url], as the portal package's /me/apps says it (AppReach in devices/utils/app-address.ts):
     * `public`, `tailnet` or `this-machine`. Null from a Portal that does not send it (cd18f6b2), which says nothing about
     * whether the address resolves at all: such an entry is tried last, and used only once it answers (PortalSignIn.discover).
     */
    val reach: String?,
)

/** What discovery found for the signed-in account: the Scan server and the Memory, either null when none was listed. */
data class FoundServers(val scan: FoundApp?, val memory: FoundApp?, val atMs: Long)

/** Where the Portal sign-in is kept between launches. AppSettings keeps it; the tests keep it in memory. */
interface PortalStore {
    var portalAccount: PortalAccount?
    var foundServers: FoundServers?
}

/**
 * Sign-in with a code (RFC 8628) to the person's Companion Account at CI Portal, as client `companion-unity-scan`, the one
 * client id of every non-browser Scan client; then the access token's renewal, discovery of the person's Scan server and
 * Memory, and sign-out. A port of companion-unity's DeviceSignIn and PortalSignIn (core Runtime/Shared/Auth at 2b99aa8),
 * their states, timings and words, against CI-Portal's routes (docs/DEVICE_AUTHORIZATION.md and the code at cd18f6b2):
 *
 *     POST /api/auth/device/code   {client_id, scope, device_name, device_platform}  JSON
 *          → {device_code, user_code, verification_uri, verification_uri_complete, expires_in: 300, interval: 5}
 *     POST /api/auth/device/token  {grant_type, device_code, client_id}  JSON, every `interval` seconds
 *          → 200 {access_token (an EdDSA JWT, one hour), refresh_token, expires_in, scope}, or 400 authorization_pending,
 *            slow_down (+5 s), access_denied, expired_token or invalid_grant
 *     POST /api/auth/oauth2/token  grant_type=refresh_token&refresh_token=…&client_id=…  form-encoded, no secret
 *          → a new access token and a new refresh token; the one sent is spent (a second use ends the sign-in)
 *     GET  /api/users/me/apps?slug=…&include=self-hosted  Bearer
 *          → {apps: [{slug, url, deviceName, deviceSlug, resource, reach, source?, scope?}]}  (reach is new in the portal
 *            package: public, tailnet or this-machine; cd18f6b2 sends none)
 *     POST /api/auth/oauth2/revoke token=…&token_type_hint=refresh_token&client_id=…  (RFC 7009; new in the portal
 *          package, absent at cd18f6b2, where it is a 404 that sign-out tolerates)
 *
 * The page drives [begin], [newCode], [cancel] and [signOut] from the main thread, and calls [tick] every frame or so: it
 * sends a poll when one is due, on [io], never on the caller's thread. [accessToken] and [renewAfterUnauthorized] block on
 * a renewal when one is due, so they run on OkHttp's threads (SessionBearer) or [io], never the main thread. Only one
 * renewal runs at a time and a caller who needs one meanwhile waits for it, because a refresh token sent twice ends the
 * sign-in. No token or device code is ever logged or put in a message.
 *
 * The Scan server discovery finds is used (scans go there, and the Portal's token with them) only once it answers GET
 * /health from this headset ([discover]); until then [tick] asks it again every [REPROBE_MS], on [probes], so a server
 * that does not answer never holds up a sign-in call on [io]. A listed address may name a Private VPN app or a public name
 * the Hub never published. The token goes with that request too ([firstAnswering]): Scan's own /health needs none, but on
 * Public web a Companion Hub puts its login in front of every path of an app, and sends a request without a token to its
 * sign-in page (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * Only a sign-in kept for this Portal ([origin]) is used: one kept for another (a build pointed at another Portal was
 * installed over this one) is dropped before any of its tokens is sent, whether it opens at launch or later, when the
 * Keystore failed at launch (AppSettings keeps it and opens it on a later read; [tick] then signs it in and finds its
 * servers). So is one with a token no header can carry (SessionBearer.sendable), which the token routes' answers are
 * refused for, so only an earlier build could have kept one: it reads as signed out.
 *
 * Start waits on two things here (ImmersiveActivity's StartWait): [finishing], while the tokens of an approved code wait
 * to be kept or are being kept, since the account is about to change; and [lookingUp], while the account's servers are
 * being looked for and no Scan server of it has answered yet, since a scan keeps its server to the end.
 */
class PortalSignIn(
    private val store: PortalStore,
    http: OkHttpClient,
    portal: HttpUrl,
    deviceName: String,
    devicePlatform: String,
    private val io: Executor,
    /** A monotonic clock for the code's polls and expiry. */
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000L },
    /** The wall clock in Unix milliseconds, for the access token's expiry. */
    private val wallMs: () -> Long = { System.currentTimeMillis() },
    private val log: (String) -> Unit = {},
    /** Where the Scan servers found are asked again every [REPROBE_MS]: not [io], which carries the sign-in's own calls. */
    private val probes: Executor = io,
    /**
     * True while a scan runs or is saved, read when a poll comes back: an approval that comes back then is held, as one
     * that comes back during a tick with hold is ([tick]), even when the scan began after the poll was sent.
     */
    private val scanBusy: () -> Boolean = { false },
) : SessionBearer.PortalBearer {
    // A redirect must never receive a device code, bearer or rotating refresh token.
    private val http = http.newBuilder().followRedirects(false).followSslRedirects(false).build()

    enum class State {
        /** Not signed in, and nothing under way. */
        IDLE,

        /** Asking for a code, or keeping the tokens of an approved one. */
        CHECKING,

        /** A code to approve on a phone: its address, its QR and the time left. */
        SHOWING_CODE,

        /**
         * The code was approved while a scan ran or was saved: the tokens are held in memory, not kept and not used, until
         * the scan is saved ([tick]), so the rest of the scan is not sent as an account it never ran under.
         */
        APPROVED,
        SIGNED_IN,

        /** The code ran out before it was approved. */
        EXPIRED,

        /** The person declined (or the Portal stopped the code after polls that ignored slow_down). */
        DENIED,
        FAILED,
    }

    /** What the account page shows. Never holds a token or the device code. */
    data class View(
        val state: State,
        /** What is happening or what went wrong, in the Portal's words as Unity says them. */
        val message: String,
        /** The code as the Portal gave it (WDJBMJHT), while one is shown. */
        val userCode: String?,
        val verificationUri: String?,
        /** The address with the code in it, for the QR. */
        val verificationUriComplete: String?,
        val secondsLeft: Int,
        val intervalSeconds: Int,
        /** Who is signed in, and when the access token runs out; null when signed out. */
        val account: PortalAccount?,
        /** New code would ask for one now: no 429 wait runs. */
        val canAskForCode: Boolean,
        /** The last renewal failed and the tokens are kept: why, for the page. */
        val renewalProblem: String?,
        /** Discovery's answer, or null before one; and why it failed, when it did. */
        val found: FoundServers?,
        val discoveryProblem: String?,
        /** The Scan server found for the account once it has answered from this headset: where scans go. Null before. */
        val scanServer: String? = null,
        /** Why the Scan server found is not used yet: it did not answer. Null while it is being asked, or once it has. */
        val scanServerProblem: String? = null,
        /** How many discoveries (and re-asks that found the server answering) have ended: the deletes waiting go again. */
        val discoveries: Int = 0,
        /** The tokens of an approved code wait to be kept, or are being kept ([finishing]): Start waits. */
        val finishing: Boolean = false,
        /** A look-up of the account's servers is queued or under way ([lookingUp]): a Start waits for it. */
        val lookingUp: Boolean = false,
    ) {
        companion object {
            /** Not signed in and nothing under way: what the panel shows before the sign-in exists (and in tests). */
            val NONE = View(State.IDLE, "", null, null, null, 0, DEFAULT_INTERVAL_SECONDS, null, true, null, null, null)
        }
    }

    /** The Portal's origin as the tokens are kept for it. */
    val origin: String = originOf(portal)
    private val base: HttpUrl = portal.newBuilder().encodedPath("/").query(null).fragment(null).build()
    private val deviceName = field(deviceName)
    private val devicePlatform = field(devicePlatform)

    private val lock = Any()
    // Guarded by lock.
    private var state = State.IDLE
    private var message = ""
    private var generation = 0
    private var deviceCode: String? = null
    private var userCode: String? = null
    private var verificationUri: String? = null
    private var verificationUriComplete: String? = null
    private var expiresAtMs = 0L
    private var intervalSeconds = DEFAULT_INTERVAL_SECONDS
    private var nextPollAtMs = 0L
    private var pollInFlight = false
    private var retryCodeAtMs = 0L
    private var discoveryProblem: String? = null
    /** Scan server origins that refused the Portal's token in this run (SessionBearer): they get the browser sign-in. */
    private val refusing = HashSet<String>()
    /** The Scan servers the account lists that a headset may reach, in the order they are asked ([candidates]). */
    private var candidates: List<FoundApp> = emptyList()
    /** The sign-in ([accountGeneration]) the Portal listed [candidates] for: no other one's token goes to them. */
    private var candidatesFor = 0
    /** When none of [candidates] answered: why, for the page, and when they are asked again. */
    private var unanswered: String? = null
    private var nextProbeAtMs = Long.MAX_VALUE
    private var probing = false
    private var discoveries = 0
    /** The tokens of a code approved while a scan ran or was saved ([State.APPROVED]): kept at the first tick without hold. */
    private var held: PortalAccount? = null
    /** CHECKING is keeping an approved code's tokens ([keep]), not asking for a code: [finishing]. */
    private var keeping = false

    /** Look-ups queued or under way ([lookUp], [keep]): [lookingUp]. */
    private val lookUps = AtomicInteger()

    /** The found Scan server that answered GET /health in this run: the only one [foundScanServer] gives. */
    @Volatile private var confirmed: String? = null

    /** Bumped whenever the kept sign-in changes (signed in, out, or ended), so a slow discovery cannot keep a stale answer. */
    @Volatile private var accountGeneration = 0

    /** The last [tick]'s hold: a scan runs or is saved. */
    @Volatile private var holding = false

    /**
     * True once the kept sign-in has had init's check and its discovery in this run: at launch, after a code sign-in, or
     * when the Keystore opened it late ([adoptLateSignIn]). Before init, which sets it.
     */
    @Volatile private var keptChecked = false

    // Guarded by renewLock: one renewal at a time.
    private val renewLock = Any()
    @Volatile private var lastRenewalFor: String? = null
    @Volatile private var retryRenewalAtMs = 0L
    @Volatile private var renewalProblem: String? = null

    init {
        // A sign-in kept for another Portal (the app's Portal address changed) is not this one's.
        val kept = store.portalAccount
        if (kept != null && kept.portal != origin) {
            dropOtherPortals(kept)
        } else if (kept != null && !kept.sendable()) {
            dropUnsendable()
        }
        if (store.portalAccount != null) {
            state = State.SIGNED_IN
            keptChecked = true
        }
    }

    /**
     * The sign-in kept for this Portal, or null: one kept for another, or with a token no header can carry, is never used,
     * and init or [tick] drops it.
     */
    private fun kept(): PortalAccount? = store.portalAccount?.takeIf { it.portal == origin && it.sendable() }

    /** Both tokens can go in a request as they are ([SessionBearer.sendable]). */
    private fun PortalAccount.sendable() =
        SessionBearer.sendable(accessToken) && (refreshToken == null || SessionBearer.sendable(refreshToken))

    /**
     * Forgets a kept sign-in with a token no header can carry (an earlier build kept whatever the Portal sent), and the
     * servers found with it, without sending any of its tokens: it reads as signed out, and the page says it has ended.
     */
    private fun dropUnsendable() {
        store.portalAccount = null
        store.foundServers = null
        synchronized(lock) { message = SESSION_ENDED }
        log("a kept sign-in has a token no request can carry, so it is dropped; none of its tokens was sent")
    }

    /** Forgets [other], a sign-in kept for another Portal, and the servers found with it, without sending any of its tokens. */
    private fun dropOtherPortals(other: PortalAccount) {
        store.portalAccount = null
        store.foundServers = null
        log("a sign-in kept for another Portal (${other.portal}) is dropped; none of its tokens was sent")
    }

    // ── What the page does ───────────────────────────────────────────────────────────────────────────────

    fun view(): View {
        val account = kept()
        synchronized(lock) {
            val left = if (state == State.SHOWING_CODE) max(0L, (expiresAtMs - clockMs() + 999) / 1000).toInt() else 0
            return View(
                // A sign-in the Keystore could not open at launch (AppSettings keeps it and tries again) that opens now.
                state = if (account != null && state == State.IDLE) State.SIGNED_IN else state,
                message = message,
                userCode = userCode.takeIf { state == State.SHOWING_CODE },
                verificationUri = verificationUri.takeIf { state == State.SHOWING_CODE },
                verificationUriComplete = verificationUriComplete.takeIf { state == State.SHOWING_CODE },
                secondsLeft = left,
                intervalSeconds = intervalSeconds,
                account = account,
                canAskForCode = state != State.CHECKING && clockMs() >= retryCodeAtMs,
                renewalProblem = renewalProblem.takeIf { account != null && account.refreshToken == lastRenewalFor },
                found = if (account != null) store.foundServers else null,
                discoveryProblem = discoveryProblem.takeIf { account != null },
                scanServer = confirmed.takeIf { account != null },
                scanServerProblem = unanswered.takeIf { account != null && confirmed == null },
                discoveries = discoveries,
                finishing = state == State.APPROVED || keeping,
                lookingUp = lookUps.get() > 0,
            )
        }
    }

    /**
     * The page opened: signed in, it stays so; a code shown stays shown; otherwise it asks for a code, as New code does
     * (so not while a 429's Retry-After runs).
     */
    fun begin() {
        synchronized(lock) {
            if (state == State.CHECKING || state == State.SHOWING_CODE || state == State.APPROVED) return
            if (kept() != null) {
                state = State.SIGNED_IN
                return
            }
        }
        newCode()
    }

    /** Drops the code shown, if any, and asks for a new one (not while a 429's Retry-After runs). */
    fun newCode() {
        synchronized(lock) {
            val now = clockMs()
            if (now < retryCodeAtMs) {
                fail(State.FAILED, tooMany(retryCodeAtMs - now))
                return
            }
        }
        requestCode()
    }

    /** Stops whatever is under way: no more polls. Signed in, it stays signed in; otherwise Idle. */
    fun cancel() {
        val signedIn = kept() != null
        synchronized(lock) {
            abandon()
            state = if (signedIn) State.SIGNED_IN else State.IDLE
            message = ""
        }
    }

    /**
     * Call often: sends the next poll when one is due, on [io], and ends the code at its expiry; while the Scan server found
     * has not answered, asks it again every [REPROBE_MS], on [probes]; and checks a sign-in the Keystore opened late
     * ([adoptLateSignIn]).
     *
     * With [hold] (a scan runs or is saved) a code is still polled, so an approval is not lost to the code's expiry, but the
     * tokens of one approved meanwhile are held ([State.APPROVED]) and kept only at the first tick without hold; nor is a
     * found server asked again, or a late sign-in's servers looked for, until then. The rest of the scan is not sent as an
     * account it never ran under.
     */
    fun tick(hold: Boolean = false) {
        holding = hold
        adoptLateSignIn(hold)
        if (!hold) reprobeWhenDue()
        var poll: Pair<Int, String>? = null
        var approved: Pair<Int, PortalAccount>? = null
        synchronized(lock) {
            when (state) {
                State.APPROVED -> {
                    val account = held
                    if (!hold && account != null) {
                        held = null
                        approved = generation to account
                        keeping = true
                        state = State.CHECKING
                        message = SIGNING_IN
                    }
                }
                State.SHOWING_CODE -> {
                    val now = clockMs()
                    if (now >= expiresAtMs) {
                        expire()
                        return
                    }
                    val code = deviceCode
                    if (!pollInFlight && now >= nextPollAtMs && code != null) {
                        pollInFlight = true
                        poll = generation to code
                    }
                }
                else -> Unit
            }
        }
        approved?.let { (gen, account) -> io.execute { keep(gen, account) } }
        poll?.let { (gen, code) -> io.execute { poll(gen, code) } }
    }

    /**
     * A sign-in the Keystore could not open when this was made (AppSettings keeps it and opens it on a later read) gets
     * init's check once it opens: one kept for another Portal is dropped before any of its tokens is sent; this Portal's
     * is signed in, and its servers are looked for ([discover], on [io]), which also sends the deletes waiting for its
     * token again ([View.discoveries]). With [hold], the looking waits for the scan to be saved.
     */
    private fun adoptLateSignIn(hold: Boolean) {
        if (keptChecked) return
        val account = store.portalAccount ?: return
        if (account.portal != origin) {
            dropOtherPortals(account)
            return
        }
        if (!account.sendable()) {
            dropUnsendable()
            return
        }
        if (hold) return
        keptChecked = true
        synchronized(lock) { if (state == State.IDLE) state = State.SIGNED_IN }
        log("the sign-in kept on this headset opened late; looking for its servers")
        lookUp()
    }

    /**
     * Looks for the account's servers ([discover]) on [io], as at launch: [lookingUp] from now until it has ended, so a
     * Start meanwhile waits for it rather than send the whole scan to the typed address (ImmersiveActivity's StartWait).
     */
    fun lookUp() {
        lookUps.incrementAndGet()
        try {
            io.execute {
                try {
                    discover()
                } finally {
                    lookUps.decrementAndGet()
                }
            }
        } catch (e: RejectedExecutionException) {
            // The app is closing: nothing is looked up, and nothing waits for it.
            lookUps.decrementAndGet()
        }
    }

    /**
     * True while a look-up of the account's servers is queued or under way, its first asks of the Scan servers listed
     * included: after a launch ([lookUp]), a code sign-in ([keep]) or a sign-in the Keystore opened late. The re-asks every
     * [REPROBE_MS] do not count: by then the look-up has ended, and Settings says the server does not answer.
     */
    fun lookingUp(): Boolean = lookUps.get() > 0

    /** True while a sign-in is kept for this Portal, whether or not it names anyone. */
    fun signedIn(): Boolean = kept() != null

    /**
     * True while the tokens of an approved code wait to be kept or are being kept ([State.APPROVED], or CHECKING while
     * [keep] runs): the account is about to change, so Start waits. A code being asked for changes nothing yet.
     */
    fun finishing(): Boolean = synchronized(lock) { state == State.APPROVED || keeping }

    /**
     * Forgets both tokens and the servers found with them at once, and stops anything under way; then, on [io], asks the
     * Portal to revoke the refresh token (RFC 7009). A Portal without the route (404, as at cd18f6b2) or out of reach
     * changes nothing here: the refresh token then lapses on its own within seven days, and the access token within the hour.
     */
    fun signOut() {
        val account = store.portalAccount
        synchronized(lock) {
            abandon()
            state = State.IDLE
            message = SIGNED_OUT
            refusing.clear()
            discoveryProblem = null
            forgetScanServerLocked()
        }
        accountGeneration++
        lastRenewalFor = null
        renewalProblem = null
        store.portalAccount = null
        store.foundServers = null
        // Another Portal's refresh token is never sent to this one.
        val refresh = account?.takeIf { it.portal == origin }?.refreshToken ?: return
        io.execute { revoke(refresh) }
    }

    // ── The Scan server's view of it ─────────────────────────────────────────────────────────────────────

    /**
     * The Scan server discovery found, once it has answered from this headset in this run: where scans go when no address
     * is saved, and the only origin SessionBearer sends the Portal's token to. Null before, and when it did not.
     */
    override fun foundScanServer(): String? = if (kept() != null) confirmed else null

    /** Display names are not identifiers. People with the same name must never inherit each other's scan. */
    override fun account(): String? = kept()?.email?.takeIf { it.isNotBlank() }

    /** A process counter would repeat after restart. Keep this sign-in pinned until sign-out, including renewals. */
    override fun unnamed(): String? = kept()?.takeIf { it.email.isNullOrBlank() }?.let { "portal:${it.loginId}" }

    /** True when the Scan server at [server]'s origin refused the Portal's token in this run. */
    override fun refuses(server: String): Boolean = synchronized(lock) { originOfOrNull(server) in refusing }

    /** Notes that [server] refused the Portal's token even fresh: it gets the browser sign-in from now on, in this run. */
    override fun markRefused(server: String) {
        val origin = originOfOrNull(server) ?: return
        synchronized(lock) { refusing += origin }
        log("the Scan server at $origin refused the Portal's token; the browser sign-in is offered for it")
    }

    /**
     * The access token for `Authorization: Bearer`, renewed first when it has under a minute left. Null when signed out,
     * or when it has run out and could not be renewed. Blocking: never on the main thread.
     */
    override fun accessToken(): String? {
        val account = kept() ?: return null
        if (!dueForRenewal(account)) return account.accessToken
        val refresh = account.refreshToken ?: return usable(account)
        renew(refresh)
        return usable(kept())
    }

    /**
     * True while the sign-in is kept and waits for a renewal that a later try can still bring: its token is due, or a server
     * refused it and the last renewal failed. While the Portal is away, a Scan server cannot check a token that is still good.
     */
    override fun awaitsRenewal(): Boolean = kept()?.let {
        it.refreshToken != null && (dueForRenewal(it) || (renewalProblem != null && lastRenewalFor == it.refreshToken))
    } == true

    /**
     * A request sent with [refused] came back 401: true when the kept token is another one by now (renewed, or signed in
     * again), or after a renewal that gave a new one; false when the Portal could not be reached (the tokens are kept) or
     * refused the refresh token (the sign-in ended). Blocking.
     */
    override fun renewAfterUnauthorized(refused: String): Boolean {
        val account = kept() ?: return false
        if (account.accessToken != refused) return true
        val refresh = account.refreshToken ?: return false
        return when (renew(refresh)) {
            Outcome.RENEWED -> kept() != null
            Outcome.SUPERSEDED -> kept()?.accessToken.let { it != null && it != refused }
            else -> false
        }
    }

    /**
     * Asks the Portal for the person's Scan server and Memory and keeps what it lists ([FoundServers]): GET
     * /api/users/me/apps for `ci-web-xr-scan` and for `ci-memory`, both with `include=self-hosted` (the portal package lists a
     * Scan app's own self-hosted Scan servers too). A device app's token lists only the appliance it is addressed to (the
     * Memory picked when approving), so a Scan server found is the one on that Hub or the person's own.
     *
     * Then it asks the Scan servers a headset may reach ([candidates]: public, then tailnet, then those with no reach) for
     * GET /health, with this sign-in's token ([firstAnswering]), and uses the first that answers ([foundScanServer]). When
     * the Portal could not say, the server kept from before is asked, which it listed for this sign-in too. Blocking: run it
     * on [io]. Returns what is kept afterwards; a failure keeps the earlier answer.
     */
    fun discover(): FoundServers? {
        val signIn = accountGeneration
        try {
            val account = kept() ?: return null
            val audience = account.audience
            val scanApps = listApps(SCAN_SLUG, selfHosted = true)
            // The Memory is found for the record (and the page); this app sends nothing to it. Not listed: the last one stays.
            val memory = listApps(MEMORY_SLUG, selfHosted = true)
            if (signIn != accountGeneration || kept() == null) return null
            val kept = store.foundServers
            val asked = if (scanApps != null) candidates(scanApps, audience) else listOfNotNull(kept?.scan)
            val answering = firstAnswering(asked, signIn)
            // Signed out, or in again, while the lists or the probes were out: they are not this sign-in's.
            if (signIn != accountGeneration || kept() == null) return null
            val found = if (scanApps != null || memory != null) {
                FoundServers(
                    scan = if (scanApps != null) answering ?: asked.firstOrNull() else kept?.scan,
                    memory = memory?.let { pick(it, audience) } ?: kept?.memory,
                    atMs = wallMs(),
                )
            } else {
                kept
            }
            if (found != kept) store.foundServers = found
            synchronized(lock) {
                if (scanApps != null) discoveryProblem = null
                confirmed = answering?.url
                candidates = asked
                candidatesFor = signIn
                unanswered = if (answering == null && asked.isNotEmpty()) notAnswering(asked) else null
                nextProbeAtMs = if (answering == null && asked.isNotEmpty()) clockMs() + REPROBE_MS else Long.MAX_VALUE
            }
            log(
                "discovery: Scan server " + when {
                    answering != null -> "${answering.url} (${answering.reach ?: "reach not given"}) answers"
                    asked.isNotEmpty() -> "${asked.first().url} and ${asked.size - 1} more listed, none answering yet"
                    else -> "none"
                } + ", Memory ${found?.memory?.deviceName ?: "none"}",
            )
            return found
        } finally {
            synchronized(lock) { discoveries++ }
        }
    }

    /** Asks the listed Scan servers again while none has answered; one round at a time, every [REPROBE_MS], on [probes]. */
    private fun reprobeWhenDue() {
        val asked: List<FoundApp>
        val signIn: Int
        synchronized(lock) {
            val now = clockMs()
            if (probing || confirmed != null || candidates.isEmpty() || now < nextProbeAtMs) return
            probing = true
            nextProbeAtMs = now + REPROBE_MS
            asked = candidates
            // Not the sign-in of this moment: while [keep] keeps another, these servers are not forgotten yet.
            signIn = candidatesFor
        }
        probes.execute {
            var answering: FoundApp? = null
            try {
                answering = firstAnswering(asked, signIn)
            } finally {
                synchronized(lock) {
                    probing = false
                    if (answering != null && signIn == accountGeneration && candidates == asked) {
                        confirmed = answering.url
                        unanswered = null
                        nextProbeAtMs = Long.MAX_VALUE
                        discoveries++
                    }
                }
            }
            val now = answering ?: return@execute
            if (signIn == accountGeneration) {
                store.foundServers?.takeIf { it.scan != now }?.let { store.foundServers = it.copy(scan = now) }
                log("the Scan server ${now.url} answers now")
            }
        }
    }

    /**
     * The first of [servers] that answers GET /health ([probe]), or null. The Portal listed them for the sign-in [signIn]
     * ([accountGeneration]), so they get that sign-in's access token and no other: its end, and another taking its place,
     * move the count on before the next token is kept, and once the count has moved no server is asked any more. The token
     * is renewed first when it is about to run out ([accessToken]). With none to send (it ran out and the Portal cannot be
     * reached) a server is asked without one, and answers when no login is in front of it.
     */
    private fun firstAnswering(servers: List<FoundApp>, signIn: Int): FoundApp? {
        for (server in servers) {
            val token = accessToken()
            if (signIn != accountGeneration) return null
            if (probe(server.url, token)) return server
        }
        return null
    }

    /**
     * True when [server] answers GET /health with 200 and `{"status":"ok"}`, as the Scan server's own health route does
     * (server/main.ts; open with sign-in on). [token] goes with it for a login in front of the server, so [server] is one
     * the Portal listed for the sign-in the token is of. No redirect is followed: a Hub's login answers with one, which is
     * no answer of the Scan server's.
     */
    private fun probe(server: String, token: String?): Boolean {
        val url = server.toHttpUrlOrNull()?.resolve("health") ?: return false
        return try {
            val request = Request.Builder().url(url).get()
            if (token != null) request.header("Authorization", "Bearer $token")
            probeHttp.newCall(request.build()).execute().use { response ->
                val json = runCatching { Json.parseToJsonElement(response.body?.string().orEmpty()) }.getOrNull() as? JsonObject
                response.code == 200 && text(json, "status") == "ok"
            }
        } catch (e: IOException) {
            false
        } catch (e: RuntimeException) {
            // Whatever else the call throws is no answer either, and must not end the thread it runs on.
            false
        }
    }

    private val probeHttp: OkHttpClient by lazy {
        http.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(PROBE_CONNECT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(PROBE_READ_SECONDS, TimeUnit.SECONDS)
            .build()
    }

    /** Guarded by lock: the sign-in changed, so the Scan server found for the last one is not used. */
    private fun forgetScanServerLocked() {
        confirmed = null
        candidates = emptyList()
        unanswered = null
        nextProbeAtMs = Long.MAX_VALUE
    }

    // ── The code ──────────────────────────────────────────────────────────────────────────────────────────

    private fun requestCode() {
        val gen: Int
        synchronized(lock) {
            abandon()
            gen = generation
            state = State.CHECKING
            message = "Getting a code…"
        }
        io.execute { requestCode(gen) }
    }

    private fun requestCode(gen: Int) {
        val body = buildJsonObject {
            put("client_id", CLIENT_ID)
            put("scope", SCOPE)
            put("device_name", deviceName)
            put("device_platform", devicePlatform)
        }.toString()
        val reply = send { Request.Builder().url(route(CODE_PATH)).post(body.toRequestBody(JSON)).build() }
        synchronized(lock) {
            if (gen != generation) return
            val now = clockMs()
            if (reply.status == 200) {
                takeCode(reply.json, now)
                return
            }
            val error = reply.error
            when (reply.status) {
                404 -> fail(State.FAILED, "The $LABEL has no sign-in with a code at this address: is the address right?")
                429 -> {
                    retryCodeAtMs = now + reply.retryAfterSeconds * 1000L
                    fail(State.FAILED, tooMany(retryCodeAtMs - now))
                }
                503 -> fail(State.FAILED, "Sign-in is not available on the $LABEL right now. Try again later.")
                400 -> fail(
                    State.FAILED,
                    when (error) {
                        "invalid_client" -> "The $LABEL does not know this app ($CLIENT_ID)."
                        "invalid_request" -> "The $LABEL refused the request for a code (invalid_request)."
                        else -> "The $LABEL refused to give a code (${reply.describe()})."
                    },
                )
                else -> fail(State.FAILED, "Couldn't get a code from the $LABEL (${reply.describe()}).")
            }
        }
    }

    /** Guarded by lock. */
    private fun takeCode(json: JsonObject?, now: Long) {
        val code = text(json, "device_code")
        val user = text(json, "user_code")?.trim()
        val uri = text(json, "verification_uri")?.trim()
        val complete = text(json, "verification_uri_complete")?.trim()
        val expiresIn = number(json, "expires_in")
        val interval = number(json, "interval")
        if (code.isNullOrEmpty() || user.isNullOrEmpty() || user.length > 32 || !isWebAddress(uri) || expiresIn == null || expiresIn < 1) {
            fail(State.FAILED, "The $LABEL's code was not usable.")
            return
        }
        // The Portal is https, so its page is too. A plain-http address would carry the sign-in in the clear.
        val plain = listOf(uri, complete).firstOrNull { it != null && it.lowercase(Locale.ROOT).startsWith("http://") }
        if (plain != null) {
            fail(State.FAILED, "The $LABEL gave a sign-in address that is not https (${plain.substringBefore('?').take(120)}), so this app does not show it.")
            return
        }
        deviceCode = code
        userCode = user
        verificationUri = uri
        verificationUriComplete = if (isWebAddress(complete)) complete else uri
        intervalSeconds = max(MIN_INTERVAL_SECONDS, if (interval != null) ceil(min(interval, 3600.0)).toInt() else DEFAULT_INTERVAL_SECONDS)
        expiresAtMs = now + (min(expiresIn, 86_400.0) * 1000).toLong()
        nextPollAtMs = now + intervalSeconds * 1000L
        pollInFlight = false
        state = State.SHOWING_CODE
        message = "Approve this code on your phone."
        log("a code is shown (expires in ${expiresIn.toInt()} s, polls every $intervalSeconds s)")
    }

    private fun poll(gen: Int, code: String) {
        val body = buildJsonObject {
            put("grant_type", DEVICE_CODE_GRANT)
            put("device_code", code)
            put("client_id", CLIENT_ID)
        }.toString()
        val reply = send { Request.Builder().url(route(TOKEN_PATH)).post(body.toRequestBody(JSON)).build() }
        // Read before the lock: a scan that began while the poll was out holds its approval too.
        val hold = reply.status == 200 && (holding || scanBusy())
        val account: PortalAccount
        synchronized(lock) {
            if (gen != generation) return
            pollInFlight = false
            if (state != State.SHOWING_CODE) return
            val now = clockMs()
            if (reply.status == 200) {
                val read = readTokens(reply.json, null)
                endCode()
                if (read == null) {
                    fail(State.FAILED, "The $LABEL's sign-in reply was not usable.")
                    return
                }
                if (hold) {
                    held = read
                    state = State.APPROVED
                    message = APPROVED_WAITS
                    log("the code was approved while a scan runs; the sign-in waits for the scan to be saved")
                    return
                }
                account = read
                // Kept outside the lock (the Keystore may take a moment); the page says what is happening meanwhile.
                keeping = true
                state = State.CHECKING
                message = SIGNING_IN
            } else {
                val error = reply.error
                if (reply.status in 400..499 && error != null) {
                    when (error) {
                        "authorization_pending" -> return waitFor(now, intervalSeconds)
                        "slow_down" -> {
                            intervalSeconds += SLOW_DOWN_SECONDS
                            log("slow_down: polls every $intervalSeconds s now")
                            return waitFor(now, intervalSeconds)
                        }
                        "access_denied" -> {
                            endCode()
                            log("the sign-in was declined")
                            return fail(State.DENIED, "The sign-in was declined. Get a new code to try again.")
                        }
                        "expired_token" -> return expire()
                        "invalid_grant" -> {
                            endCode()
                            return fail(State.FAILED, "The $LABEL no longer takes this code. Get a new code to try again.")
                        }
                        "invalid_client" -> {
                            endCode()
                            return fail(State.FAILED, "The $LABEL does not know this app ($CLIENT_ID).")
                        }
                        "invalid_request", "unsupported_grant_type" -> {
                            endCode()
                            return fail(State.FAILED, "The $LABEL refused the sign-in request ($error).")
                        }
                    }
                }
                // No answer, a server error or a 429: tried again on the same interval while the code lives.
                if (now >= expiresAtMs) return expire()
                return waitFor(now, if (reply.status == 429) max(intervalSeconds, reply.retryAfterSeconds) else intervalSeconds)
            }
        }
        keep(gen, account)
    }

    /**
     * Keeps [account], the tokens of a code approved in the flow [gen], as the sign-in, then looks for its servers
     * ([discover]). Blocking (the Keystore, then the Portal): on [io]. A flow abandoned meanwhile keeps nothing more. A
     * scan that began before it got here (the approval came back just as Start was pressed) holds it again
     * ([State.APPROVED]) until the scan is saved, so the rest of the scan is not sent as an account it never ran under.
     */
    private fun keep(gen: Int, account: PortalAccount) {
        if (holding || scanBusy()) {
            synchronized(lock) {
                if (gen != generation) return
                held = account
                keeping = false
                state = State.APPROVED
                message = APPROVED_WAITS
            }
            log("a scan began before the approved sign-in was kept; it waits for the scan to be saved")
            return
        }
        synchronized(lock) { if (gen != generation) return }
        keptChecked = true
        accountGeneration++
        // Before the token is kept: the servers found for the last sign-in are not this one's, so it never goes to them.
        store.foundServers = null
        store.portalAccount = account
        val kept = kept() != null
        synchronized(lock) {
            if (gen != generation) return
            keeping = false
            if (!kept) {
                fail(State.FAILED, "Couldn't keep the sign-in on this headset (Android Keystore). Get a new code to try again.")
                return
            }
            // Counted before SIGNED_IN shows, so Start never finds the new sign-in with no look-up out and no server yet.
            lookUps.incrementAndGet()
            state = State.SIGNED_IN
            message = ""
            refusing.clear()
            discoveryProblem = null
            forgetScanServerLocked()
        }
        lastRenewalFor = null
        renewalProblem = null
        log("signed in" + if (account.refreshToken != null) " (with a refresh token)" else "")
        try {
            discover()
        } finally {
            lookUps.decrementAndGet()
        }
    }

    /** Guarded by lock. */
    private fun waitFor(now: Long, seconds: Int) {
        nextPollAtMs = now + max(MIN_INTERVAL_SECONDS, seconds) * 1000L
    }

    /** Guarded by lock. */
    private fun expire() {
        endCode()
        log("the code expired")
        fail(State.EXPIRED, "The code expired. Get a new code to try again.")
    }

    /** Guarded by lock. */
    private fun endCode() {
        deviceCode = null
        pollInFlight = false
    }

    /**
     * Guarded by lock: a new flow, so replies to earlier requests are dropped, and so is an approval held for a scan (its
     * refresh token lapses on its own at the Portal, as after a sign-out the Portal cannot hear of).
     */
    private fun abandon() {
        generation++
        endCode()
        keeping = false
        if (held != null) log("a sign-in approved during a scan was dropped before it was kept")
        held = null
    }

    /** Guarded by lock. */
    private fun fail(to: State, why: String) {
        state = to
        message = why
        if (to == State.FAILED) log("failed: $why")
    }

    // ── Renewal ───────────────────────────────────────────────────────────────────────────────────────────

    private enum class Outcome { RENEWED, UNREACHABLE, SIGN_IN_NEEDED, FAILED, SUPERSEDED, NOT_TRIED }

    private fun dueForRenewal(account: PortalAccount) =
        account.expiresAtMs > 0 && wallMs() >= account.expiresAtMs - REFRESH_MARGIN_SECONDS * 1000L

    private fun usable(account: PortalAccount?): String? =
        account?.takeIf { it.expiresAtMs <= 0 || wallMs() < it.expiresAtMs }?.accessToken

    /** One renewal with [presented], unless another caller renewed it meanwhile or a failure of it is being waited out. */
    private fun renew(presented: String): Outcome = synchronized(renewLock) {
        val current = kept() ?: return Outcome.NOT_TRIED
        if (current.refreshToken != presented) return Outcome.SUPERSEDED
        if (wallMs() < retryRenewalAtMs && lastRenewalFor == presented) return Outcome.NOT_TRIED
        log("renewing the access token")
        val form = FormBody.Builder()
            .add("grant_type", "refresh_token")
            .add("refresh_token", presented)
            .add("client_id", CLIENT_ID)
            .build()
        val reply = send { Request.Builder().url(route(REFRESH_PATH)).post(form).build() }
        // Signed out or in again while the renewal was out: its answer is dropped.
        val now = kept()
        if (now == null || now.refreshToken != presented) return Outcome.SUPERSEDED
        if (reply.status == 200) {
            val read = readTokens(reply.json, now)
            if (read == null) return failRenewal(Outcome.FAILED, presented, "The $LABEL's answer to renewing your sign-in was not usable. It is kept.")
            // Kept before the new token is handed out: the refresh token sent is spent, and the new one is the only way back.
            store.portalAccount = read.copy(refreshToken = read.refreshToken ?: presented)
            lastRenewalFor = read.refreshToken ?: presented
            renewalProblem = null
            retryRenewalAtMs = 0
            log("the access token was renewed")
            return Outcome.RENEWED
        }
        val error = reply.error
        if ((reply.status == 400 || reply.status == 401) && (error == "invalid_grant" || error == "invalid_client")) {
            log("the Portal refused the refresh token ($error); the sign-in is dropped")
            accountGeneration++
            store.portalAccount = null
            store.foundServers = null
            lastRenewalFor = null
            renewalProblem = null
            synchronized(lock) {
                // A code under way, or one approved during a scan and held for it, is a new sign-in: it goes on.
                if (state != State.CHECKING && state != State.SHOWING_CODE && state != State.APPROVED) {
                    abandon()
                    state = State.IDLE
                    message = SESSION_ENDED
                }
                refusing.clear()
                forgetScanServerLocked()
            }
            return Outcome.SIGN_IN_NEEDED
        }
        return if (reply.transient) {
            failRenewal(Outcome.UNREACHABLE, presented, "Couldn't reach the $LABEL to renew your sign-in (${reply.describe()}). It is kept.")
        } else {
            failRenewal(Outcome.FAILED, presented, "The $LABEL refused to renew your sign-in (${reply.describe()}). It is kept.")
        }
    }

    private fun failRenewal(outcome: Outcome, presented: String, why: String): Outcome {
        lastRenewalFor = presented
        renewalProblem = why
        retryRenewalAtMs = wallMs() + RETRY_AFTER_FAILURE_SECONDS * 1000L
        log("renewing failed ($outcome); both tokens are kept")
        return outcome
    }

    /**
     * The tokens of a 200 from the token routes, with the email and name from the access token's claims; null when the
     * answer is not usable. A token no header can carry (SessionBearer.sendable) makes it unusable, so it is never kept.
     */
    private fun readTokens(json: JsonObject?, current: PortalAccount?): PortalAccount? {
        val token = text(json, "access_token")
        if (token == null || !SessionBearer.sendable(token)) return null
        val refresh = text(json, "refresh_token")?.takeIf { it.isNotEmpty() }
        if (refresh != null && !SessionBearer.sendable(refresh)) return null
        val type = text(json, "token_type")
        if (type != null && !type.equals("bearer", ignoreCase = true)) return null
        val expiresIn = number(json, "expires_in")
        val claims = JwtClaims.payload(token)
        return PortalAccount(
            portal = origin,
            accessToken = token,
            refreshToken = refresh,
            expiresAtMs = if (expiresIn != null && expiresIn > 0) wallMs() + (min(expiresIn, 86_400.0 * 30) * 1000).toLong() else 0L,
            email = text(claims, "email") ?: current?.email,
            name = text(claims, "name") ?: current?.name,
            scope = text(json, "scope") ?: current?.scope,
            loginId = current?.loginId ?: java.util.UUID.randomUUID().toString(),
        )
    }

    /** The paired server can confirm the Portal built into the app. It cannot select a new one. */
    internal fun pairIssuer(expected: String?): HttpUrl? = base.takeIf { it.isHttps && origin == expected }

    /** A new web-initiated grant is separate from the kept account until the browser bridge finishes. */
    internal class PairedAccount(val account: PortalAccount, val scan: FoundApp)

    /**
     * On the pairing worker. No token can go to the QR host before the Portal itself lists that exact app for the new
     * account, whose token, not the kept sign-in's, then goes with GET /health ([probe]).
     */
    internal fun checkPair(tokens: JsonObject?, audience: String, target: HttpUrl): PairedAccount? {
        val account = readTokens(tokens, null) ?: return null
        if (account.audience != audience || account.email.isNullOrBlank() || account.email.any { it.isISOControl() }) return null
        val reply = requestApps(SCAN_SLUG, true, account.accessToken)
        if (reply.status != 200) return null
        val apps = reply.json?.get("apps") as? JsonArray ?: return null
        // ListMyApps filters by the requested canonical app name. A Hub's returned slug can be a custom exposure name.
        val scan = candidates(parseApps(apps), audience).firstOrNull {
            it.resource == audience && it.url == target.toString()
        } ?: return null
        return if (probe(scan.url, account.accessToken)) PairedAccount(account, scan) else null
    }

    /** Called on the panel thread only after whoami and bridge confirmation, with no network work left. */
    internal fun acceptPair(pair: PairedAccount): Boolean {
        if (scanBusy() || kept() != null || pair.account.portal != origin || pair.account.audience != pair.scan.resource) return false
        synchronized(lock) {
            if (state != State.IDLE) return false
            abandon()
        }
        store.portalAccount = pair.account
        if (kept() != pair.account) {
            store.portalAccount = null
            return false
        }
        keptChecked = true
        accountGeneration++
        lastRenewalFor = null
        renewalProblem = null
        store.foundServers = FoundServers(pair.scan, null, wallMs())
        synchronized(lock) {
            refusing.clear()
            discoveryProblem = null
            forgetScanServerLocked()
            confirmed = pair.scan.url
            discoveries++
            state = State.SIGNED_IN
            message = ""
        }
        return true
    }

    // ── Sign-out ──────────────────────────────────────────────────────────────────────────────────────────

    /** What the revocation came to, for the log and the tests. */
    internal enum class Revoked { REVOKED, NO_ROUTE, FAILED }

    internal fun revoke(refreshToken: String, accessToken: Boolean = false): Revoked {
        val form = FormBody.Builder()
            .add("token", refreshToken)
            .add("token_type_hint", if (accessToken) "access_token" else "refresh_token")
            .add("client_id", CLIENT_ID)
            .build()
        val reply = send { Request.Builder().url(route(REVOKE_PATH)).post(form).build() }
        val result = when (reply.status) {
            200 -> Revoked.REVOKED
            404 -> Revoked.NO_ROUTE
            else -> Revoked.FAILED
        }
        log(
            when (result) {
                Revoked.REVOKED -> "the Portal revoked the device grant"
                Revoked.NO_ROUTE -> "the Portal has no revocation route (404): the token lapses on its own"
                Revoked.FAILED -> "revoking the refresh token failed (${reply.describe()}): it lapses on its own"
            },
        )
        return result
    }

    // ── Discovery ─────────────────────────────────────────────────────────────────────────────────────────

    private fun requestApps(slug: String, selfHosted: Boolean, token: String): Reply {
        val url = route(APPS_PATH).newBuilder().addQueryParameter("slug", slug).apply {
            if (selfHosted) addQueryParameter("include", "self-hosted")
        }.build()
        return send { Request.Builder().url(url).header("Authorization", "Bearer $token").get().build() }
    }

    /** The apps the Portal lists for [slug], or null when it could not say: retried once with a renewed token after a 401. */
    private fun listApps(slug: String, selfHosted: Boolean): List<FoundApp>? {
        var token = accessToken() ?: return null
        var reply = requestApps(slug, selfHosted, token)
        if (reply.status == 401 && renewAfterUnauthorized(token)) {
            token = accessToken() ?: return null
            reply = requestApps(slug, selfHosted, token)
        }
        if (reply.status != 200) {
            synchronized(lock) { discoveryProblem = "Couldn't ask the $LABEL for your servers (${reply.describe()})." }
            return null
        }
        val apps = (reply.json?.get("apps") as? JsonArray) ?: run {
            synchronized(lock) { discoveryProblem = "The $LABEL's list of your servers was not usable." }
            return null
        }
        return parseApps(apps)
    }

    private fun parseApps(apps: JsonArray): List<FoundApp> =
        apps.mapNotNull { entry ->
            val app = entry as? JsonObject ?: return@mapNotNull null
            val raw = text(app, "url") ?: return@mapNotNull null
            // Only an https address the app can use (an address with no scheme would be taken as https): ServerAddress
            // gives it its base form.
            if (!raw.trim().lowercase(Locale.ROOT).startsWith("https://")) return@mapNotNull null
            val parsed = ServerAddress.parse(raw) as? ServerAddress.Parsed.Ok ?: return@mapNotNull null
            FoundApp(parsed.baseUrl.toString(), text(app, "deviceName") ?: parsed.baseUrl.host, text(app, "resource"), text(app, "reach"))
        }

    // ── HTTP ──────────────────────────────────────────────────────────────────────────────────────────────

    /** One reply, read whole: its status (0 for none), its JSON body if it has one, and Retry-After. */
    private class Reply(val status: Int, val json: JsonObject?, val retryAfterSeconds: Int, private val failure: String?) {
        val error: String? get() = text(json, "error")
        val transient: Boolean get() = status == 0 || status == 408 || status == 429 || status >= 500

        /** "HTTP 503", "HTTP 400: invalid_request", or what went wrong on the way. */
        fun describe(): String = when {
            status > 0 -> "HTTP $status" + (error?.let { ": ${it.take(60)}" } ?: "")
            else -> failure?.take(120) ?: "no answer"
        }
    }

    /**
     * Builds the request and sends it, read whole. Whatever goes wrong on the way, building included, is an answer of none
     * (status 0), so no call of the sign-in ends its thread: an IOException with what it says (a timeout, a refused
     * connection), any other exception with its class alone, never its message, which may quote the request (OkHttp's
     * header check quotes the whole Authorization header, token and all).
     */
    private fun send(build: () -> Request): Reply = try {
        http.newCall(build()).execute().use { response -> read(response) }
    } catch (e: IOException) {
        Reply(0, null, DEFAULT_RETRY_AFTER_SECONDS, e.message ?: e.javaClass.simpleName)
    } catch (e: RuntimeException) {
        Reply(0, null, DEFAULT_RETRY_AFTER_SECONDS, e.javaClass.simpleName)
    }

    private fun read(response: Response): Reply {
        val body = response.body?.string().orEmpty()
        val json = runCatching { Json.parseToJsonElement(body) }.getOrNull() as? JsonObject
        val retryAfter = response.header("Retry-After")?.trim()?.toIntOrNull()?.takeIf { it > 0 }?.let { min(it, 3600) }
        return Reply(response.code, json, retryAfter ?: DEFAULT_RETRY_AFTER_SECONDS, null)
    }

    private fun route(path: String): HttpUrl = base.resolve(path) ?: error("bad Portal route $path")

    companion object {
        /** The one client id of every non-browser Scan client (the Portal sign-in contract). */
        const val CLIENT_ID = "companion-unity-scan"

        /** As Unity's PortalSignIn.DefaultScope: who the person is, which the Scan server needs (it checks the email). */
        const val SCOPE = "openid profile email"
        const val CODE_PATH = "/api/auth/device/code"
        const val TOKEN_PATH = "/api/auth/device/token"
        const val REFRESH_PATH = "/api/auth/oauth2/token"
        const val REVOKE_PATH = "/api/auth/oauth2/revoke"
        const val APPS_PATH = "/api/users/me/apps"
        const val SCAN_SLUG = "ci-web-xr-scan"
        const val MEMORY_SLUG = "ci-memory"
        const val DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

        /** What the messages call the Portal, as Unity's DeviceSignInEndpoints.Portal does. */
        const val LABEL = "CI Portal"

        /** The messages after a sign-out and after the Portal ended the sign-in, as Unity words them: the page's headline follows them. */
        const val SIGNED_OUT = "Signed out."
        const val SESSION_ENDED = "Your sign-in has ended. Sign in again."

        /** While the tokens of an approved code are being kept. */
        const val SIGNING_IN = "Signing in…"

        /** A code approved while a scan runs or is saved ([State.APPROVED]). */
        const val APPROVED_WAITS =
            "Approved on your phone. The sign-in takes effect once the scan is saved: the scan is sent as the account it began with."

        const val DEFAULT_INTERVAL_SECONDS = 5
        const val SLOW_DOWN_SECONDS = 5
        const val MIN_INTERVAL_SECONDS = 1
        const val DEFAULT_RETRY_AFTER_SECONDS = 10

        /** An access token with less than this left is renewed before it is handed out. */
        const val REFRESH_MARGIN_SECONDS = 60

        /** After a failed renewal (the tokens kept), the next one waits this long. */
        const val RETRY_AFTER_FAILURE_SECONDS = 10

        private const val MAX_DEVICE_FIELD = 64
        private val JSON = "application/json; charset=utf-8".toMediaType()

        /**
         * The order the reaches a headset may use are asked in, as the portal package names them (AppReach): an address
         * anyone can open, then the person's tailnet (the headset may be on it), then an entry that does not say (cd18f6b2).
         * `this-machine` is not here: only the server's own machine opens it. Nor is any value the portal package does not
         * send, which may mean an address this app cannot use.
         */
        private val REACH_RANK: Map<String?, Int> = mapOf("public" to 0, "tailnet" to 1, null to 2)

        /** How often a listed Scan server that has not answered is asked again. */
        const val REPROBE_MS = 30_000L
        private const val PROBE_CONNECT_SECONDS = 5L
        private const val PROBE_READ_SECONDS = 10L

        /** The code in groups of four for reading and typing: WDJBMJHT → WDJB-MJHT. */
        fun groupCode(code: String?): String {
            val plain = (code ?: "").filter { it != '-' && !it.isWhitespace() }.uppercase(Locale.ROOT)
            return plain.chunked(4).joinToString("-")
        }

        /**
         * The apps a headset may use of those the Portal listed, in the order to ask them: https ones (listApps keeps no
         * other), on the appliance the token is addressed to when it is addressed to one, of a reach in [REACH_RANK], in
         * its order. None is used before it answers (discover).
         */
        fun candidates(apps: List<FoundApp>, audience: String?): List<FoundApp> = apps
            .filter { audience == null || it.resource == null || it.resource == audience }
            .filter { it.reach in REACH_RANK }
            .sortedBy { REACH_RANK.getValue(it.reach) }

        /** The first of [candidates]: the one asked first. */
        fun pick(apps: List<FoundApp>, audience: String?): FoundApp? = candidates(apps, audience).firstOrNull()

        /** What the page says while none of the Scan servers listed has answered. */
        private fun notAnswering(asked: List<FoundApp>): String {
            val first = asked.first().url.toHttpUrlOrNull()
            val host = first?.let { if (it.port == HttpUrl.defaultPort(it.scheme)) it.host else "${it.host}:${it.port}" } ?: asked.first().url
            return "Your Scan server at $host does not answer from this headset. It may be reachable only on your tailnet " +
                "or its own machine. The app asks again every ${REPROBE_MS / 1000} s; or save an address in Settings."
        }

        /** `https://host`, with the port when it is not the scheme's own: what the tokens and refusals are kept by. */
        fun originOf(url: HttpUrl): String =
            "${url.scheme}://${url.host}" + if (url.port != HttpUrl.defaultPort(url.scheme)) ":${url.port}" else ""

        private fun originOfOrNull(server: String): String? =
            (ServerAddress.parse(server) as? ServerAddress.Parsed.Ok)?.baseUrl?.let(::originOf)

        /** A device name or platform as sent: trimmed, at most 64 characters. */
        private fun field(value: String): String {
            val trimmed = value.trim()
            if (trimmed.length <= MAX_DEVICE_FIELD) return trimmed
            var cut = MAX_DEVICE_FIELD
            if (Character.isHighSurrogate(trimmed[cut - 1])) cut--
            return trimmed.substring(0, cut).trimEnd()
        }

        private fun tooMany(waitMs: Long) = "Too many sign-in attempts. Try again in ${max(1L, (waitMs + 999) / 1000)} s."

        private fun isWebAddress(value: String?): Boolean {
            val v = value?.trim()?.lowercase(Locale.ROOT) ?: return false
            return v.startsWith("https://") || v.startsWith("http://")
        }

        internal fun text(json: JsonObject?, key: String): String? =
            (json?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

        private fun number(json: JsonObject?, key: String): Double? =
            (json?.get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()
    }
}

/** The claims of a JWT, read without checking its signature: the Scan server and the Memory check it, not this app. */
internal object JwtClaims {
    /** The payload of [token], or null when it is not a JWT. */
    fun payload(token: String?): JsonObject? {
        val parts = token?.split('.') ?: return null
        if (parts.size != 3) return null
        return try {
            Json.parseToJsonElement(String(Base64.getUrlDecoder().decode(parts[1].trimEnd('=')), Charsets.UTF_8)) as? JsonObject
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    /** The `urn:ci:device:<id>` among the token's audiences: the appliance it is addressed to. */
    fun deviceAudience(token: String?): String? {
        val aud: JsonElement = payload(token)?.get("aud") ?: return null
        val all = when (aud) {
            is JsonPrimitive -> listOf(aud)
            is JsonArray -> aud.filterIsInstance<JsonPrimitive>()
            else -> emptyList()
        }
        return all.filter { it.isString }.map { it.content }.firstOrNull { it.startsWith(DEVICE_AUDIENCE) && it.length > DEVICE_AUDIENCE.length }
    }

    const val DEVICE_AUDIENCE = "urn:ci:device:"
}
