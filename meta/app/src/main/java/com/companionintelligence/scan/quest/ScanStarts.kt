package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.JoinedRoom
import com.companionintelligence.scan.quest.upload.ScanServerClient

/**
 * Start's consent gate and Withdraw's target, apart from the activity so the tests can drive them.
 *
 * Every Start begins a new scan for Withdraw: a scan that sends nothing (a local dataset alone) makes the uploader forget
 * the last scan's session and drops the consent it ran under, as Unity's ScanCapture.BeginRecording clears _lastSessionId
 * for every recording, so Withdraw only ever reaches what the current or last scan sent; but only once its capture has
 * started, so a start the camera refuses leaves Withdraw on the last scan. A scan that sends asks for consent first, for
 * its server and account (ScanConsent); the consent it ran under is recorded only once the uploader has taken the scan,
 * so a refused start leaves the last scan's consent as Withdraw's target. Its requests carry that server and account
 * (ScanServerClient.scanAs), or the sign-in that named no one it began with, so no other sign-in goes with them
 * (SessionBearer).
 */
class ScanStarts(private val consent: ScanConsent, private val uploader: KeyframeUploader) {
    /** A server's base address and the account scans go to it as (an email or an opaque login identifier, null when signed out). */
    // The review outlives the last frame and the uploader. Keep the consent identity, never a token.
    private var reviewOwner: SentAs? = null
    internal var reviewHidden = false
        private set

    /** Return true once per lost owner, including a refusal on open, a frame or finalization. */
    internal fun hideReviewIfNeeded(current: () -> SentAs?): Boolean {
        val owner = reviewOwner ?: return false
        val sameOwner = current() == owner
        if (!uploader.status().signInRequired && sameOwner) return false
        // A transient switch can finish before the uploader has drained. Recheck once idle.
        // Never use the same refused identity to immediately undo an authorization failure.
        checkedFor = if (sameOwner) owner else null
        reviewOwner = null
        reviewHidden = true
        asking = null
        consentedFor = null
        return true
    }

    private var checkedFor: SentAs? = null

    /** A pending session is visible only after the same owner and consent are back. No automatic POST on login. */
    internal fun restore(owner: SentAs?, makeClient: (SentAs) -> ScanServerClient): Boolean {
        if (uploader.busy() || checkedFor == owner) return false
        if (owner == null || !owner.recoverable) {
            checkedFor = null
            return false
        }
        val id = consent.grantId(owner.server, owner.consentAccount)
        if (id == null) {
            checkedFor = owner
            return false
        }
        val target = makeClient(owner)
        if (target.sentAs != owner) return false
        if (!uploader.restore(target, id)) {
            checkedFor = owner
            return false
        }
        checkedFor = owner
        reviewOwner = owner
        reviewHidden = false
        asking = null
        consentedFor = Grant(owner.server, owner.consentAccount)
        return true
    }

    internal fun retrySave(current: SentAs?, asNew: Boolean = false): Boolean {
        if (reviewHidden || current == null || reviewOwner != current) return false
        val id = consent.grantId(current.server, current.consentAccount) ?: return false
        return uploader.retrySave(current, id, asNew)
    }

    data class Grant(val server: String, val account: String?)

    sealed interface Start {
        /** The consent page must ask first: nothing was started or opened. */
        data class AskConsent(val grant: Grant) : Start

        /** The uploader is still sending the last scan: nothing was started, and Withdraw still reaches the last scan. */
        object Busy : Start

        /** The uploader took the scan; [grant] is what it sends under, null for a scan that sends nothing. */
        data class Started(val grant: Grant?) : Start

        /** The capture of a scan that sends nothing could not start ([reason]): the last scan is still Withdraw's. */
        data class Refused(val reason: String) : Start
    }

    /** The consent the current or last scan ran under: Withdraw withdraws it. */
    @Volatile
    var consentedFor: Grant? = null
        private set

    /** What the consent page asks about: its Server line shows this, and Allow grants it. */
    @Volatile
    var asking: Grant? = null
        private set

    /**
     * Starts the uploader's side of a scan to [client] as [account], its requests tagged with both; or, when the sign-in
     * it begins with names no one, with that sign-in ([unnamed], SentAs). The caller then starts the capture, and calls
     * the uploader's finish if the capture refuses.
     */
    fun start(client: ScanServerClient, account: String?, unnamed: String? = null): Start =
        startWalk(client, account, unnamed, null)

    internal fun startWalk(client: ScanServerClient, account: String?, unnamed: String?, destination: JoinedRoom?): Start {
        val server = client.baseUrl.toString()
        val guest = client.sentAs?.guest
        if (guest != null && (guest.server != server || account != null || unnamed != null || destination != null)) {
            return Start.Refused("The guest scan needs its original server and a signed-out headset.")
        }
        val grant = Grant(server, SentAs(server, account, unnamed, guest).consentAccount)
        if (!consent.isGranted(grant.server, grant.account)) {
            asking = grant
            return Start.AskConsent(grant)
        }
        asking = null
        val walk = if (guest != null) client else client.scanAs(account, unnamed.takeIf { account == null })
        try {
            if (!uploader.start(walk, consent.grantId(grant.server, grant.account), destination)) return Start.Busy
        } catch (_: Exception) {
            checkedFor = null
            return Start.Refused("Check headset storage or retry the interrupted scan.")
        }
        checkedFor = walk.sentAs
        reviewOwner = walk.sentAs?.takeIf { it.recoverable }
        reviewHidden = false
        consentedFor = grant
        return Start.Started(grant)
    }

