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
    private val idleTimeout = Runnable { takeIdle()?.let(::release) }
    private var playing = false
    private var timer: Runnable? = null
    private var selectionDone: ((Boolean) -> Unit)? = null
    private var ticket = 0L
    val available by lazy {
        runCatching {
            app.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()
        }.getOrDefault(false)
    }

    /** Pause, account changes and leaving Ask must always release the service. */
    fun stop() {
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
        val canReuse = playing && allowReuse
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
    private fun select(engine: TextToSpeech, turn: Long) {
        current = null
        try {
            voiceWorker.execute {
                val selected = runCatching {
                    // getVoice itself enumerates voices on Android. If the configured
                    // voice is already local English we can skip the full list + reset.
                    if (engine.voice?.let(::usable) == true) return@runCatching true
                    val local = offlineVoice(engine.voices.orEmpty()) ?: return@runCatching false
                    engine.setVoice(local) == TextToSpeech.SUCCESS && engine.voice == local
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
                val queued = speak(engine, answer, turn, ::finish) {
                    if (!playing) {
                        playing = true
                        main.removeCallbacks(timeout)
                        main.postDelayed(timeout, 240_000L)
                        onStarted()
                    }
                }
                if (!queued) finish(false)
            }
            select(engine, turn)
        }
        if (bound != null) return prepare(bound)
        fun bind(retry: Boolean) {
            if (turn != ticket) return
            if (SystemClock.uptimeMillis() >= deadline) return finish(false)
            var initialized = false
            current = runCatching {
                createEngine(app) { status ->
                    main.post {
                        if (turn != ticket || initialized) return@post
                        initialized = true
                        val engine = current
                        if (engine == null || SystemClock.uptimeMillis() >= deadline) return@post finish(false)
                        if (status == TextToSpeech.SUCCESS) return@post prepare(engine)
                        if (!retry) return@post finish(false)
                        // Android can time out creating a cold TTS session while
                        // its service starts. Retry only this text-free phase,
                        // once, without moving the original deadline.
                        current = null
                        runCatching { engine.shutdown() }
                        main.post { bind(retry = false) }
                    }
                }
            }.getOrNull()
            if (current == null) finish(false)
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
