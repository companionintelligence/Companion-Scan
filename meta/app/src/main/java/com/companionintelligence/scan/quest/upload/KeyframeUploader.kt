package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.scene.ApprovedRoom
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.HttpUrl
import java.io.Closeable
import java.io.File
import java.util.concurrent.FutureTask
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Sends one capture's keyframes on a thread of its own: opens a session, posts JPEG keyframes in order, then
 * finalizes. Modelled on the web client's KeyframeStreamer (src/capture/keyframes.ts):
 *
 * - a bounded queue: a keyframe offered while [maxQueuedFrames] are waiting is skipped, not buffered;
 * - one request in flight, retried with exponential backoff, and a pause after a frame fails every attempt;
 * - a 4xx is final (a same-index retry would be safe, the server overwrites, but a 4xx will not change);
 *   408 and 429 are retried like a 5xx (ScanServerClient.classify says why);
 * - a 413 skips that frame and the capture goes on. Only a session over its byte budget, which a 413 whose `maxBytes`
 *   the frame is well under says, or [TOO_LARGE_IN_A_ROW] 413s in a row, stop the offers; the session is still finalized;
 * - a walk that is also kept on the headset (below) is saved without the frames the server refused for good (TOO_LARGE,
 *   REJECTED), if it has at least one other. If it has none, they stay here. [TOO_LARGE_IN_A_ROW] such refusals in a row
 *   while walking hold the rest for Retry save, which tries every frame once more and leaves out what is refused again;
 * - a frame belongs to the capture it was taken in and is never sent to a later one;
 * - [withdraw] ends a capture at once, sent or not: its queued frames are dropped, it is not finalized, a frame or a
 *   finalize on its way is cancelled and not tried again, and the session it opened is handed to [onWithdrawn] to be
 *   deleted, also when the session is still being opened (it is handed over the moment it exists). The open itself is not
 *   cancelled, as Unity's CancelUploads leaves it: a session the server made would then never be known, nor deleted;
 * - [forget] ends the last capture's hold on its session when a scan that sends nothing starts, so Withdraw only ever
 *   reaches what the current or last scan sent, as Unity's BeginRecording clears its last session for every scan.
 *
 * The numbers are the web client's (src/capture/keyframes.ts): three frames queued, three attempts, a 10 s pause after
 * a frame that failed every attempt (OFFLINE_RETRY_MS) and a 5 s drain when the capture stops. The headset gives no reason
 * to differ: it uploads over the same Wi-Fi, to the same routes.
 *
 * Signed-in captures on the headset checkpoint accepted frames before returning from offer on the camera
 * processing thread. An unconfirmed frame holds the rest of that session for an explicit retry, including
 * after process death. Status polling and rendering never encode images, serialize a room or run HTTP.
 */
