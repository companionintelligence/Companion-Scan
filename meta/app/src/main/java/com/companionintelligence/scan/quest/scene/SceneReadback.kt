package com.companionintelligence.scan.quest.scene

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

/** One explicit tap per utterance. Bind the system engine only while reading.
 * Reject network and missing voices before giving the engine any scene text. */
internal class SceneReadback(
    context: Context,
    // The isolated emulator test wraps Android's listener to inspect its fixed speech buffers.
    private val createEngine: (Context, TextToSpeech.OnInitListener) -> TextToSpeech = ::TextToSpeech,
) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private var current: TextToSpeech? = null
    private var ticket = 0L
    val available by lazy {
        runCatching {
            app.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()
        }.getOrDefault(false)
    }

    fun stop() {
        ticket++
        main.removeCallbacksAndMessages(null)
        val engine = current ?: return
        current = null
        runCatching { engine.stop() }
        runCatching { engine.shutdown() }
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
        // A cold offline engine can take over ten seconds in the XR guest.
        // Bound setup separately from playback and allow Stop throughout.
        main.postDelayed(timeout, 20_000L)
        current = runCatching {
            createEngine(app) { status ->
                main.post {
                    if (turn != ticket) return@post
                    val engine = current
                    if (status != TextToSpeech.SUCCESS || engine == null) return@post finish(false)
                    main.removeCallbacks(timeout)
                    val started = runCatching {
                        val voice = offlineVoice(engine.voices.orEmpty()) ?: return@runCatching false
                        if (engine.setVoice(voice) != TextToSpeech.SUCCESS || engine.voice != voice) return@runCatching false
                        val listener = object : UtteranceProgressListener() {
                            override fun onStart(id: String?) {
                                main.post {
                                    if (turn == ticket) {
                                        main.removeCallbacks(timeout)
                                        main.postDelayed(timeout, 240_000L)
                                        onStarted()
                                    }
                                }
                            }
                            override fun onDone(id: String?) { main.post { finish(true) } }
                            @Deprecated("Android fallback")
                            override fun onError(id: String?) { main.post { finish(false) } }
                            override fun onError(id: String?, code: Int) { main.post { finish(false) } }
                        }
                        if (engine.setOnUtteranceProgressListener(listener) != TextToSpeech.SUCCESS) return@runCatching false
                        engine.speak(answer.replace('<', ' ').replace('>', ' '), TextToSpeech.QUEUE_FLUSH,
                            null, turn.toString()) == TextToSpeech.SUCCESS
                    }.getOrDefault(false)
                    if (!started) finish(false) else main.postDelayed(timeout, 20_000L)
                }
            }
        }.getOrNull()
        if (current == null) finish(false)
    }

    companion object {
        internal fun offlineVoice(voices: Collection<Voice>): Voice? =
            voices.filter { !it.isNetworkConnectionRequired &&
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() &&
                it.locale.language == Locale.ENGLISH.language }
                .maxByOrNull { if (it.locale == Locale.getDefault()) 1 else 0 }
    }
}
