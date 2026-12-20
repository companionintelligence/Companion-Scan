package com.companionintelligence.scan.quest.scene

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.Locale

enum class SpeechIssue(val message: String) {
    SERVICE("Offline dictation is unavailable on this headset."),
    PENDING("Offline English is still being installed. Try again later."),
    LANGUAGE("Check the offline English speech pack in headset settings."),
    PERMISSION("Allow microphone access in headset settings after saving."),
    BUSY("The microphone is busy. Try again in a moment."),
    TIMEOUT("Dictation timed out. Tap again when ready."),
}

/** One explicit press, one local recognition attempt. A missing service never falls back to a network recognizer. */
internal class SceneSpeech(private val activity: Activity) {
    companion object { const val REQUEST_MIC = 826 }

    private val handler = Handler(Looper.getMainLooper())
    private var active: SpeechRecognizer? = null
    private val timeout = Runnable { finish(null, SpeechIssue.TIMEOUT) }
    private var result: ((String?, SpeechIssue?) -> Unit)? = null
    var available = serviceAvailable()
        private set
    val granted get() = activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun serviceAvailable() = runCatching {
        SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)
    }.getOrDefault(false)

    // Resume may follow a service install or permission change. Avoid a binder call every frame.
    fun refresh() { available = serviceAvailable() }

    fun requestPermission() {
        if (available && !granted) activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MIC)
    }

    fun listen(ready: () -> Unit, done: (SceneQuestion?, SpeechIssue?) -> Unit) =
        dictate(ready) { text, issue -> done(text?.let(SceneQuestion::spoken), issue) }

    /** Local draft only. A caller must show the transcript for review before any network action. */
    fun dictate(ready: () -> Unit = {}, done: (String?, SpeechIssue?) -> Unit) {
        finish(null)
        refresh()
        if (!available || activity.isFinishing || activity.isDestroyed) return done(null, SpeechIssue.SERVICE)
        if (!granted) return done(null, SpeechIssue.PERMISSION)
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
                override fun onError(error: Int) {
                    if (active === recognizer) finish(null, issue(error))
                }
                override fun onReadyForSpeech(params: Bundle?) { if (active === recognizer) ready() }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            checkLanguage(recognizer)
        } catch (_: RuntimeException) {
            finish(null, SpeechIssue.SERVICE)
        }
    }

    private fun checkLanguage(recognizer: SpeechRecognizer) {
        val preferred = Locale.getDefault().takeIf { it.language == "en" } ?: Locale.US
        fun request(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        }
        var checking = true
        val deadline = SystemClock.uptimeMillis() + 3_000L
        fun begin(language: String?, pending: Boolean = false) {
            if (active !== recognizer || !checking) return
            checking = false
            // A stalled main loop may deliver a stale success before its queued timeout.
            if (SystemClock.uptimeMillis() >= deadline) return finish(null, SpeechIssue.TIMEOUT)
            if (language == null) return finish(null, if (pending) SpeechIssue.PENDING else SpeechIssue.LANGUAGE)
            if (!granted) return finish(null, SpeechIssue.PERMISSION)
            if (activity.isFinishing || activity.isDestroyed) return finish(null)
            handler.removeCallbacks(timeout)
            handler.postDelayed(timeout, 10_000L)
            try {
                recognizer.startListening(request(language))
            } catch (_: RuntimeException) {
                finish(null, SpeechIssue.SERVICE)
            }
        }
        // No speculative recording or download. A canceled or timed-out support
        // query cannot start the microphone when its delayed callback arrives.
        handler.postAtTime(timeout, deadline)
        try {
            recognizer.checkRecognitionSupport(request(preferred.toLanguageTag()), activity.mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        val languages = support.installedOnDeviceLanguages
                            .map { Locale.forLanguageTag(it.replace('_', '-')) }.filter { it.language == "en" }
                        begin((languages.find { it == preferred } ?: languages.find { it == Locale.US }
                            ?: languages.firstOrNull())?.toLanguageTag(),
                            support.pendingOnDeviceLanguages.any { Locale.forLanguageTag(it.replace('_', '-')).language == "en" })
                    }
                    override fun onError(error: Int) {
                        if (active !== recognizer || !checking) return
                        // Some strictly on-device providers do not support the capability query.
                        if (error == SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) begin(preferred.toLanguageTag())
                        else finish(null, issue(error) ?: SpeechIssue.SERVICE)
                    }
                })
        } catch (_: UnsupportedOperationException) {
            begin(preferred.toLanguageTag())
        }
    }

    private fun issue(error: Int) = when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> SpeechIssue.LANGUAGE
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> SpeechIssue.BUSY
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> SpeechIssue.TIMEOUT
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> SpeechIssue.PERMISSION
        SpeechRecognizer.ERROR_NO_MATCH -> null
        else -> SpeechIssue.SERVICE
    }

    fun cancel() = finish(null)

    private fun finish(question: String?, issue: SpeechIssue? = null) {
        handler.removeCallbacks(timeout)
        val recognizer = active
        val callback = result
        active = null
        result = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
        callback?.invoke(question, issue)
    }
}
