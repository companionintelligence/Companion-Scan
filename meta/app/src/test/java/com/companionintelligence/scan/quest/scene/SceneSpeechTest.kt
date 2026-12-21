package com.companionintelligence.scan.quest.scene

import android.Manifest
import android.app.Activity
import android.os.Bundle
import android.os.Looper
import android.speech.RecognitionSupport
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
    fun pendingEnglishPackDoesNotOpenTheMicrophoneOrRequestADownload() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val speech = SceneSpeech(activity)
        val main = shadowOf(Looper.getMainLooper())
        var ready = false
        val issues = mutableListOf<SpeechIssue?>()
        speech.dictate({ ready = true }) { text, issue -> assertNull(text); issues.add(issue) }
        main.idle()
        val rec: ShadowSpeechRecognizer = Shadow.extract(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        rec.triggerSupportResult(RecognitionSupport.Builder().addPendingOnDeviceLanguage("en-GB").build())
        main.idle()
        assertFalse(ready)
        assertEquals(listOf(SpeechIssue.PENDING), issues)
        assertNull(rec.latestModelDownloadIntent)
        assertNull(rec.lastRecognizerIntent)
        assertTrue(rec.isDestroyed)
    }

    @Test
    fun noOfflineServiceNeverOpensARecognizer() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(false)
        val speech = SceneSpeech(activity)
        assertFalse(speech.available)
        var calls = 0
        speech.dictate { text, issue ->
            assertNull(text)
            assertEquals(SpeechIssue.SERVICE, issue)
            calls++
        }
        assertEquals(1, calls)
        assertNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        speech.refresh()
        assertTrue(speech.available)
        assertNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
    }

    @Test
    fun unavailableEnglishPackCannotOpenTheMicAndInstalledRegionalEnglishIsUsable() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val speech = SceneSpeech(activity)
        val main = shadowOf(Looper.getMainLooper())
        val issues = mutableListOf<SpeechIssue?>()
        var ready = 0
        fun begin(): ShadowSpeechRecognizer {
            speech.dictate({ ready++ }) { _, issue -> issues.add(issue) }
            main.idle()
            return Shadow.extract(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        }
        val missing = begin()
        assertNull(missing.lastRecognizerIntent)
        missing.triggerSupportResult(RecognitionSupport.Builder()
            .addInstalledOnDeviceLanguage("fr-FR").addSupportedOnDeviceLanguage("en-US").build())
        main.idle()
        assertTrue(missing.isDestroyed)
        assertEquals(listOf(SpeechIssue.LANGUAGE), issues)
        assertNull(missing.lastRecognizerIntent)
        assertNull(missing.latestModelDownloadIntent)
        val british = begin()
        british.triggerSupportResult(RecognitionSupport.Builder().addInstalledOnDeviceLanguage("en-GB").build())
        main.idle()
        assertEquals("en-GB", british.lastRecognizerIntent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        assertEquals(0, ready)
        british.triggerOnReadyForSpeech(Bundle())
        assertEquals(1, ready)
        british.triggerOnError(SpeechRecognizer.ERROR_RECOGNIZER_BUSY)
        assertEquals(SpeechIssue.BUSY, issues.last())
        val unsupported = begin()
        unsupported.triggerSupportError(SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT)
        main.idle()
        assertTrue(unsupported.lastRecognizerIntent.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))
        speech.cancel()
    }

    @Test
    fun expiredCanceledOrRevokedChecksCannotStartDictation() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        shadowOf(activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val speech = SceneSpeech(activity)
        val main = shadowOf(Looper.getMainLooper())
        val issues = mutableListOf<SpeechIssue?>()
        fun begin(): ShadowSpeechRecognizer {
            speech.dictate { _, issue -> issues.add(issue) }
            main.idle()
            return Shadow.extract(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        }
        val installed = RecognitionSupport.Builder().addInstalledOnDeviceLanguage("en-US").build()
        val canceled = begin()
        canceled.triggerSupportResult(installed)
        speech.cancel()
        main.idle()
        assertNull(canceled.lastRecognizerIntent)
        val expired = begin()
        main.idleFor(4, TimeUnit.SECONDS)
        expired.triggerSupportResult(installed)
        main.idle()
        assertNull(expired.lastRecognizerIntent)
        val stalled = begin()
        stalled.triggerSupportResult(installed)
        // The support callback is already ahead of the timeout in the main queue.
        android.os.SystemClock.sleep(3500L)
        main.idle()
        assertNull(stalled.lastRecognizerIntent)
        val revoked = begin()
        shadowOf(activity.application).denyPermissions(Manifest.permission.RECORD_AUDIO)
        revoked.triggerSupportResult(installed)
        main.idle()
        assertNull(revoked.lastRecognizerIntent)
        assertEquals(listOf(null, SpeechIssue.TIMEOUT, SpeechIssue.TIMEOUT, SpeechIssue.PERMISSION), issues)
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
            speech.dictate { text, _ -> results.add(text) }
            main.idle()
            val state = Shadow.extract<ShadowSpeechRecognizer>(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
            state.triggerSupportResult(RecognitionSupport.Builder().addInstalledOnDeviceLanguage("en-US").build())
            main.idle()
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
