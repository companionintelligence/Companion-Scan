package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.concurrent.RejectedExecutionException
import kotlin.math.min

/** One delete a withdrawal asked a Scan server for that the server has not confirmed: asked again until it does. */
data class PendingDelete(
    /** The server's base address, the session's own: it is asked there and nowhere else. */
    val server: String,
    val sessionId: String,
    /** When consent was withdrawn, on the wall clock. */
    val savedAtMs: Long,
    /** The status of the last answer, which did not confirm it: 0 when none came; null until the server is first asked. */
    val lastStatus: Int? = null,
    /**
     * The server once answered this delete with something other than the route's own answer: a 200 without the `scans` it
     * deleted (a server from before withScans takes the frames and keeps every scan made from them), a 202 without them (the
     * frames' own route, waiting for a job), a plain 404, another 2xx or a redirect. Its later 404 then says only that the
     * session is gone, not that the scans made from it are ([DeleteVerdict.FRAMES_ONLY]).
     */
    val offRoute: Boolean = false,
    /** A local digest of the exact principal and server. Never include a credential. */
    val ownerKey: String? = null,
)

/** Where the deletes wait between launches: AppSettings, as JSON; the tests keep them in memory. */
interface WithdrawalStore {
    var pendingDeletes: List<PendingDelete>
}

/** What one answer to a withdrawal's delete means, as companion-unity's PendingWithdrawalStore.Verdict reads it, and stricter. */
enum class DeleteVerdict {
    /** The route deleted it (200), or it is not there (404): gone either way. Forgotten. */
    DONE,

    /**
     * 202: the server stops the jobs using the frames or the scan, hides them meanwhile, and deletes them after. Asked again.
     * One without the `scans` the route lists is the frames' own route, and is noted as [PendingDelete.offRoute].
     */
    ACCEPTED,

    /** No answer, 408, 409 (a session an upload is still made from), 429 or a 5xx. Asked again, with a growing wait. */
    TRY_AGAIN,

    /** 401 or 403: a sign-in is missing. Asked again at the next launch, or after a sign-in. */
    WAITING,

    /**
     * A 200 or 404 that is not the route's own answer, any other 2xx, or a redirect: a server from before the route (its
     * plain 404), one that ignores withScans (a 200 that leaves the models), or something on the way answering for it. It
     * confirms nothing, so the delete is kept and asked again at the next resume (a launch, a sign-in, a discovery), not
     * on a timer.
     */
    UNCONFIRMED,

    /** Any other 4xx: asking again cannot help. Forgotten, and said. */
    REFUSED,

    /**
     * The route's own 404 to a delete its server once answered off the route ([PendingDelete.offRoute]): the session and
     * its frames are gone, but nothing confirms the scans made from them are. A server from before withScans answered the
     * first delete 200 without them, deleting the frames and keeping the models, and now has no such session. Asking again
     * cannot help, so it is forgotten, and the panel says to delete the scans on the server: never that the model is deleted.
     */
    FRAMES_ONLY,
    ;

    companion object {
        /** From the status alone, as Unity's Verdict reads it. */
        fun of(status: Int): DeleteVerdict = when {
            status == 202 -> ACCEPTED
            status in 200..299 || status == 404 -> DONE
            status == 401 || status == 403 -> WAITING
            status == 0 || status == 408 || status == 409 || status == 429 || status >= 500 -> TRY_AGAIN
            else -> REFUSED
        }

        /**
         * From the whole answer: only the route's own 200 or 404 ([ScanServerClient.isRouteAnswer]) is DONE, and its 404 only
         * when the server never answered this delete off the route ([offRoute]): then it is FRAMES_ONLY.
         */
        fun of(answer: ScanServerClient.Deleted, offRoute: Boolean = false): DeleteVerdict {
            val byStatus = of(answer.status)
            return when {
                answer.status in 300..399 -> UNCONFIRMED
                byStatus == DONE && !(answer.routeAnswer && (answer.status == 200 || answer.status == 404)) -> UNCONFIRMED
                byStatus == DONE && answer.status == 404 && offRoute -> FRAMES_ONLY
                else -> byStatus
            }
        }
    }
}

