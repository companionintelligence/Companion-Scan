package com.companionintelligence.scan.quest.scene

import android.content.Context
import android.content.Intent
import android.content.pm.ResolveInfo
import android.content.pm.ServiceInfo
import android.os.Bundle
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/** The TTS shadow simulates engine readiness and queueing without generating audio. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SceneReadbackTest {
    private fun fixture(): Context {
        val app = RuntimeEnvironment.getApplication()
        val service = ServiceInfo().apply {
            packageName = app.packageName
            name = "FixtureSpeaker"
            applicationInfo = app.applicationInfo
            enabled = true
        }
        shadowOf(app.packageManager).addResolveInfoForIntent(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE),
            ResolveInfo().apply { serviceInfo = service })
        return app
    }

    private class Speaker(context: Context, val ready: OnInitListener) : TextToSpeech(context, ready) {
        val local = Voice("local", Locale.US, 300, 300, false, emptySet())
        lateinit var listener: UtteranceProgressListener
        var spoken: String? = null
        var released = false
        var startImmediately = true
        var selectionThread: Thread? = null
        var speakThread: Thread? = null
        var checkVoice = {}
        var enumerate = {}
        var afterSet = {}
        var configured: Voice? = null
        var installed = mutableSetOf(local)
        var checks = 0
        var stops = 0
        var utterance: String? = null
        var stopResult = SUCCESS
        override fun getVoices(): MutableSet<Voice> {
            selectionThread = Thread.currentThread()
            enumerate()
            return installed
        }
        override fun setVoice(voice: Voice): Int {
            configured = voice
            afterSet()
            return SUCCESS
        }
        override fun getVoice(): Voice? {
            checks++
            checkVoice()
            return configured
        }
        override fun setOnUtteranceProgressListener(value: UtteranceProgressListener): Int {
            listener = value
            return SUCCESS
        }
        override fun speak(text: CharSequence, mode: Int, args: Bundle?, id: String): Int {
            utterance = id
            speakThread = Thread.currentThread()
            spoken = text.toString()
            if (startImmediately) listener.onStart(id)
            return SUCCESS
        }
        override fun stop(): Int {
            stops++
            return stopResult
        }
        override fun shutdown() { released = true }
    }

    @Test
    fun overlappingServiceStartupAvoidsATimeoutWithoutExtendingTheTapBudget() {
        val main = shadowOf(Looper.getMainLooper())
        fun attempt(warm: Boolean) {
            val jobs = mutableListOf<Runnable>()
            val results = mutableListOf<Boolean>()
            lateinit var engine: Speaker
            val reader = SceneReadback(fixture(), { app, ready -> Speaker(app, ready).also { engine = it } },
                Executor { jobs.add(it) })
            // Same simulated 29 s binding and 19 s worker delay in both runs.
            if (warm) reader.prepareForRead()
            main.idleFor(5, TimeUnit.SECONDS)
            reader.read("Current answer") { results.add(it) }
            main.idleFor(if (warm) 24L else 29L, TimeUnit.SECONDS)
            engine.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            main.idleFor(19, TimeUnit.SECONDS)
            jobs.single().run()
            main.idle()
            if (warm) {
                assertEquals("Current answer", engine.spoken)
                assertTrue(results.isEmpty())
            } else {
                assertNull(engine.spoken)
                assertTrue(engine.released)
                assertEquals(listOf(false), results)
            }
            reader.stop()
        }
        attempt(false)
        attempt(true)
    }

    @Test
    fun preparingBeforeReadBindsOnceWithoutSelectingAVoiceOrSpeaking() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        reader.prepareForRead()
        reader.prepareForRead()
        val prepared = engines.single()
        prepared.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        reader.prepareForRead()
        assertEquals(1, engines.size)
        assertEquals(0, prepared.checks)
        assertNull(prepared.spoken)
        prepared.configured = Voice("remote", Locale.US, 300, 300, true, emptySet())
        prepared.installed.clear()
        val answers = mutableListOf<Boolean>()
        reader.read("Private") { answers.add(it) }
        main.idle()
        assertEquals(listOf(false), answers)
        assertNull(prepared.spoken)
        assertTrue(prepared.released)
    }

    @Test
    fun aTapCanJoinAnUnfinishedBindingAndKeepsItsOwnReadDeadline() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        reader.prepareForRead()
        main.idleFor(24, TimeUnit.SECONDS)
        reader.read("The answer") { error("Unexpected callback") }
        reader.prepareForRead()
        main.idleFor(11, TimeUnit.SECONDS)
        val pending = engines.single()
        assertFalse(pending.released)
        pending.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals("The answer", pending.spoken)
        reader.stop()
        reader.prepareForRead()
        reader.read("Discard") { error("Unexpected callback") }
        reader.interrupt()
        engines.last().ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertTrue(engines.last().released)
        assertNull(engines.last().spoken)
    }

    @Test
    fun lateOrFailedPreparationsNeverRetainTheServiceOrStartRetries() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        reader.prepareForRead()
        val closed = engines.single()
        reader.stop()
        reader.prepareForRead()
        closed.ready.onInit(TextToSpeech.SUCCESS)
        main.idleFor(15, TimeUnit.SECONDS)
        engines.last().ready.onInit(TextToSpeech.ERROR)
        main.idle()
        assertEquals(2, engines.size)
        reader.prepareForRead()
        main.idleFor(16, TimeUnit.SECONDS)
        assertFalse(engines.last().released)
        main.idleFor(15, TimeUnit.SECONDS)
        engines.last().ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        reader.prepareForRead()
        engines.last().ready.onInit(TextToSpeech.SUCCESS)
        main.idleFor(31, TimeUnit.SECONDS)
        assertEquals(4, engines.size)
        assertTrue(engines.all { it.released && it.checks == 0 && it.spoken == null })
    }

    @Test
    fun anInstalledEnglishDefaultNeedsOnlyOneVoiceLookup() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { it.run() })
        reader.read("Use the current voice") {}
        engine.configured = engine.local
        engine.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals("Use the current voice", engine.spoken)
        assertNull(engine.selectionThread)
        assertEquals(1, engine.checks)
        reader.stop()
        assertTrue(engine.released)
    }

    @Test
    fun lateMismatchedAndDuplicateCallbacksCannotAdvanceTheCurrentTurn() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { it.run() })
        var starts = 0
        val results = mutableListOf<Boolean>()
        reader.read("New answer", { starts++ }) { results.add(it) }
        engine.startImmediately = false
        engine.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        engine.listener.onStart("old")
        engine.listener.onStop("old", true)
        engine.listener.onError(null, TextToSpeech.ERROR)
        engine.listener.onDone("old")
        main.idle()
        assertEquals(0, starts)
        assertTrue(results.isEmpty())
        engine.listener.onStart(engine.utterance)
        engine.listener.onStart(engine.utterance)
        engine.listener.onDone(engine.utterance)
        main.idle()
        assertEquals(1, starts)
        assertEquals(listOf(true), results)
        reader.stop()
    }

    @Test
    fun interruptionAndCompletionReuseOneBoundEngineButRecheckOfflineVoiceEveryTime() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        val completed = mutableListOf<Boolean>()
        reader.read("First") { completed.add(it) }
        val first = engines.single()
        first.configured = first.local
        first.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        val id = first.utterance
        val old = first.listener
        reader.interrupt()
        assertEquals(1, first.stops)
        assertFalse(first.released)
        assertFalse(first.listener === old)
        reader.read("Second") { completed.add(it) }
        main.idle()
        assertEquals(1, engines.size)
        assertEquals(2, first.checks)
        assertNull(first.selectionThread) // No redundant fallback list on restart.
        assertEquals("Second", first.spoken)
        old.onDone(id)
        first.listener.onStop(id, true)
        main.idle()
        assertTrue(completed.isEmpty())
        first.listener.onDone(first.utterance)
        main.idle()
        assertEquals(listOf(true), completed)
        assertFalse(first.released)
        // The active voice changed while the engine was idle. No fallback
        // English voice remains on this headset.
        first.configured = Voice("remote", Locale.US, 300, 300, true, emptySet())
        first.installed.clear()
        reader.read("Never shared") { completed.add(it) }
        main.idle()
        assertEquals(3, first.checks)
        assertEquals("Second", first.spoken)
        assertEquals(listOf(true, false), completed)
        assertTrue(first.released)
    }

    @Test
    fun stoppingAQueuedReplyBeforeOnStartDoesNotColdBindItsReplacement() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        val results = mutableListOf<Boolean>()
        var starts = 0
        reader.read("Still queued", { error("Late first start") }) { error("Canceled first turn") }
        val service = engines.single()
        service.startImmediately = false
        service.configured = service.local
        service.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals("Still queued", service.spoken)
        val oldListener = service.listener
        val oldId = service.utterance
        main.idleFor(10, TimeUnit.SECONDS)
        reader.interrupt()
        assertEquals(1, service.stops)
        assertFalse(service.released)
        reader.read("Replacement", { starts++ }) { results.add(it) }
        main.idle()
        assertEquals(1, engines.size)
        assertEquals(2, service.checks)
        assertEquals("Replacement", service.spoken)
        oldListener.onStart(oldId)
        service.listener.onDone(oldId)
        service.listener.onStop(oldId, true)
        main.idle()
        assertEquals(0, starts)
        assertTrue(results.isEmpty())
        service.listener.onStart(service.utterance)
        service.listener.onDone(service.utterance)
        main.idle()
        assertEquals(1, starts)
        assertEquals(listOf(true), results)
        reader.stop()
        assertTrue(service.released)
    }

    @Test
    fun aQueuedReplyCannotBypassOfflineSelectionOrReuseAnUnstoppableEngine() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        fun queued(): Speaker {
            reader.read("Queued") { error("Canceled") }
            val service = engines.last()
            service.startImmediately = false
            service.configured = service.local
            service.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            return service
        }
        val failed = queued()
        failed.stopResult = TextToSpeech.ERROR
        reader.interrupt()
        assertTrue(failed.released)
        val changed = queued()
        reader.interrupt()
        changed.configured = Voice("stream", Locale.US, 300, 300, true, emptySet())
        changed.installed.clear()
        val results = mutableListOf<Boolean>()
        reader.read("Never send") { results.add(it) }
        main.idle()
        assertEquals(listOf(false), results)
        assertEquals("Queued", changed.spoken)
        assertTrue(changed.released)
    }

    @Test
    fun aBlockedMainLooperCannotReviveQueuedSpeechAfterTheDeadline() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var expired: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { expired = it } },
            Executor { it.run() })
        val results = mutableListOf<Boolean>()
        reader.read("Queued", { error("Stale start") }) { results.add(it) }
        expired.startImmediately = false
        expired.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        expired.listener.onStart(expired.utterance)
        // Simulate a blocked main looper. A previously queued start can be
        // dequeued before its timeout even when the deadline has passed.
        org.robolectric.shadows.ShadowSystemClock.advanceBy(46, TimeUnit.SECONDS)
        main.idle()
        assertEquals(listOf(false), results)
        assertTrue(expired.released)
    }

    @Test
    fun canceledWarmCheckIsRetiredAndAnUnavailableDefaultUsesOnlyALocalAlternative() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val jobs = mutableListOf<Runnable>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { jobs.add(it) })
        reader.read("First") {}
        val first = engine
        first.configured = Voice("missing", Locale.US, 300, 300, false,
            setOf(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))
        first.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        jobs.removeAt(0).run()
        main.idle()
        assertEquals(first.local, first.configured)
        assertEquals("First", first.spoken)
        reader.interrupt()
        reader.read("Abandoned") {}
        reader.stop()
        jobs.removeAt(0).run()
        main.idle()
        assertTrue(first.released)
        assertEquals("First", first.spoken)
    }

    @Test
    fun idleExpirySessionCloseAndFailedStopAllDisposeTheEngine() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { it.run() })
        fun begin(): Speaker {
            reader.read("Read") {}
            engine.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            return engine
        }
        val first = begin()
        reader.interrupt()
        assertFalse(first.released)
        main.idleFor(31, TimeUnit.SECONDS)
        assertTrue(first.released)
        val second = begin()
        reader.interrupt()
        reader.stop()
        assertTrue(second.released)
        val failed = begin()
        failed.stopResult = TextToSpeech.ERROR
        reader.interrupt()
        assertTrue(failed.released)
    }

    @Test
    fun systemStopEndsOnlyTheCurrentTurnAndAllowsARetry() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { it.run() })
        val completed = mutableListOf<Boolean>()
        fun begin(text: String): Speaker {
            reader.read(text) { completed.add(it) }
            engine.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertEquals(text, engine.spoken)
            return engine
        }
        val interrupted = begin("First")
        interrupted.listener.onStop("1", true)
        main.idle()
        assertEquals(listOf(false), completed)
        assertTrue(interrupted.released)
        val replacement = begin("Second")
        interrupted.listener.onStop("1", false)
        interrupted.listener.onDone("1")
        replacement.listener.onDone("3")
        main.idle()
        assertEquals(listOf(false, true), completed)
        main.idleFor(31, TimeUnit.SECONDS)
        assertTrue(replacement.released)
        val flushed = begin("Third")
        flushed.listener.onStop("5", false)
        main.idle()
        assertTrue(flushed.released)
        assertEquals(listOf(false, true, false), completed)
    }

    @Test
    fun failedFirstBindingHasOneTextFreeRetryWithinTheOriginalDeadline() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        val completed = mutableListOf<Boolean>()
        fun begin() {
            reader.read("Only after an offline selection") { completed.add(it) }
            main.idleFor(30, TimeUnit.SECONDS)
            val first = engines.last()
            first.ready.onInit(TextToSpeech.ERROR)
            first.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertTrue(first.released)
            assertNull(first.spoken)
        }
        begin()
        assertEquals(2, engines.size)
        val retry = engines.last()
        main.idleFor(12, TimeUnit.SECONDS)
        retry.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals("Only after an offline selection", retry.spoken)
        retry.listener.onDone(retry.utterance)
        main.idle()
        reader.stop()

        begin()
        val expired = engines.last()
        main.idleFor(16, TimeUnit.SECONDS)
        expired.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertTrue(expired.released)
        assertNull(expired.spoken)

        begin()
        engines.last().ready.onInit(TextToSpeech.ERROR)
        main.idle()
        assertEquals(6, engines.size)
        assertTrue(engines.last().released)
        assertEquals(listOf(true, false, false), completed)
    }

    @Test
    fun stoppingBeforeTheFailureOrDuringItsRetryNeverRevivesAReply() {
        val main = shadowOf(Looper.getMainLooper())
        val engines = mutableListOf<Speaker>()
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engines.add(it) } },
            Executor { it.run() })
        reader.read("Discard") { error("Stale reply") }
        engines.single().ready.onInit(TextToSpeech.ERROR)
        reader.stop()
        main.idle()
        assertEquals(1, engines.size)
        reader.read("Discard retry") { error("Stale retry") }
        engines.last().ready.onInit(TextToSpeech.ERROR)
        main.idle()
        assertEquals(3, engines.size)
        val retry = engines.last()
        reader.stop()
        retry.ready.onInit(TextToSpeech.SUCCESS)
        main.idleFor(50, TimeUnit.SECONDS)
        assertTrue(engines.all { it.released && it.spoken == null })
    }

    @Test
    fun slowBindingAndSynthesisShareOneStartupBudget() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { it.run() })
        var starts = 0
        val results = mutableListOf<Boolean>()
        fun begin(): Speaker {
            reader.read("Check the room", { starts++ }) { results.add(it) }
            engine.startImmediately = false
            return engine
        }
        val slow = begin()
        main.idleFor(22, TimeUnit.SECONDS)
        slow.ready.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals("Check the room", slow.spoken)
        main.idleFor(21, TimeUnit.SECONDS)
        assertTrue(results.isEmpty())
        slow.listener.onStart("1")
        main.idleFor(4, TimeUnit.SECONDS)
        assertTrue(results.isEmpty())
        slow.listener.onDone("1")
        main.idle()
        assertEquals(listOf(true), results)
        assertEquals(1, starts)

        main.idleFor(31, TimeUnit.SECONDS)
        val expired = begin()
        main.idleFor(35, TimeUnit.SECONDS)
        expired.ready.onInit(TextToSpeech.SUCCESS)
        main.idleFor(11, TimeUnit.SECONDS)
        assertTrue(expired.released)
        expired.listener.onStart("3")
        expired.listener.onDone("3")
        main.idle()
        assertEquals(listOf(true, false), results)
        assertEquals(1, starts)
    }

    @Test
    fun noFallbackEnumerationWhenCanceledOrExpiredInsideTheVoiceCheck() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var service: Speaker
        val reader = SceneReadback(fixture(), { app, ready -> Speaker(app, ready).also { service = it } },
            Executor { it.run() })
        val results = mutableListOf<Boolean>()
        for (cancel in listOf(true, false)) {
            reader.read("Do not share") { results.add(it) }
            service.checkVoice = {
                if (cancel) reader.interrupt()
                else org.robolectric.shadows.ShadowSystemClock.advanceBy(46, TimeUnit.SECONDS)
            }
            service.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertNull(service.selectionThread)
            assertNull(service.configured)
            assertNull(service.spoken)
            assertTrue(service.released)
        }
        assertEquals(listOf(false), results)
    }

    @Test
    fun onlyCurrentSelectionsRecheckTheInstalledFallbackAndRejectSubstitutions() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var service: Speaker
        val reader = SceneReadback(fixture(), { app, ready -> Speaker(app, ready).also { service = it } },
            Executor { it.run() })
        val results = mutableListOf<Boolean>()
        for (cancel in listOf(true, false)) {
            reader.read("Do not share") { results.add(it) }
            service.afterSet = {
                if (cancel) reader.stop()
                else service.configured = Voice("remote", Locale.US, 300, 300, true, emptySet())
            }
            service.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertEquals(if (cancel) 1 else 2, service.checks)
            assertNull(service.spoken)
            assertTrue(service.released)
        }
        assertEquals(listOf(false), results)
    }

    @Test
    fun canceledTimedOutAndLateWorkerResultsNeverStartOrStopTheNewAnswer() {
        val main = shadowOf(Looper.getMainLooper())
        val jobs = mutableListOf<Runnable>()
        val completed = mutableListOf<Boolean>()
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { jobs.add(it) })
        fun begin(text: String): Speaker {
            reader.read(text) { completed.add(it) }
            engine.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertNull(engine.spoken)
            return engine
        }
        fun runSelection(): Thread {
            val task = jobs.removeAt(0)
            val worker = Thread(task)
            worker.start()
            worker.join(5_000L)
            assertFalse(worker.isAlive)
            return worker
        }
        val canceled = begin("Canceled before selection")
        reader.stop()
        runSelection()
        val late = begin("Timed out during selection")
        main.idleFor(46, TimeUnit.SECONDS)
        assertEquals(listOf(false), completed)
        runSelection()
        val superseded = begin("Canceled after selection")
        runSelection()
        // The worker posted its result, but the UI hasn't accepted it yet.
        val latest = begin("Current answer")
        val worker = runSelection()
        assertNull(latest.spoken)
        main.idle()
        for (stale in listOf(canceled, late, superseded)) {
            assertTrue(stale.released)
            assertNull(stale.spoken)
        }
        assertEquals(0, canceled.checks)
        assertEquals(0, late.checks)
        assertEquals(worker, latest.selectionThread)
        assertEquals(Thread.currentThread(), latest.speakThread)
        assertEquals("Current answer", latest.spoken)
        assertFalse(latest.released)
        latest.listener.onDone("6")
        main.idleFor(241, TimeUnit.SECONDS)
        assertTrue(latest.released)
        assertEquals(listOf(false, true), completed)
    }

    @Test
    fun blockedServiceLeavesTheRealWorkerPoolAbleToPrepareAReplacement() {
        val main = shadowOf(Looper.getMainLooper())
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } })
        val completed = mutableListOf<Boolean>()
        val entered = CountDownLatch(1)
        val unblock = CountDownLatch(1)
        fun awaitMain(condition: () -> Boolean) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!condition() && System.nanoTime() < deadline) {
                main.idle()
                Thread.yield()
            }
            assertTrue(condition())
        }

        reader.read("Do not speak") { completed.add(it) }
        val blocked = engine
        blocked.enumerate = {
            entered.countDown()
            unblock.await(10L, TimeUnit.SECONDS)
            Unit
        }
        try {
            blocked.ready.onInit(TextToSpeech.SUCCESS)
            main.idle()
            assertTrue(entered.await(5L, TimeUnit.SECONDS))
            assertFalse(blocked.selectionThread === Thread.currentThread())
            reader.stop()
            assertFalse(blocked.released)
            reader.read("Try again") { completed.add(it) }
            engine.ready.onInit(TextToSpeech.SUCCESS)
            awaitMain { engine.spoken != null }
            assertEquals("Try again", engine.spoken)
            assertEquals(Thread.currentThread(), engine.speakThread)
        } finally {
            unblock.countDown()
        }
        awaitMain { blocked.released }
        assertNull(blocked.spoken)
        assertNull(blocked.configured)
        assertEquals(1, blocked.checks)
        assertFalse(engine.released)
        assertTrue(completed.isEmpty())
        reader.stop()
    }

    @Test
    fun saturatedSelectionFailsWithoutQueueingAnAnswerOrKeepingAnEngineBound() {
        lateinit var engine: Speaker
        val reader = SceneReadback(fixture(), { context, ready -> Speaker(context, ready).also { engine = it } },
            Executor { throw RejectedExecutionException() })
        val completed = mutableListOf<Boolean>()
        reader.read("Should stay private") { completed.add(it) }
        engine.ready.onInit(TextToSpeech.SUCCESS)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf(false), completed)
        assertTrue(engine.released)
        assertNull(engine.spoken)
    }

    @Test
    fun networkVoicesAndRetiredEnginesNeverReceiveAnAnswer() {
        val app = fixture()
        val reader = SceneReadback(app, voiceWorker = Executor { it.run() })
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
        main.idleFor(31, TimeUnit.SECONDS)
        assertTrue(local.isShutdown)

        val cold = begin()
        main.idleFor(46, TimeUnit.SECONDS)
        cold.onInitListener.onInit(TextToSpeech.SUCCESS)
        main.idle()
        assertEquals(listOf(false, true, false), completed)
        assertEquals(1, started)
        assertNull(cold.lastSpokenText)
        assertTrue(cold.isShutdown)
    }
}
