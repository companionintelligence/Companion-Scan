package com.companionintelligence.scan.quest.scene

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** One explicit press, one local recognition attempt. A missing service never falls back to a network recognizer. */
internal class SceneSpeech(private val activity: Activity) {
    companion object { const val REQUEST_MIC = 826 }

    private val handler = Handler(Looper.getMainLooper())
    private var active: SpeechRecognizer? = null
    private val timeout = Runnable { finish(null) }
    private var result: ((String?) -> Unit)? = null
    val available by lazy { runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(activity) }.getOrDefault(false) }
    val granted get() = activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun requestPermission() {
        if (available && !granted) activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MIC)
    }

    fun listen(done: (SceneQuestion?) -> Unit) = dictate { done(it?.let(SceneQuestion::spoken)) }

    /** Local draft only. A caller must show the transcript for review before any network action. */
    fun dictate(done: (String?) -> Unit) {
        finish(null)
        if (!available || !granted || activity.isFinishing || activity.isDestroyed) return done(null)
        result = done
        try {
            val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
            active = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle?) {
                    if (active !== recognizer) return
                    val phrase = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                    finish(phrase?.trim()?.takeIf { it.isNotEmpty() })
                }
                override fun onError(error: Int) { if (active === recognizer) finish(null) }
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            handler.postDelayed(timeout, 10_000L)
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            })
        } catch (_: RuntimeException) {
            finish(null)
        }
    }

    fun cancel() = finish(null)

    private fun finish(question: String?) {
        handler.removeCallbacks(timeout)
        val recognizer = active
        val callback = result
        active = null
        result = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
        callback?.invoke(question)
    }
}
