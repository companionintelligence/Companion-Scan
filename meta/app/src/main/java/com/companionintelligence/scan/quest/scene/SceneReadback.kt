package com.companionintelligence.scan.quest.scene

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One explicit tap per utterance. Read and stop run on the main thread.
 * Reject network and missing voices before giving the engine any scene text. */
internal class SceneReadback @JvmOverloads constructor(
    context: Context,
    // The isolated emulator test wraps Android's listener to inspect its fixed speech buffers.
    private val createEngine: (Context, TextToSpeech.OnInitListener) -> TextToSpeech = ::TextToSpeech,
    private val voiceWorker: Executor = selectors,
) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private var current: TextToSpeech? = null
    private var idle: TextToSpeech? = null
    private val idleTimeout = Runnable {
        cancelBinding()
        takeIdle()?.let(::release)
    }
    private class Binding {
        lateinit var engine: TextToSpeech
        var onBound: ((TextToSpeech?) -> Unit)? = null
    }
    private var binding: Binding? = null
    // The engine can accept a turn long before the UI sees onStart.
    // Only a successful queue may leave a reusable service after Stop.
    private var queued = false
    private var playing = false
    private var timer: Runnable? = null
    private var selectionDone: ((Boolean) -> Unit)? = null
    // Only the main thread advances this value. The worker reads it between
    // blocking service calls, including while a replacement is starting.
    @Volatile private var ticket = 0L
    val available by lazy {
        runCatching {
            app.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()
        }.getOrDefault(false)
    }

    /** When opening Ask, overlap just service startup with drafting and waiting.
     * No voice lookup, microphone, scene text, synthesis or retry until a Read tap. */
    fun prepareForRead() {
        if (timer != null || idle != null || binding != null || !available) return
        if (bindService() != null) main.postDelayed(idleTimeout, 30_000L)
    }

    private fun bindService(): Binding? {
        binding?.let { return it }
        val request = Binding()
        request.engine = runCatching {
            createEngine(app) { status ->
                main.post {
                    if (binding !== request) return@post
                    binding = null
                    val callback = request.onBound
                    request.onBound = null
                    val ready = if (status == TextToSpeech.SUCCESS) request.engine else {
                        runCatching { request.engine.shutdown() }
                        null
                    }
                    if (callback != null) callback(ready)
                    else if (ready != null) idle = ready
                    else main.removeCallbacks(idleTimeout)
                }
            }
        }.getOrNull() ?: return null
        binding = request
        return request
    }

    private fun cancelBinding() {
        val request = binding ?: return
        binding = null
        request.onBound = null
        release(request.engine)
    }

    /** Pause, account changes and leaving Ask must always release the service. */
    fun stop() {
        cancelBinding()
        takeIdle()?.let(::release)
        endTurn(false)
    }

    /** A local interruption may be followed immediately by another explicit Read tap. */
    fun interrupt() = endTurn(true)

    private fun takeIdle(): TextToSpeech? {
        main.removeCallbacks(idleTimeout)
        val engine = idle
        idle = null
        return engine
    }

    private fun endTurn(allowReuse: Boolean) {
        ticket++
        timer?.let(main::removeCallbacks)
        timer = null
        selectionDone = null
        // A read may join a text-free preparation. A canceled read must instead
        // discard its binding so no callback can inherit the previous answer.
        if (binding?.onBound != null) cancelBinding()
        val canReuse = queued && allowReuse
        queued = false
        playing = false
        val engine = current ?: return
        current = null
        // Retain only the service binding. Clear the listener (which can
        // capture the old panel) and never cache a voice or reply.
        val reusable = canReuse && runCatching {
            engine.stop() == TextToSpeech.SUCCESS &&
                engine.setOnUtteranceProgressListener(detached) == TextToSpeech.SUCCESS
        }.getOrDefault(false)
        if (reusable) {
            idle = engine
            main.postDelayed(idleTimeout, 30_000L)
        } else release(engine)
    }

    private fun release(engine: TextToSpeech) {
        runCatching { engine.stop() }
        runCatching { engine.shutdown() }
    }

    // Android voice enumeration and setVoice can block on the service. The worker
    // owns this engine until handoff. Stop must not contend for that engine's lock
    // or remove the handoff message that will release it. No answer goes to the worker.
    private fun select(engine: TextToSpeech, turn: Long, deadline: Long) {
        current = null
        try {
            voiceWorker.execute {
                // A binder call already in progress can finish. Avoid starting
                // another one for an abandoned turn on the same TTS service.
                fun active() = turn == ticket && SystemClock.uptimeMillis() < deadline
                val selected = runCatching {
                    if (!active()) return@runCatching false
                    // getVoice itself enumerates voices on Android. If the configured
                    // voice is already local English we can skip the full list + reset.
                    if (engine.voice?.let(::usable) == true) return@runCatching true
                    if (!active()) return@runCatching false
                    val local = offlineVoice(engine.voices.orEmpty()) ?: return@runCatching false
                    if (!active() || engine.setVoice(local) != TextToSpeech.SUCCESS) return@runCatching false
                    active() && engine.voice == local
                }.getOrDefault(false)
                main.post { selectionFinished(engine, turn, selected) }
            }
        } catch (_: RejectedExecutionException) {
            selectionFinished(engine, turn, false)
        }
    }

    private fun selectionFinished(engine: TextToSpeech, turn: Long, selected: Boolean) {
        if (turn != ticket) return release(engine)
        current = engine
        val done = selectionDone
        selectionDone = null
        done?.invoke(selected)
    }

    fun read(answer: String, onStarted: () -> Unit = {}, done: (Boolean) -> Unit) {
        if (!available || answer.isBlank()) {
            stop()
            return done(false)
        }
        val bound = takeIdle()
        endTurn(false)
        val turn = ticket
        fun finish(ok: Boolean) {
            if (turn != ticket) return
            endTurn(ok)
            done(ok)
        }
        val timeout = Runnable { finish(false) }
        timer = timeout
        // Cold XR engines divide setup time differently. Binding, voice selection
        // and queueing share one budget that only playback can replace.
        val deadline = SystemClock.uptimeMillis() + 45_000L
        main.postAtTime(timeout, deadline)
        fun prepare(engine: TextToSpeech) {
            selectionDone = ready@{ selected ->
                if (!selected || SystemClock.uptimeMillis() >= deadline) return@ready finish(false)
                // Keep the final ticket check and speak on the same main
                // turn. A canceled answer can never start on the worker.
                queued = speak(engine, answer, turn, ::finish) {
                    if (!playing) {
                        // The main thread can be stalled with both Start and
                        // the timeout queued. Do not let a stale Start win.
                        if (SystemClock.uptimeMillis() >= deadline) return@speak finish(false)
                        playing = true
                        main.removeCallbacks(timeout)
                        main.postDelayed(timeout, 240_000L)
                        onStarted()
                    }
                }
                if (!queued) finish(false)
            }
            select(engine, turn, deadline)
        }
        if (bound != null) return prepare(bound)
        fun bind(retry: Boolean) {
            if (turn != ticket) return
            if (SystemClock.uptimeMillis() >= deadline) return finish(false)
            val request = bindService() ?: return finish(false)
            request.onBound = ready@{ engine ->
                if (engine != null) {
                    current = engine
                    if (SystemClock.uptimeMillis() >= deadline) return@ready finish(false)
                    prepare(engine)
                } else if (retry) {
                    // Retry a failed init once, before any text reaches an engine.
                    main.post { bind(retry = false) }
                } else finish(false)
            }
        }
        bind(retry = true)
    }

    private fun speak(
        engine: TextToSpeech, answer: String, turn: Long, finish: (Boolean) -> Unit, started: () -> Unit,
    ): Boolean = runCatching {
        // A reused engine can deliver callbacks for the previous utterance
        // through its new listener. Filter the Android ID as well as the turn.
        val utterance = turn.toString()
        val listener = object : UtteranceProgressListener() {
            private fun dispatch(id: String?, action: () -> Unit) {
                if (id == utterance) main.post { if (turn == ticket) action() }
            }
            override fun onStart(id: String?) = dispatch(id, started)
            override fun onDone(id: String?) = dispatch(id) { finish(true) }
            override fun onStop(id: String?, interrupted: Boolean) = dispatch(id) { finish(false) }
            @Deprecated("Android fallback")
            override fun onError(id: String?) = dispatch(id) { finish(false) }
            override fun onError(id: String?, code: Int) = dispatch(id) { finish(false) }
        }
        if (engine.setOnUtteranceProgressListener(listener) != TextToSpeech.SUCCESS) return@runCatching false
        engine.speak(answer.replace('<', ' ').replace('>', ' '), TextToSpeech.QUEUE_FLUSH,
            null, utterance) == TextToSpeech.SUCCESS
    }.getOrDefault(false)

    companion object {
        // Leave one slot for a replacement while a canceled engine is still
        // returning. Never build up a queue of abandoned requests.
        private val selectors = ThreadPoolExecutor(
            0, 2, 10L, TimeUnit.SECONDS, SynchronousQueue(),
            { task -> Thread(task, "ScanVoiceSelection").apply { isDaemon = true } },
        )

        private val detached = object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) {}
            @Deprecated("Android fallback")
            override fun onError(id: String?) {}
        }

        private fun usable(voice: Voice) = !voice.isNetworkConnectionRequired &&
            TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features.orEmpty() &&
            voice.locale.language == Locale.ENGLISH.language

        internal fun offlineVoice(voices: Collection<Voice>): Voice? =
            voices.filter(::usable).maxByOrNull { if (it.locale == Locale.getDefault()) 1 else 0 }
    }
}
