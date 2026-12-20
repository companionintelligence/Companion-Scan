package com.companionintelligence.scan.quest.scene

import android.content.Intent
import android.content.pm.ResolveInfo
import android.content.pm.ServiceInfo
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowTextToSpeech
import java.util.Locale

/** The TTS shadow simulates engine readiness and queueing without generating audio. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SceneReadbackTest {
    @Test
    fun networkVoicesAndRetiredEnginesNeverReceiveAnAnswer() {
        val app = RuntimeEnvironment.getApplication()
        val service = ServiceInfo().apply {
            packageName = app.packageName
            name = "FixtureSpeaker"
            applicationInfo = app.applicationInfo
            enabled = true
        }
        shadowOf(app.packageManager).addResolveInfoForIntent(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE),
            ResolveInfo().apply { serviceInfo = service })
        val reader = SceneReadback(app)
        val main = shadowOf(Looper.getMainLooper())
        val completed = mutableListOf<Boolean>()
        var started = 0
        fun begin(): ShadowTextToSpeech {
            reader.read("Check <cup>", { started++ }) { completed.add(it) }
            return Shadow.extract(ShadowTextToSpeech.getLastTextToSpeechInstance())
        }

        assertTrue(reader.available)
        ShadowTextToSpeech.addVoice(Voice("web", Locale.US, 300, 300, true, emptySet()))
        val web = begin()
        web.onInitListener.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals(listOf(false), completed)
        assertNull(web.lastSpokenText)
        assertTrue(web.isShutdown)
        assertEquals(0, started)

        val voice = Voice("local", Locale.US, 300, 300, false, emptySet())
        ShadowTextToSpeech.addVoice(voice)
        val old = begin()
        reader.stop()
        val local = begin()
        old.onInitListener.onInit(TextToSpeech.SUCCESS)
        local.onInitListener.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertNull(old.lastSpokenText)
        assertEquals(voice, local.currentVoice)
        assertEquals("Check  cup ", local.lastSpokenText)
        assertEquals(listOf(false, true), completed)
        assertEquals(1, started)
        assertTrue(local.isShutdown)

        val cold = begin()
        main.idleFor(21, java.util.concurrent.TimeUnit.SECONDS)
        cold.onInitListener.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals(listOf(false, true, false), completed)
        assertEquals(1, started)
        assertNull(cold.lastSpokenText)
        assertTrue(cold.isShutdown)
    }
}