/**
 * Withdraw on the panel: deletes what this headset sent for the scan, the meaning companion-unity's Scan package is
 * adopting. The capture stops sending first (KeyframeUploader.withdraw); then `DELETE /sessions/<id>?withScans=1` takes the
 * session's frames and every scan made from them (server/main.ts). Each delete is kept in [store] before it is sent and
 * until the server confirms it with the route's own 200 or 404, and asked again meanwhile, also after a restart, as
 * Unity's PendingWithdrawalStore does (review 2026-12-02, C-01): the consent promises the frames and the model are
 * deleted, and a withdrawal cut off by the network, a timeout or a job still running on the scan must not be forgotten.
 *
 * Retries while the app runs wait 0.5 s, 1 s, 2 s … up to [MAX_RETRY_MS], Unity's numbers, one chain of asks per delete
 * however often it is resumed. Each ask runs on [schedule]'s thread, never the main thread. The panel's message follows the
 * latest withdrawal only, and names its server; the deletes still waiting from earlier ones are listed on Details.
 */
class Withdrawals(
    private val store: WithdrawalStore,
    /** The client for a server's base address, or null when it is not usable any more. */
    private val clientFor: (server: String) -> ScanServerClient?,
    /**
     * Runs a task after a delay on a background thread (a scheduled executor in the app, by hand in the tests). It may
     * refuse once the app is closing (RejectedExecutionException): the delete is kept, and the next launch asks for it.
     */
    private val schedule: (delayMs: Long, task: () -> Unit) -> Unit,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val log: (String) -> Unit = {},
    /**
     * For an ask that threw: the app logs it with Log.w and the throwable, which is only its class and stack ([Redacted]),
     * never its message.
     */
    private val warn: (String, Throwable) -> Unit = { message, e -> log("$message (${e.javaClass.simpleName})") },
) {
    /** What the panel shows. */
    data class View(
        /** The latest withdrawal's first ask is under way. */
        val withdrawing: Boolean,
        /** The latest withdrawal's server, once its session is known: where its delete is asked. */
        val server: String?,
        /** The latest withdrawal's delete is kept, not confirmed yet. */
        val unconfirmed: Boolean,
        /** Every delete not confirmed yet, the latest withdrawal's among them, the one kept longest first. */
        val waiting: List<PendingDelete>,
        /** What the latest withdrawal came to. */
        val message: String?,
        /**
         * The deletes settled in this run whose server no longer has the session but never confirmed deleting the scans made
         * from it ([DeleteVerdict.FRAMES_ONLY]): the person deletes those on the server. Details lists them.
         */
        val framesOnly: List<PendingDelete> = emptyList(),
    ) {
        companion object {
            val NONE = View(withdrawing = false, server = null, unconfirmed = false, waiting = emptyList(), message = null)
        }
    }

    private val lock = Any()
    // Guarded by lock.
    /** The latest withdrawal's delete; null before one, or when it sent nothing. */
    private var current: String? = null
    private var currentServer: String? = null
    private var currentOwner: String? = null
    private var firstAsk: String? = null
    private var message: String? = null
    private val rounds = HashMap<String, Int>()
    /** The deletes with an ask scheduled or under way: one chain each. */
    private val queued = HashSet<String>()
    /** What [View.framesOnly] lists. */
    private val framesOnly = ArrayList<PendingDelete>()

    fun view(owner: SentAs?): View = synchronized(lock) {
        val caller by lazy { owner?.localKey() }
        fun visible(key: String?) = key != null && key == caller
        val waiting = store.pendingDeletes.filter { visible(it.ownerKey) }
        val show = currentOwner == null || visible(currentOwner)
        View(
            withdrawing = firstAsk != null,
            server = currentServer.takeIf { show && current != null },
            unconfirmed = current != null && waiting.any { key(it.server, it.sessionId) == current },
            waiting = waiting,
            message = message.takeIf { show },
            framesOnly = framesOnly.filter { visible(it.ownerKey) },
        )
    }

    /** Keeps the delete of [sessionId] on [server] (its base address), then asks for it at once. */
    fun withdraw(server: String, sessionId: String, ownerKey: String) {
        val key = key(server, sessionId)
        val ask = synchronized(lock) {
            // The same session withdrawn again keeps what its server answered off the route: that is about the server.
            val earlier = store.pendingDeletes.firstOrNull { it.server == server && it.sessionId == sessionId }
            val kept = store.pendingDeletes.filterNot { it.server == server && it.sessionId == sessionId } +
                PendingDelete(server, sessionId, clockMs(), offRoute = earlier?.offRoute == true, ownerKey = earlier?.ownerKey ?: ownerKey)
            if (kept.size > MAX_DELETES) log("withdrawal: ${kept.size - MAX_DELETES} older deletes are past the most kept, and dropped")
            store.pendingDeletes = kept.takeLast(MAX_DELETES)
            current = key
            currentServer = server
            currentOwner = earlier?.ownerKey ?: ownerKey
            firstAsk = key
            message = DELETING
            rounds[key] = 0
            // An ask of it already scheduled or under way finds the new record: no second chain.
            queued.add(key)
        }
        log("withdrawal: deleting session $sessionId on $server")
        if (ask) later(key, 0) { ask(server, sessionId) }
    }

    /**
     * Withdraw was pressed: what it comes to replaces what the last withdrawal came to. Called before the uploader is
     * withdrawn, so the session it hands over (at once, or once a session still being opened exists) is this withdrawal's.
     */
    fun begin() = synchronized(lock) {
        current = null
        currentServer = null
        currentOwner = null
        message = DELETING
    }

    /** A withdrawal that sent nothing: only says so. */
    fun nothingSent() = synchronized(lock) {
        current = null
        currentServer = null
        currentOwner = null
        message = NOTHING_SENT
    }

    /**
     * Asks again for every delete still waiting, once each, however often it is told to: at launch, after a sign-in, and
     * once the CI Portal's discovery has found the server its token goes to, when the deletes that waited for one may go
     * through.
     */
    fun resume() {
        for (d in store.pendingDeletes) {
            // Pre-upgrade records contain no proof of who requested deletion. Keep them private
            // and dormant. Never bind them to whoever happens to sign in after the upgrade.
            if (d.ownerKey == null) continue
            val key = key(d.server, d.sessionId)
            val fresh = synchronized(lock) { queued.add(key).also { if (it) rounds[key] = 0 } }
            if (fresh) later(key, 0) { ask(d.server, d.sessionId) }
        }
    }

    /**
     * One ask of the delete of [sessionId] on [server], then the next one scheduled when it is to be asked again. Whatever
     * throws in it is an ask with no answer: the delete is kept and asked again with the growing wait, and the first ask
     * ends, so the chain is never left queued with nothing scheduled (resume would then never start it again) nor the badge
     * at WITHDRAWING.
     */
    private fun ask(server: String, sessionId: String) {
        val key = key(server, sessionId)
        val wait = try {
            askOnce(server, sessionId, key)
        } catch (e: RuntimeException) {
            warn("withdrawal: asking for session $sessionId on $server failed; it is kept and asked again", Redacted(e))
            val first = synchronized(lock) { firstAsk == key }
            settled(key, words(DeleteVerdict.TRY_AGAIN, "the app failed while asking (${e.javaClass.simpleName})", first, server))
            synchronized(lock) {
                queued.add(key)
                val round = rounds[key] ?: 0
                rounds[key] = round + 1
                retryMs(round)
            }
        }
        if (wait != null) later(key, wait) { ask(server, sessionId) }
    }

    /** Asks once; returns the wait before the next ask, or null when the delete is not asked again on a timer. */
    private fun askOnce(server: String, sessionId: String, key: String): Long? {
        val kept = store.pendingDeletes.firstOrNull { it.server == server && it.sessionId == sessionId }
        if (kept == null) {
            synchronized(lock) { queued.remove(key) }
            settled(key, null)
            return null
        }
        val deleted = send(server, sessionId, kept.ownerKey)
        val verdict = DeleteVerdict.of(deleted, offRoute = kept.offRoute)
        val again = verdict == DeleteVerdict.TRY_AGAIN || verdict == DeleteVerdict.ACCEPTED
        val wait = synchronized(lock) {
            val all = store.pendingDeletes
            val mine = all.firstOrNull { it.server == server && it.sessionId == sessionId }
            store.pendingDeletes = when (verdict) {
                DeleteVerdict.DONE, DeleteVerdict.REFUSED, DeleteVerdict.FRAMES_ONLY -> all.filterNot { it.server == server && it.sessionId == sessionId }
                else -> all.map {
                    if (it.server != server || it.sessionId != sessionId) it
                    else it.copy(lastStatus = deleted.status, offRoute = it.offRoute || offRoute(verdict, deleted))
                }
            }
            if (verdict == DeleteVerdict.FRAMES_ONLY && mine != null) {
                framesOnly.removeAll { it.server == server && it.sessionId == sessionId }
                framesOnly += mine
            }
            if (again) {
                // Still queued: a resume meanwhile starts no second chain.
                val round = rounds[key] ?: 0
                rounds[key] = round + 1
                retryMs(round)
            } else {
                queued.remove(key)
                null
            }
        }
        log("withdrawal: session $sessionId on $server: ${deleted.detail} ($verdict)")
        settled(key, words(verdict, deleted.detail, first = synchronized(lock) { firstAsk == key }, server = server))
        return wait
    }

    /**
     * True when [deleted] is an answer, but not the route's own: a 200, 404 or redirect that confirms nothing (UNCONFIRMED),
     * or a 202 without the `scans` the route lists, which waits for the frames and leaves the scans. No answer, a sign-in
     * asked for or a failure says nothing of which route answered.
     */
    private fun offRoute(verdict: DeleteVerdict, deleted: ScanServerClient.Deleted): Boolean =
        verdict == DeleteVerdict.UNCONFIRMED || (verdict == DeleteVerdict.ACCEPTED && !deleted.routeAnswer)

    /**
     * The DELETE, with whatever goes wrong on the way as no answer: a RuntimeException as well as an IOException (OkHttp's
     * header check refusing a token with a control character in it, say), so the delete is kept and asked again with the
     * growing wait, and the first ask ends (the badge leaves WITHDRAWING) instead of leaving its chain stuck.
     */
    private fun send(server: String, sessionId: String, key: String?): ScanServerClient.Deleted = try {
        val client = clientFor(server)
        when {
            client == null -> ScanServerClient.Deleted(0, "the server's address is not usable")
            key == null || client.sentAs?.localKey() != key ->
                ScanServerClient.Deleted(401, "Sign in to the original account to finish removing this scan")
            else -> client.deleteSession(sessionId)
        }
    } catch (e: RuntimeException) {
        warn("withdrawal: the delete of session $sessionId on $server could not be sent; it is kept and asked again", Redacted(e))
        ScanServerClient.Deleted(0, "the delete could not be sent (${e.javaClass.simpleName})")
    }

    /** Schedules an ask of [key]; when the app is closing and refuses it, the delete stays kept for the next launch. */
    private fun later(key: String, delayMs: Long, task: () -> Unit) {
        try {
            schedule(delayMs, task)
        } catch (e: RejectedExecutionException) {
            synchronized(lock) {
                queued.remove(key)
                if (firstAsk == key) firstAsk = null
            }
            log("withdrawal: not asked now, the app is closing (${e.javaClass.simpleName}); it is kept and asked at the next launch")
        }
    }

    /** An ask of [key] is over: the latest withdrawal's first ask ends, and its words are the panel's message. */
    private fun settled(key: String, words: String?) = synchronized(lock) {
        if (firstAsk == key) firstAsk = null
        if (words != null && key == current) message = words
    }

    companion object {
        const val DELETING = "Consent withdrawn: deleting this scan's frames and model on the server…"
        const val NOTHING_SENT = "Consent withdrawn: nothing had been sent."

        /** The longest wait between two asks while the app runs (Unity's PendingWithdrawalStore.MaxRetrySeconds). */
        const val MAX_RETRY_MS = 60_000L

        /** The most deletes kept; past it, the one kept longest is dropped (Unity's PendingWithdrawalStore.MaxDeletes). */
        const val MAX_DELETES = 64

        /** The wait before ask [round] + 1: the upload's doubling from half a second, at most [MAX_RETRY_MS]. */
        fun retryMs(round: Int): Long = min(MAX_RETRY_MS, 500L shl min(round, 16))

        private fun key(server: String, sessionId: String) = "$server $sessionId"

        /**
         * The deletes still waiting, a line per server in the order first kept, as Unity's PendingWithdrawalStore.Describe
         * words them; then those settled in this run with the frames only ([framesOnly]); null when there is neither. It never
         * says a scan is deleted: only the route's own answer does, and then the delete is no longer kept.
         */
        fun describe(waiting: List<PendingDelete>, framesOnly: List<PendingDelete> = emptyList()): String? {
            val lines = waiting.groupBy { it.server }.entries.map { (server, deletes) ->
                val what = if (deletes.size == 1) "a scan's frames and model" else "the frames and models of ${deletes.size} scans"
                "Withdrawal not confirmed yet on ${place(server)}: $what (${why(deletes)}). The app asks again until the server " +
                    "confirms, also after a restart."
            } + framesOnly.groupBy { it.server }.entries.map { (server, deletes) ->
                val what = if (deletes.size == 1) "a withdrawn scan's frames are" else "the frames of ${deletes.size} withdrawn scans are"
                "On ${place(server)}, $what deleted, but the server never confirmed deleting the scans made from them: it may be " +
                    "too old to. Delete them on the server."
            }
            return lines.takeIf { it.isNotEmpty() }?.joinToString("\n")
        }

        private fun why(deletes: List<PendingDelete>): String {
            if (deletes.any { it.lastStatus == 401 || it.lastStatus == 403 }) return "the server asks for a sign-in"
            if (deletes.any { it.lastStatus == 202 }) return "the server deletes them once the jobs using them have ended"
            val status = deletes.lastOrNull { it.lastStatus != null }?.lastStatus ?: return "not asked yet"
            return when {
                status == 0 -> "no answer from the server"
                status in 200..399 || status == 404 -> "the server's answer, HTTP $status, does not confirm it"
                else -> "the server answered HTTP $status"
            }
        }

        /** A server's base address as the panel names it: host, or host:port when the port is not the scheme's own. */
        fun place(server: String): String {
            val url = server.toHttpUrlOrNull() ?: return server
            return if (url.port == HttpUrl.defaultPort(url.scheme)) url.host else "${url.host}:${url.port}"
        }

        /**
         * What the panel says after an ask of the latest withdrawal, in the words of Unity's ScanCapture, naming the server.
         * Only the route's own 200 or 404 says deleted, and the model only when the server never answered the delete off the
         * route (FRAMES_ONLY).
         */
        private fun words(verdict: DeleteVerdict, detail: String, first: Boolean, server: String): String? {
            val at = "the server at ${place(server)}"
            return when (verdict) {
                DeleteVerdict.DONE ->
                    if (first) "Consent withdrawn: this scan's frames and model are deleted on $at."
                    else "Consent withdrawn: $at confirms now that this scan's frames and model are deleted."
                DeleteVerdict.ACCEPTED -> if (first) {
                    "Consent withdrawn: $at deletes this scan once the jobs using it have stopped. The app asks again until it confirms."
                } else {
                    null
                }
                DeleteVerdict.TRY_AGAIN -> if (first) {
                    "Consent withdrawn: nothing more is sent, but $at has not confirmed the delete yet, so the app asks again " +
                        "until it does, also after a restart. Last answer: $detail."
                } else {
                    null
                }
                DeleteVerdict.WAITING ->
                    "Consent withdrawn: nothing more is sent, but $at asks for sign-in before it deletes this scan. Sign in, " +
                        "and the app asks again."
                DeleteVerdict.UNCONFIRMED ->
                    "Consent withdrawn: nothing more is sent, but the answer from $at ($detail) does not confirm the delete. " +
                        "The server may be too old to delete scans, or something on the way answered for it. The app keeps " +
                        "the delete and asks again later, also after a restart."
                DeleteVerdict.REFUSED -> "Consent withdrawn, but $at refused to delete this scan ($detail)."
                DeleteVerdict.FRAMES_ONLY ->
                    "Consent withdrawn: this scan's frames are deleted on $at, but it never confirmed that the scans made from " +
                        "them are: it may be too old to delete them. Delete them on the server."
            }
        }
    }
}
