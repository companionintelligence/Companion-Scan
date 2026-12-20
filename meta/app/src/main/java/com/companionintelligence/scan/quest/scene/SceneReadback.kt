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
    private var timer: Runnable? = null
    private var selectionDone: ((Boolean) -> Unit)? = null
    private var ticket = 0L
    val available by lazy {
        runCatching {
            app.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()
        }.getOrDefault(false)
    }

    fun stop() {
        ticket++
        timer?.let(main::removeCallbacks)
        timer = null
        selectionDone = null
        val engine = current ?: return
        current = null
        release(engine)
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
        stop()
        if (!available || answer.isBlank()) return done(false)
        val turn = ticket
        fun finish(ok: Boolean) {
            if (turn != ticket) return
            stop()
            done(ok)
        }
        val timeout = Runnable { finish(false) }
        timer = timeout
        // Cold XR engines can spend tens of seconds enumerating voices. Allow
        // 20 s each for binding and queueing, with one deadline for all startup.
        val deadline = SystemClock.uptimeMillis() + 45_000L
        main.postDelayed(timeout, 20_000L)
        var initialized = false
        current = runCatching {
            createEngine(app) { status ->
                main.post {
                    if (turn != ticket || initialized) return@post
                    initialized = true
                    val engine = current
                    if (status != TextToSpeech.SUCCESS || engine == null) return@post finish(false)
                    main.removeCallbacks(timeout)
                    main.postAtTime(timeout, deadline)
                    selectionDone = ready@{ selected ->
                        if (!selected || SystemClock.uptimeMillis() >= deadline) return@ready finish(false)
                        // Keep the final ticket check and speak on the same main
                        // turn. A canceled answer can never start on the worker.
                        val started = speak(engine, answer, turn, ::finish) {
                            main.removeCallbacks(timeout)
                            main.postDelayed(timeout, 240_000L)
                            onStarted()
                        }
                        if (!started) return@ready finish(false)
                        main.removeCallbacks(timeout)
                        main.postAtTime(timeout, minOf(deadline, SystemClock.uptimeMillis() + 20_000L))
                    }
                    select(engine, turn)
                }
            }
        }.getOrNull()
        if (current == null) finish(false)
    }

    private fun speak(
        engine: TextToSpeech, answer: String, turn: Long, finish: (Boolean) -> Unit, started: () -> Unit,
    ): Boolean = runCatching {
        val listener = object : UtteranceProgressListener() {
            override fun onStart(id: String?) { main.post { if (turn == ticket) started() } }
            override fun onDone(id: String?) { main.post { finish(true) } }
            override fun onStop(id: String?, interrupted: Boolean) { main.post { finish(false) } }
            @Deprecated("Android fallback")
            override fun onError(id: String?) { main.post { finish(false) } }
            override fun onError(id: String?, code: Int) { main.post { finish(false) } }
        }
        if (engine.setOnUtteranceProgressListener(listener) != TextToSpeech.SUCCESS) return@runCatching false
        engine.speak(answer.replace('<', ' ').replace('>', ' '), TextToSpeech.QUEUE_FLUSH,
            null, turn.toString()) == TextToSpeech.SUCCESS
    }.getOrDefault(false)

    companion object {
        // Leave one slot for a replacement while a canceled engine is still
        // returning. Never build up a queue of abandoned requests.
        private val selectors = ThreadPoolExecutor(
            0, 2, 10L, TimeUnit.SECONDS, SynchronousQueue(),
            { task -> Thread(task, "ScanVoiceSelection").apply { isDaemon = true } },
        )

        internal fun offlineVoice(voices: Collection<Voice>): Voice? =
            voices.filter { !it.isNetworkConnectionRequired &&
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() &&
                it.locale.language == Locale.ENGLISH.language }
                .maxByOrNull { if (it.locale == Locale.getDefault()) 1 else 0 }
    }
}