    /**
     * Starts a scan that sends nothing (a local dataset alone): [begin] starts its capture and says why it could not, or
     * null. The last scan is forgotten only once the capture has started; on the main thread, as the uploader is only ever
     * started there, so it is still free then.
     */
    fun startLocal(begin: () -> String?): Start {
        if (uploader.busy()) return Start.Busy
        begin()?.let { return Start.Refused(it) }
        uploader.forget()
        reviewOwner = null
        reviewHidden = false
        consentedFor = null
        asking = null
        return Start.Started(null)
    }

    /**
     * The consent page's answer. Allow grants what the page showed ([asking]); the caller then presses Start again, which
     * asks once more if the server or the account changed meanwhile. Returns what was asked, or null when nothing was.
     */
    fun answer(allowed: Boolean): Grant? {
        val asked = asking ?: return null
        asking = null
        if (allowed) consent.grant(asked.server, asked.account)
        return asked
    }

    /** The account may have changed after the button was rendered but before the press arrived. */
    internal fun mayWithdraw(current: SentAs?) = !reviewHidden && (reviewOwner == null || reviewOwner == current)

    /** Withdraw: the consent the current or last scan ran under is withdrawn (the next scan asks again), and the uploader stops. */
    fun withdraw(): KeyframeUploader.Withdrawn {
        if (reviewHidden) return KeyframeUploader.Withdrawn.NOTHING_SENT
        reviewOwner = null
        consentedFor?.let { consent.withdraw(it.server, it.account) }
        return uploader.withdraw()
    }
}

/**
 * Start's wait, as Unity's ScanApp.WaitsForAccountServer: a scan keeps its server and its sign-in to the end, so a Start
 * pressed just before either is settled waits for it, then [start]s with the choice of that moment.
 *
 * - While a sign-in is being finished ([Now.finishing]: a code approved or a browser return held for the scan just saved,
 *   being kept), the account is about to change, so Start waits until it has. The panel's Start cannot be pressed then;
 *   the consent page's Allow can.
 * - While signed in, with no Scan server of the account confirmed yet and a look-up for it still out ([Now.lookingUp]),
 *   the scan would go to the typed address, or nowhere, although the account's server is about to be known. Start waits
 *   for the look-up to end; at most [MAX_LOOK_UP_WAIT_MS] when a typed address can take the scan, so a Portal that does
 *   not answer keeps nobody from scanning.
 *
 * Plain Kotlin, apart from the activity so the tests can drive it; ImmersiveActivity reads [Now] from the sign-ins and
 * ticks it four times a second, on the main thread.
 */
internal class StartWait(
    private val clockMs: () -> Long,
    private val now: () -> Now,
    private val start: () -> Unit,
) {
    /** What Start waits on, read at the press and at every tick while it waits. */
    data class Now(
        /** A sign-in held for a scan is being kept (PortalSignIn.finishing, QuestSignIn.holding). */
        val finishing: Boolean,
        /** Signed in to the Companion Account (PortalSignIn.signedIn). */
        val signedIn: Boolean,
        /** The account's Scan server has answered from this headset (PortalSignIn.foundScanServer). */
        val serverFound: Boolean,
        /** A look-up of the account's servers is queued or under way (PortalSignIn.lookingUp). */
        val lookingUp: Boolean,
        /** The address typed in Settings can take the scan. */
        val typedUsable: Boolean,
    )

    /** When the press that waits was made, or last found a sign-in being finished: the look-up's time counts from then. */
    private var since: Long? = null

    /** A press waits: the panel's Start says what for, and cannot be pressed again. */
    val waiting: Boolean get() = since != null

    /** Start pressed: starts now, or waits and [tick] starts it. A press while one waits changes nothing. */
    fun press() {
        if (since != null) return
        if (holds(now())) since = clockMs() else start()
    }

    /** Call often: starts the press that waits, once nothing holds it or it has waited for the look-up as long as it may. */
    fun tick() {
        val at = since ?: return
        val n = now()
        if (n.finishing) {
            // As long as it takes: a keep is the Keystore's moment. The look-up after it gets its whole time.
            since = clockMs()
            return
        }
        val waitedEnough = n.typedUsable && clockMs() - at >= MAX_LOOK_UP_WAIT_MS
        if (holds(n) && !waitedEnough) return
        since = null
        start()
    }

    /** Forgets the press that waits: the app was paused, which ends a scan as well. */
    fun cancel() {
        since = null
    }

    private fun holds(n: Now) = n.finishing || (n.signedIn && !n.serverFound && n.lookingUp)

    companion object {
        /** Unity's StartWaitsForLookupSeconds: the longest Start waits for the look-up while a typed address can take the scan. */
        const val MAX_LOOK_UP_WAIT_MS = 10_000L
    }
}
