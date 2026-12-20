package com.companionintelligence.scan.quest.scene

import android.Manifest
import android.app.Activity
import android.os.Bundle
import android.os.Looper
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.util.concurrent.TimeUnit

/** Synthetic recognition callbacks only. No microphone or recognition service. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SceneSpeechTest {
    @Test
    fun noOfflineServiceNeverOpensARecognizer() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(false)
        val speech = SceneSpeech(activity)
        assertFalse(speech.available)
        var calls = 0
        speech.dictate { assertNull(it); calls++ }
        assertEquals(1, calls)
        assertNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
    }

    @Test
    fun transcriptsAreFinalOnlyAndTheNextTurnSurvivesCancellationTimeoutAndMissingEnglish() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val speech = SceneSpeech(activity)
        val results = mutableListOf<String?>()
        val main = shadowOf(Looper.getMainLooper())
        fun begin(): ShadowSpeechRecognizer {
            speech.dictate { results.add(it) }
            main.idle()
            val state = Shadow.extract<ShadowSpeechRecognizer>(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
            assertTrue(state.lastRecognizerIntent.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))
            assertEquals("en-US", state.lastRecognizerIntent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
            return state
        }
        val message = Bundle().apply {
            putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("  Check both ends of the wall.  "))
        }
        val first = begin()
        first.triggerOnPartialResults(message)
        assertTrue(results.isEmpty())
        speech.cancel()
        assertTrue(first.isDestroyed)
        val timed = begin()
        main.idleFor(11, TimeUnit.SECONDS)
        assertTrue(timed.isDestroyed)
        begin().triggerOnError(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)
        val retry = begin()
        retry.triggerOnResults(message)
        assertTrue(retry.isDestroyed)
        main.idleFor(11, TimeUnit.SECONDS)
        assertEquals(listOf(null, null, null, "Check both ends of the wall."), results)
    }
}