class KeyframeUploader(
    /** App-private storage only. Injected by ImmersiveActivity, never a user-selected export folder. */
    private val recoveryDir: (() -> File)? = null,
    /** The web's `maxQueue`. */
    private val maxQueuedFrames: Int = 3,
    /** The web's `UPLOAD_RETRIES`: one try and two retries. */
    private val maxAttempts: Int = 3,
    private val baseBackoffMs: Long = 500,
    private val maxBackoffMs: Long = 8_000,
    /** The web's `OFFLINE_RETRY_MS`. */
    private val pauseAfterFailureMs: Long = 10_000,
    /** The web's bounded drain in `stop()`. */
    private val drainTimeoutMs: Long = 5_000,
    private val sleeper: (Long) -> Unit = { Thread.sleep(it) },
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val log: (String) -> Unit = {},
    /**
     * For a job that threw: the app logs it with Log.w and the throwable, which is only its class and stack ([Redacted]),
     * never its message.
     */
    private val warn: (String, Throwable) -> Unit = { message, e -> log("$message (${e.javaClass.simpleName})") },
) : Closeable {

    enum class State { IDLE, OPENING, ACTIVE, FINALIZING, FINISHED, FAILED, WITHDRAWN }

    data class Status(
        val state: State,
        val sessionId: String?,
        val sent: Int,
        val queued: Int,
        val skipped: Int,
        val failed: Int,
        val lastError: String?,
        val signInRequired: Boolean,
        val finalized: Boolean,
        /** A withdrawn capture's session is still being opened: it is deleted as soon as it exists. */
        val withdrawOpening: Boolean = false,
        /** The server the capture sends to (or sent to), from [start] until [forget]; null with no capture. */
        val server: HttpUrl? = null,
        val room: RoomResult? = null,
        val canRetrySave: Boolean = false,
        val holdingPhotos: Boolean = false,
        val storageBlocked: Boolean = false,
        val cleanupFailed: Boolean = false,
        /** The server no longer has the walk that is still kept here: deleted there, perhaps on purpose. */
        val sessionGone: Boolean = false,
        /** The scan is at the server's size limit: no more photos are taken or sent. Stop saves what the server has. */
        val scanFull: Boolean = false,
    ) {
        /** The same save can never work again. The [queued] photos can still become a new scan, if the person says so. */
        val canSaveAsNew get() = canRetrySave && sessionGone && queued > 0
    }

    /** What [withdraw] found to delete. */
    enum class Withdrawn {
        /** No session was opened for the capture, so nothing of it reached the server; or there was no capture. */
        NOTHING_SENT,

        /** Its session was handed to [onWithdrawn] to be deleted. */
        DELETING,

        /** Its session is still being opened: [onWithdrawn] gets it as soon as the server answers. */
        OPENING,
    }

    /**
     * Gets each session a withdrawal must delete, with the client of the server it is on; a null id when a withdrawn
     * capture's session turned out never to be opened. Called on the caller's thread or the uploader's. Set it once, first.
     */
    @Volatile
    var onWithdrawn: ((client: ScanServerClient, sessionId: String?) -> Unit)? = null

    private sealed interface Job {
        val generation: Int
    }

    private data class Open(override val generation: Int, val client: ScanServerClient) : Job
    private data class Recover(
        override val generation: Int, val target: ScanServerClient, val saved: PendingWalk, val asNew: Boolean,
    ) : Job
    private class Frame(
        override val generation: Int, val index: Int, val jpeg: ByteArray?, val onAcknowledged: (() -> Unit)?,
        val saved: PendingWalk? = null,
    ) : Job {
        // Guarded by lock. Null after completion means the reservation was dropped.
        var pending = true
        var meta: String? = null
    }
    private data class Finalize(
        override val generation: Int, val room: ApprovedRoom?, val notice: String?, val destination: JoinedRoom?,
        val seal: FutureTask<JsonObject>? = null, val recoveredPlan: JsonObject? = null,
    ) : Job
    private object Stop : Job {
        override val generation = -1
    }

    private val jobs = LinkedBlockingQueue<Job>()
    private val lock = Object()

    // Everything below is guarded by `lock`.
    private var generation = 0
    private var journal: PendingWalk? = null
    private var held = false
    private var recovering = false
    private var stopRequested = false
    private var storageBlocked = false
    private var cleanupFailed = false
    private var sessionGone = false
    private var writing = 0
    private var grant: String? = null
    private var state = State.IDLE
    private var client: ScanServerClient? = null
    private var sessionId: String? = null
    private var nextIndex = 0
    private var queuedFrames = 0
    private var sent = 0
    private var skipped = 0
    private var failed = 0
    private var lastError: String? = null
    private var signInRequired = false
    private var finalized = false
    private var roomResult: RoomResult? = null
    private var frameEpoch: Int? = null
    private var sessionFull = false
    /** The server said the session is over its budget. [sessionFull] alone can also be a full disk on the headset. */
    private var serverFull = false
    private var tooLargeInARow = 0
    /** The journal's frames after the last confirmed one that the server refused for good. */
    private val refused = ArrayList<Int>()
    private var pausedUntilMs = 0L
    private var drainDeadlineMs = Long.MAX_VALUE
    private var drainDeadlineNs = 0L
    private var closed = false
    /** The captures withdrawn while their session was being opened, by generation: their late session is deleted. */
    private val withdrawnOpening = HashSet<Int>()
    /** True only for an open that will report back, including the open on a manual retry. */
    private var openingGeneration: Int? = null
    /** The frames and finalizes on their way, with the generation each was sent for: [withdraw] cancels them. */
    private val inFlight = HashMap<Call, Int>()

    private val worker = Thread(::runLoop, "keyframe-uploader").apply {
        isDaemon = true
        start()
    }

    /**
     * Withdraws the latest capture: nothing more of it is sent (its queued frames are dropped and it is not finalized), and
     * the session it opened goes to [onWithdrawn] to be deleted: at once when it is known, or, while it is still being
     * opened, as soon as the server answers. A finished or failed capture whose session exists is withdrawn too: Withdraw
     * deletes what this headset sent. Returns what there was to delete.
     */
    fun withdraw(): Withdrawn {
        val handOver: Pair<ScanServerClient, String>?
        val retiring: PendingWalk?
        val opening: Boolean
        val cancel: List<Call>
        synchronized(lock) {
            if (state == State.IDLE || state == State.WITHDRAWN) return Withdrawn.NOTHING_SENT
            val id = sessionId
            val target = client
            // Still being opened: OPENING, or FINALIZING when the capture was stopped before the server answered.
            opening = id == null && openingGeneration == generation
            if (opening) withdrawnOpening += generation
            // A new generation: this capture's queued frames and its finalize are dropped when the worker reaches them, and
            // a retry of one under way is not sent (withRetries).
            generation++
            state = State.WITHDRAWN
            retiring = journal
            journal = null
            lock.notifyAll()
            roomResult = null
            sessionId = null
            queuedFrames = 0
            finalized = false
            lastError = null
            signInRequired = false
            sessionFull = false
            // Every frame or finalize on its way was this capture's.
            cancel = inFlight.keys.toList()
            handOver = if (id != null && target != null) target to id else null
        }
        // Stops sending at once: a frame or a finalize on its way is cancelled, not left to finish.
        cancel.forEach { it.cancel() }
        // Queue the known remote deletion before retiring its only local record. Consent has
        // already been revoked, so an interrupted cleanup cannot re-enable this upload.
        if (handOver != null) handOver(handOver.first, handOver.second)
        if (retiring != null) {
            try {
                retiring.retire()
            } catch (_: Exception) {
                synchronized(lock) { cleanupFailed = true }
                retiring.release()
            }
        }
        return when {
            handOver != null -> Withdrawn.DELETING
            opening -> Withdrawn.OPENING
            else -> Withdrawn.NOTHING_SENT
        }
    }

    /** Begins a new capture against [client]. Refused (false) while a capture is still open or finalizing. */
    fun start(client: ScanServerClient): Boolean = start(client, null, null)

    internal fun start(client: ScanServerClient, grantId: String?, destination: JoinedRoom?): Boolean = synchronized(lock) {
        if (closed || busyLocked()) return false
        val owner = client.sentAs
        check(owner?.guest == null || recoveryDir != null)
        val saved = if (recoveryDir != null && owner != null && owner.recoverable) {
            if (grantId == null || owner.server != client.baseUrl.toString()) return false
            PendingWalk.acquire(recoveryDir.invoke(), owner, grantId, client.plan(null, destination, "Interrupted before Stop. Photos only."))
        } else null
        resetLocked()
        journal = saved
        grant = grantId
        state = State.OPENING
        this.client = client
        openingGeneration = generation
        jobs.add(Open(generation, client))
        true
    }

    /** Called once when the active identity changes. Never send data just because somebody signed in. */
    internal fun restore(target: ScanServerClient, grantId: String): Boolean = synchronized(lock) {
        val owner = target.sentAs ?: return false
        if (closed || busyLocked() || recoveryDir == null || !owner.recoverable || owner.server != target.baseUrl.toString()) return false
        if (journal != null && client?.sentAs == owner && grant == grantId) {
            if (state != State.FAILED) return false
            signInRequired = false
            return true
        }
        val saved = PendingWalk.acquire(recoveryDir.invoke(), owner, grantId) ?: return false
        resetLocked()
        client = target
        journal = saved
        grant = grantId
        sessionId = saved.session
        sent = saved.sent
        frameEpoch = saved.epoch
        stopRequested = true
        failLocked("Interrupted scan. Retry save or withdraw.", false)
        true
    }

    /** [asNew] is what the person was shown and pressed. A press on "Retry save" never makes a new scan of a deleted one. */
    internal fun retrySave(owner: SentAs, grantId: String, asNew: Boolean = false): Boolean = synchronized(lock) {
        val saved = journal ?: return false
        val target = client ?: return false
        if (closed || writing != 0 || state != State.FAILED || target.sentAs != owner || grant != grantId) return false
        if (asNew != (sessionGone && saved.pending > 0)) return false
        generation++
        state = State.FINALIZING
        recovering = true
        stopRequested = true
        held = false
        sessionGone = false
        sessionFull = false
        signInRequired = false
        failed = 0
        queuedFrames = 0
        lastError = null
        jobs.add(Recover(generation, target, saved, asNew))
        true
    }

    /**
     * Forgets the last capture: a scan that sends nothing (a local dataset alone) is starting, so Withdraw must not reach
     * back to the session an earlier scan sent. Unity's BeginRecording clears its last session for every scan, local or
     * not. Refused (false) while a capture is still open or finalizing, as [start] is. A withdrawn capture whose session is
     * still being opened is still handed over when it opens.
     */
    fun forget(): Boolean = synchronized(lock) {
        if (busyLocked()) return false
        resetLocked()
        state = State.IDLE
        client = null
        true
    }

    /** True while a capture is open or finalizing: [start] and [forget] would refuse. */
    fun busy(): Boolean = synchronized(lock) { busyLocked() }

    private fun busyLocked() = state == State.OPENING || state == State.ACTIVE || state == State.FINALIZING

    /** A new generation with nothing sent: the jobs still queued for the last capture are dropped. Guarded by lock. */
    private fun resetLocked() {
        journal?.release()
        journal = null
        grant = null
        held = false
        recovering = false
        stopRequested = false
        storageBlocked = false
        cleanupFailed = false
        sessionGone = false
        writing = 0
        generation++
        sessionId = null
        nextIndex = 0
        roomResult = null
        frameEpoch = null
        queuedFrames = 0
        sent = 0
        skipped = 0
        failed = 0
        lastError = null
        signInRequired = false
        finalized = false
        sessionFull = false
        serverFull = false
        tooLargeInARow = 0
        refused.clear()
        pausedUntilMs = 0
        drainDeadlineMs = Long.MAX_VALUE
    }

    /** True when a keyframe offered now would be accepted. Cheap; the camera thread asks before copying a frame. */
    fun hasRoom(): Boolean = synchronized(lock) { acceptingLocked() && (journal != null || queuedFrames < maxQueuedFrames) }

    /**
     * Queues a keyframe. [buildMeta] gets the index the frame will be sent under (0, 1, 2 … in offer order) and
     * returns the meta JSON. Returns false, counting the frame as skipped, when it cannot be queued.
     */
    fun offer(jpeg: ByteArray, buildMeta: (index: Int) -> String): Boolean = offer(jpeg, null, buildMeta)

    /** Called once on the uploader thread, outside the lock, after a matching server receipt. */
    fun offer(jpeg: ByteArray, onAcknowledged: (() -> Unit)?, buildMeta: (index: Int) -> String): Boolean {
        val frame = synchronized(lock) {
            if (!acceptingLocked() || (journal == null && queuedFrames >= maxQueuedFrames)) {
                if (state == State.OPENING || state == State.ACTIVE) skipped++
                return false
            }
            if (nextIndex > KeyframeMeta.MAX_INDEX) {
                skipped++
                lastError = "Keyframe limit reached (${KeyframeMeta.MAX_INDEX + 1} per session, server/main.ts)"
                return false
            }
            // Queue the reservation before releasing the lock so Stop cannot pass it.
            queuedFrames++
            // Keep the online fast path bounded. Further jobs retain an index, not image bytes.
            val buffered = jpeg.takeIf { queuedFrames <= maxQueuedFrames && !held }
            Frame(generation, nextIndex++, buffered, onAcknowledged, journal).also { jobs.add(it) }
        }
        var meta: String? = null
        var accepted = false
        var storageError = false
        var committing = false
        try {
            val text = buildMeta(frame.index)
            try {
                if (frame.saved != null) {
                    synchronized(lock) {
                        // A drain timeout can cancel this reservation while metadata is still being built.
                        if (!frame.pending || frame.generation != generation) return false
                        committing = true
                        writing++
                    }
                    frame.saved.put(frame.index, jpeg, text)
                }
                meta = text
            } catch (_: Exception) {
                storageError = true
            }
        } catch (_: IllegalArgumentException) {
            // Release the reservation without displaying possibly sensitive metadata.
        } finally {
            synchronized(lock) {
                if (frame.generation == generation && committing) writing--
                if (frame.generation == generation && frame.pending) {
                    frame.pending = false
                    frame.meta = if (frame.jpeg == null && meta != null) "" else meta
                    accepted = meta != null
                    if (!accepted) {
                        // Do not leave an uncounted JPEG behind a slow upload.
                        jobs.remove(frame)
                        queuedFrames--
                        failed++
                        if (storageError) {
                            sessionFull = true
                            storageBlocked = true
                        }
                        lastError = if (storageError) "Photo not saved. Check headset storage."
                            else "Keyframe ${frame.index} not sent: invalid metadata"
                    }
                    lock.notifyAll()
                }
            }
        }
        return accepted
    }

    /** Ends the capture: frames already queued are sent (within [drainTimeoutMs]), then the session is finalized. */
    fun finish() = finish(null)

    internal fun finish(room: ApprovedRoom?, notice: String? = null, destination: JoinedRoom? = null) {
        synchronized(lock) {
            if (stopRequested || (state != State.OPENING && state != State.ACTIVE && !(state == State.FAILED && journal != null))) return
            stopRequested = true
            val save = journal?.let { saved ->
                val target = client!!
                // Preserve the exact reviewed geometry even while a network request is blocked.
                FutureTask {
                    val plan = target.plan(room, destination, notice)
                    // A sign-out can clear the live join. It must never redirect a saved walk to the default Place.
                    val frozen = if (destination != null) plan else JsonObject(plan + ("filing" to saved.initialPlan.getValue("filing")))
                    check(frozen["filing"] == saved.initialPlan["filing"])
                    saved.seal(frozen)
                    frozen
                }.also { task -> Thread(task, "quest-finish-record").apply { isDaemon = true; start() } }
            }
            state = State.FINALIZING
            drainDeadlineMs = clockMs() + drainTimeoutMs
            drainDeadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(drainTimeoutMs)
            jobs.add(Finalize(generation, room, notice, destination, save))
            lock.notifyAll()
        }
    }

    /** An optional live question is confined to the active upload's original consent. */
    internal fun questionOwner() = synchronized(lock) {
        if (state == State.ACTIVE) client?.sentAs?.takeIf { it.signedIn() } else null
    }

    /** Where the walk's photos go now, signed in or not: a pinched object's picture goes only there. */
    internal fun walkOwner(): SentAs? = synchronized(lock) { if (state == State.ACTIVE) client?.sentAs else null }

    fun status(): Status = synchronized(lock) {
        Status(
            state, sessionId, sent, maxOf(queuedFrames, journal?.pending ?: 0), skipped, failed, lastError, signInRequired, finalized, withdrawnOpening.isNotEmpty(),
            client?.baseUrl, roomResult, state == State.FAILED && journal != null && writing == 0,
            journal != null && held, storageBlocked, cleanupFailed, journal != null && sessionGone, serverFull,
        )
    }

    /**
     * Stops the worker once the jobs already queued are done, so a finalize queued by [finish] is still sent (the app
     * finishes a running capture when it is paused, before it is closed). A withdrawn capture's call still on its way is
     * cancelled. The worker is a daemon thread and does not keep the process alive.
     */
    override fun close() {
        val stale = synchronized(lock) {
            closed = true
            lock.notifyAll()
            inFlight.filterValues { it != generation }.keys.toList()
        }
        stale.forEach { it.cancel() }
        jobs.add(Stop)
    }

    private fun acceptingLocked(): Boolean =
        !closed && (state == State.OPENING || state == State.ACTIVE) && !sessionFull &&
            (journal != null || clockMs() >= pausedUntilMs)

    private fun runLoop() {
        try {
            while (true) {
                val job = jobs.take()
                if (job is Stop) return
                try {
                    when (job) {
                        is Open -> handleOpen(job)
                        is Recover -> recover(job)
                        is Frame -> handleFrame(job)
                        is Finalize -> handleFinalize(job)
                        is Stop -> Unit
                    }
                } catch (e: Exception) {
                    // One job's failure must not end the worker, nor take the process with it, nor leave its capture
                    // waiting for an answer that never comes.
                    settleThrown(job, e)
                }
            }
        } catch (_: InterruptedException) {
            // The thread was interrupted: nothing more is sent.
        } finally {
            synchronized(lock) { journal?.release() }
        }
    }

    private fun isCurrent(generation: Int): Boolean = synchronized(lock) { generation == this.generation }

    /** Hands a withdrawn capture's session (or null: none was opened) to [onWithdrawn], whose failure is only logged. */
    private fun handOver(client: ScanServerClient, sessionId: String?) {
        try {
            onWithdrawn?.invoke(client, sessionId)
        } catch (e: RuntimeException) {
            warn("a withdrawn session could not be handed over", Redacted(e))
        }
    }

    /**
     * A job threw instead of coming to a result: OkHttp's header check refusing a token with a control character in it
     * (an IllegalArgumentException from SessionBearer), say, which ScanServerClient does not catch as it does an
     * IOException. Settled under the lock as a failed call would be, so nothing waits for an answer that never comes: an
     * open or a finalize of the current capture fails it, saying the exception's class (the badge leaves CONNECTING or
     * SAVING); the open of a capture withdrawn meanwhile leaves [withdrawnOpening] and is handed over with no session (the
     * badge leaves WITHDRAWING); a frame of the current capture counts as failed; a job of an earlier capture is dropped.
     * The exception's message goes nowhere, the panel and the log included: OkHttp's header check quotes the header it
     * refused, token and all.
     */
    private fun settleThrown(job: Job, e: Exception) {
        warn("a ${job.javaClass.simpleName.lowercase()} job threw; the uploader goes on", Redacted(e))
        val why = "(${e.javaClass.simpleName})"
        val withdrawn = synchronized(lock) {
            if (job is Open && job.generation == openingGeneration) openingGeneration = null
            when (job) {
                is Recover -> if (job.generation == generation) failLocked("Check headset storage. Retry save.", false)
                is Open -> when {
                    withdrawnOpening.remove(job.generation) -> return@synchronized job.client
                    job.generation == generation -> failLocked("Could not open a session $why", false)
                    else -> Unit
                }
                is Finalize -> if (job.generation == generation && state == State.FINALIZING) failLocked("Finalize failed $why", false)
                is Frame -> if (job.generation == generation) {
                    if (journal != null) held = true
                    failed++
                    lastError = "Keyframe ${job.index} not sent $why"
                }
                is Stop -> Unit
            }
            null
        }
        // After the lock, as handleOpen hands one over.
        if (withdrawn != null) handOver(withdrawn, null)
    }

    private fun handleOpen(job: Open) {
        // Before the call, in one step: withdrawn already (none is opened, so there is nothing to delete), or still this
        // capture's. A withdraw from here on finds the capture opening and leaves its generation in withdrawnOpening.
        val withdrawnFirst = synchronized(lock) {
            when {
                withdrawnOpening.remove(job.generation) -> true
                job.generation != generation -> return
                else -> false
            }
        }
        if (withdrawnFirst) {
            handOver(job.client, null)
            return
        }
        // Not cancelled on withdraw (see the class comment), but not tried again once withdrawn.
        val result = withRetries(job.generation) { _ -> job.client.openSession() }
        // After it, in one step: withdrawn meanwhile (the session goes to be deleted the moment it exists), or kept.
        synchronized(lock) {
            if (job.generation == openingGeneration) openingGeneration = null
            if (!withdrawnOpening.remove(job.generation)) {
                if (job.generation != generation) return
                when (result) {
                    is CallResult.Ok -> {
                        sessionId = result.value
                        journal?.opened(result.value)
                        if (state == State.OPENING) state = State.ACTIVE
                    }
                    is CallResult.Fail -> failLocked(result.reason, result.kind == FailKind.SIGN_IN_REQUIRED)
                    is CallResult.Retry -> {
                        if (journal != null && state == State.OPENING) {
                            // The user can finish walking offline. A Retry save will open the session.
                            held = true
                            state = State.ACTIVE
                            lastError = "Offline. Photos kept on this headset."
                        } else failLocked("Could not open a session: ${result.reason}", false)
                    }
                }
                return
            }
        }
        handOver(job.client, (result as? CallResult.Ok)?.value)
    }

    private fun handleFrame(job: Frame) {
        // Only the uploader thread waits. Stop wakes it and all reservations
        // share one deadline, including a Stop immediately followed by close().
        val bufferedMeta = synchronized(lock) {
            while (job.generation == generation && job.pending) {
                if (state == State.FINALIZING) {
                    val remaining = drainDeadlineNs - System.nanoTime()
                    if (remaining <= 0 || clockMs() >= drainDeadlineMs) break
                    TimeUnit.NANOSECONDS.timedWait(lock, remaining)
                } else if (state == State.ACTIVE && !closed) {
                    lock.wait()
                } else break
            }
            if (job.generation != generation) return
            if (job.pending) {
                job.pending = false
                if (journal != null) held = true
                queuedFrames--
                failed++
                if (state == State.FINALIZING) lastError = "Stopped before every keyframe was ready"
            }
            if (held) {
                if (job.meta != null) queuedFrames--
                return
            }
            job.meta ?: return
        }
        val fromDisk = if (job.jpeg == null) job.saved!!.frame(job.index) else null
        val meta = fromDisk?.meta ?: bufferedMeta
        val jpeg = job.jpeg ?: fromDisk!!.jpeg
        // Check the actual outgoing metadata on the worker, outside the lock used by capture and rendering.
        val value = runCatching { (Json.parseToJsonElement(meta) as? JsonObject)?.get("epoch") }.getOrNull()
        val epoch = (value as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toIntOrNull()
        val (id, target) = synchronized(lock) {
            val current = job.generation == generation
            // A frame of an earlier capture was already left out of the count when that capture ended (start, withdraw).
            if (current) queuedFrames--
            val usable = current && (state == State.ACTIVE || state == State.FINALIZING) && !sessionFull && !held
            if (!usable || sessionId == null) {
                if (current) failed++
                return
            }
            if (!recovering && state == State.FINALIZING && (clockMs() > drainDeadlineMs || System.nanoTime() - drainDeadlineNs >= 0)) {
                failed++
                lastError = "Stopped before every keyframe was sent"
                return
            }
            // Retain only the epoch, even if the acknowledgement is lost. The server may still have this frame.
            frameEpoch = if (epoch != null && (frameEpoch == null || frameEpoch == epoch)) epoch else -1
            sessionId!! to client!!
        }
        val result = withRetries(job.generation) { watcher -> target.postKeyframe(id, job.index, jpeg, meta, watcher) }
        synchronized(lock) {
            if (job.generation != generation) return
            if (journal != null && result !is CallResult.Ok) {
                if (result is CallResult.Fail && (result.kind == FailKind.TOO_LARGE || result.kind == FailKind.REJECTED)) {
                    refused += job.index
                    if (!recovering && refused.size >= TOO_LARGE_IN_A_ROW) held = true
                } else held = true
            }
            if (!(result is CallResult.Fail && result.kind == FailKind.TOO_LARGE)) tooLargeInARow = 0
            when (result) {
                is CallResult.Ok -> {
                    journal?.confirm(job.index, frameEpoch!!, refused)
                    refused.clear()
                    sent++
                }
                is CallResult.Retry -> {
                    failed++
                    lastError = "Keyframe ${job.index} not sent: ${result.reason}"
                    pausedUntilMs = clockMs() + pauseAfterFailureMs
                }
                is CallResult.Fail -> {
                    failed++
                    lastError = result.reason
                    when (result.kind) {
                        FailKind.SIGN_IN_REQUIRED -> {
                            signInRequired = true
                            state = State.FAILED
                        }
                        // The rest of the walk is kept here, as in an outage. After Stop the person says what becomes of it.
                        FailKind.SESSION_GONE -> if (journal != null) sessionGone = true else state = State.FAILED
                        FailKind.NOT_FOUND -> state = State.FAILED
                        FailKind.TOO_LARGE -> {
                            tooLargeInARow++
                            // This frame is skipped. Only a full session stops the offers: nothing later would fit it.
                            if (sessionOverBudget(jpeg, meta, result.maxBytes)) serverFull = true
                            if (serverFull || (journal == null && tooLargeInARow >= TOO_LARGE_IN_A_ROW)) sessionFull = true
                        }
                        FailKind.REJECTED, FailKind.BAD_RESPONSE -> Unit
                    }
                }
            }
        }
        if (result is CallResult.Ok) {
            try {
                job.onAcknowledged?.invoke()
            } catch (e: RuntimeException) {
                // Advisory progress cannot turn a confirmed frame into a failed upload.
                warn("keyframe progress callback failed", Redacted(e))
            }
        }
    }

    /** Reopen only when no session ID was ever checkpointed. The first frame cannot leave before that checkpoint.
     * A walk that the server no longer has is given back that state, once the person chose a new scan for it. */
    private fun recover(job: Recover) {
        val saved = job.saved
        val indices = saved.indices()
        val plan = saved.plan()
        check(plan["filing"] == saved.initialPlan["filing"])
        if (job.asNew) saved.startOver()
        synchronized(lock) {
            if (job.generation != generation) return
            sessionId = saved.session
            sent = saved.sent
            frameEpoch = saved.epoch
            queuedFrames = indices.size
            failed = saved.refused
            refused.clear()
            serverFull = false
            if (sent == 0 && indices.isEmpty()) {
                failLocked("No recoverable frames. Withdraw to clear this scan.", false)
                return
            }
        }
        if (saved.session == null) {
            synchronized(lock) {
                if (job.generation != generation) return
                openingGeneration = generation
            }
            handleOpen(Open(job.generation, job.target))
        }
        for (index in indices) {
            if (synchronized(lock) { job.generation != generation || state != State.FINALIZING || held }) break
            val item = saved.frame(index)
            handleFrame(Frame(job.generation, index, item.jpeg, null, saved).apply { pending = false; meta = item.meta })
        }
        val notice = plan["notice"]?.jsonPrimitive?.content
        handleFinalize(Finalize(job.generation, null, notice, null, recoveredPlan = plan))
    }

    private fun handleFinalize(job: Finalize) {
        val plan = job.recoveredPlan ?: job.seal?.get()
        val epoch: Int?
        val (id, target, confirmed) = synchronized(lock) {
            if (job.generation != generation) return
            // Photos the server will not take do not block the save of those it has.
            if (state == State.FINALIZING && restRefused()) {
                epoch = frameEpoch
                return@synchronized Triple(sessionId!!, client!!, sent)
            }
            // An empty, failed open has no recoverable photos. It must not block the next walk.
            if (journal != null && sent == 0 && journal!!.pending == 0 && (sessionId == null || state == State.FAILED)) {
                journal!!.retire()
                journal = null
            }
            if (state != State.FINALIZING) return
            if (sessionGone) {
                failLocked("No longer on the server. Save as new or withdraw.", signInRequired)
                return
            }
            val id = sessionId
            if (journal != null && (held || writing != 0 || journal!!.indices().isNotEmpty())) {
                failLocked("Photos waiting. Retry save or withdraw.", signInRequired)
                return
            }
            if (id == null) {
                state = State.FAILED
                return
            }
            epoch = frameEpoch
            Triple(id, client!!, sent)
        }
        val result = withRetries(job.generation) { watcher ->
            if (plan != null) target.finishPlan(id, watcher, confirmed, epoch, plan)
            else target.finalizeCapture(id, watcher, confirmed, job.room, epoch, job.destination)
        }
        synchronized(lock) {
            if (job.generation != generation) return
            when (result) {
                is CallResult.Ok -> {
                    journal?.retire()
                    journal = null
                    val receipt = result.value
                    roomResult = when {
                        job.notice == null -> receipt
                        receipt == null -> RoomResult(0, job.notice)
                        else -> receipt.copy(message = receipt.message + " · " + job.notice, complete = false)
                    }
                    finalized = true
                    state = State.FINISHED
                }
                is CallResult.Fail -> {
                    lastError = "Finalize failed: ${result.reason}"
                    if (result.kind == FailKind.SIGN_IN_REQUIRED) signInRequired = true
                    if (result.kind == FailKind.SESSION_GONE) sessionGone = true
                    state = State.FAILED
                }
                is CallResult.Retry -> {
                    lastError = "Finalize failed: ${result.reason}"
                    state = State.FAILED
                }
            }
        }
    }

    /** True when the server has part of a walk and will not take what is left of it here. Guarded by lock. */
    private fun restRefused(): Boolean {
        val saved = journal ?: return false
        if (sent == 0 || held || writing != 0) return false
        val left = saved.indices().size
        return left > 0 && (serverFull || left == refused.size)
    }

    /** Guarded by lock. */
    private fun failLocked(reason: String, signIn: Boolean) {
        state = State.FAILED
        lastError = reason
        if (signIn) signInRequired = true
    }

    /**
     * True when the 413 is the session's byte budget (KEYFRAME_SESSION_MAX_BYTES) or its full keyframes.jsonl
     * (KEYFRAME_LOG_MAX_BYTES) and not this frame. The server names the limit it hit as `maxBytes`. The per-frame cap
     * (UPLOAD_MAX_FRAME_BYTES) counts the whole multipart body, so a body well under the limit named cannot have hit that
     * cap: the session is what refused it. No `maxBytes` says nothing, and the frame is only skipped.
     */
    private fun sessionOverBudget(jpeg: ByteArray, meta: String, maxBytes: Long?): Boolean =
        maxBytes != null && jpeg.size.toLong() + meta.length + MULTIPART_ALLOWANCE_BYTES < maxBytes

    /**
     * Runs [attempt] up to [maxAttempts] times while it says Retry, sleeping 0.5 s, 1 s, 2 s … (capped) between, for the
     * capture of [generation] only: once it is withdrawn, nothing more is sent, so its generation is checked before each
     * attempt and each sleep. Each attempt gets the watcher that keeps its call where [withdraw] can cancel it.
     */
    private fun <T> withRetries(generation: Int, attempt: (ScanServerClient.CallWatcher) -> CallResult<T>): CallResult<T> {
        val watcher = Watcher(generation)
        var n = 0
        while (true) {
            if (!isCurrent(generation)) return ENDED
            val result = attempt(watcher)
            n++
            if (result !is CallResult.Retry || n >= maxAttempts) return result
            if (!isCurrent(generation)) return ENDED
            sleeper(minOf(maxBackoffMs, baseBackoffMs shl (n - 1)))
        }
    }

    /** Keeps each call of the capture of [generation] in [inFlight] while it is on its way, or cancels it at once when that capture is over. */
    private inner class Watcher(private val generation: Int) : ScanServerClient.CallWatcher {
        override fun sending(call: Call) {
            val current = synchronized(lock) { (generation == this@KeyframeUploader.generation).also { if (it) inFlight[call] = generation } }
            if (!current) call.cancel()
        }

        override fun ended(call: Call) {
            synchronized(lock) { inFlight.remove(call) }
        }
    }

    companion object {
        /** More than the multipart envelope around a frame and its meta, so a body under this much slack is under the cap. */
        const val MULTIPART_ALLOWANCE_BYTES = 4_096L

        /** 413s in a row that end the offers even without a `maxBytes`: a server that refuses every frame is full. */
        const val TOO_LARGE_IN_A_ROW = 3

        /** What a call of a capture that has ended (withdrawn) comes to: never read, since its generation is checked after. */
        private val ENDED = CallResult.Fail("the capture was withdrawn", null, FailKind.REJECTED)
    }
}
