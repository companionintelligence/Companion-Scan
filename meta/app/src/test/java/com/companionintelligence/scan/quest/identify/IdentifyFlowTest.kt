package com.companionintelligence.scan.quest.identify

import com.companionintelligence.scan.quest.ControlPanel.Page
import com.companionintelligence.scan.quest.ScanConsent
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.capture.CropRefusal
import com.companionintelligence.scan.quest.capture.CropRequest
import com.companionintelligence.scan.quest.capture.CropResult
import com.companionintelligence.scan.quest.capture.YuvFrame
import com.companionintelligence.scan.quest.capture.YuvPlane
import com.companionintelligence.scan.quest.upload.Described
import com.companionintelligence.scan.quest.vision.VisionModel
import com.companionintelligence.scan.quest.vision.VisionResult
import com.companionintelligence.scan.quest.vision.VisionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** From a pinch to a name, and every way it stops before a picture leaves the headset. */
class IdentifyFlowTest {
    private val walk = SentAs("https://scan.example.test/", "me@example.test")

    private class MemoryStore : ScanConsent.Store {
        override var consentRecords: String? = null
    }

    private class Send(val owner: SentAs, val kind: String, val done: (Described) -> Unit) {
        var cancelled = false
    }

    private class FakeHeadset(var owner: SentAs?) : IdentifyFlow.Headset {
        override var local = false
        var callback: ((String?) -> Unit)? = null
        override fun nameHere(jpeg: ByteArray, done: (String?) -> Unit): () -> Unit {
            callback = done
            return { callback = null }
        }
        override var identifyOn = true
        override var capturing = true
        override var page = Page.MAIN
        var ms = 1_000L
        val crops = mutableListOf<CropRequest>()
        var cropsCancelled = 0
        val sends = mutableListOf<Send>()
        private val posted = ArrayDeque<() -> Unit>()

        override fun show(page: Page) {
            this.page = page
        }
        override fun walkOwner() = owner
        override fun requestCrop(request: CropRequest) {
            crops += request
        }
        override fun cancelCrop() {
            cropsCancelled++
        }
        override fun send(owner: SentAs, kind: String, jpeg: ByteArray, done: (Described) -> Unit): () -> Unit {
            val send = Send(owner, kind, done)
            sends += send
            return { send.cancelled = true }
        }
        override fun post(task: () -> Unit) {
            posted.addLast(task)
        }
        override fun uptimeMs() = ms
        override fun elapsedRealtimeNs() = ms * 1_000_000

        fun run() {
            while (posted.isNotEmpty()) posted.removeFirst()()
        }

        /** The camera's picture for the request, as the vision thread hands it over. */
        fun picture(request: CropRequest = crops.last()) {
            request.finish(CropResult.Picture(byteArrayOf(1)))
            run()
        }
    }

    private val store = MemoryStore()
    private val consent = ScanConsent(store, version = ScanConsent.IDENTIFY_VERSION, clockMs = { 0 })
    private val headset = FakeHeadset(walk)
    private val flow = IdentifyFlow(headset, consent)

    private fun allow() = consent.grant(walk.server, walk.account)

    @Test
    fun localAndHybridDoNotFallThroughToApprovedServer() {
        allow()
        headset.local = true
        flow.pinched(3, "cup")
        headset.crops.last().finish(CropResult.Picture(byteArrayOf(1)))
        headset.run()
        headset.callback!!("mug")
        headset.run()
        assertEquals("mug", flow.names[3L])
        headset.owner = null
        flow.pinched(4, "chair")
        headset.crops.last().finish(CropResult.Picture(byteArrayOf(2)))
        headset.run()
        val late = headset.callback!!
        flow.reset()
        late("stool")
        headset.run()
        assertTrue(flow.names.isEmpty())
        assertTrue(headset.sends.isEmpty())
        assertNull(flow.askingServer)
    }

    @Test
    fun nothingIsAskedForOrSentWithoutAYes() {
        flow.pinched(3, "cup")
        assertEquals(Page.CONSENT, headset.page)
        assertEquals(walk.server, flow.askingServer)
        assertEquals("Identify it?", flow.card(3)?.title)
        assertTrue(headset.crops.isEmpty())

        assertTrue(flow.answered(false))
        assertEquals(Page.MAIN, headset.page)
        assertNull(flow.card(3))
        // "Not now" holds: no question again, until the setting is turned on again.
        flow.pinched(3, "cup")
        assertEquals(Page.MAIN, headset.page)
        assertTrue(headset.crops.isEmpty() && headset.sends.isEmpty())
        flow.settingChanged(false)
        flow.settingChanged(true)
        flow.pinched(3, "cup")
        assertEquals(Page.CONSENT, headset.page)
    }

    @Test
    fun allowSendsOnePictureToTheServerTheQuestionNamed() {
        flow.pinched(3, "cup")
        assertTrue(flow.answered(true))
        assertNull(flow.askingServer)
        assertTrue(consent.isGranted(walk.server, walk.account))
        headset.picture()
        val send = headset.sends.single()
        assertEquals(walk, send.owner)
        assertEquals("cup", send.kind)
        send.done(Described.Named("Blue mug", "A blue ceramic mug"))
        headset.run()
        assertEquals("Blue mug" to "A blue ceramic mug", flow.named(3))
        assertEquals(mapOf(3L to "Blue mug"), flow.names)
        assertEquals("From your Scan server, scan.example.test", flow.card(3)?.footer)
        // A named object is not asked about again.
        flow.pinched(3, "cup")
        assertEquals(1, headset.crops.size)
        assertFalse("the question was not this one's", flow.answered(true))
    }

    @Test
    fun theQuestionGoesBackToThePageItInterrupted() {
        headset.page = Page.SCENE
        flow.pinched(3, "cup")
        assertEquals(Page.CONSENT, headset.page)
        flow.answered(false)
        assertEquals(Page.SCENE, headset.page)
    }

    @Test
    fun theBoxEditorAHandMadeBoxAndNoWalkSendNothing() {
        allow()
        headset.page = Page.EDIT
        flow.pinched(3, "cup")
        headset.page = Page.MAIN
        flow.pinched(4, null)
        headset.identifyOn = false
        flow.pinched(5, "cup")
        headset.identifyOn = true
        headset.capturing = false
        flow.pinched(6, "cup")
        headset.capturing = true
        headset.owner = null
        flow.pinched(7, "cup")
        assertTrue(headset.crops.isEmpty())
        assertEquals(Page.MAIN, headset.page)
    }

    @Test
    fun aQuestionWhosePageIsLeftIsDropped() {
        flow.pinched(3, "cup")
        flow.tick()
        assertEquals("Identify it?", flow.card(3)?.title)
        headset.page = Page.SAVE_SYNC
        flow.tick()
        assertNull(flow.card(3))
        assertNull(flow.askingServer)
        // A later answer on the page is the scan's own, not this one.
        assertFalse(flow.answered(true))
        assertFalse(consent.isGranted(walk.server, walk.account))
    }

    @Test
    fun aResetTheSettingOffAWithdrawalOrANewServerBeforeThePictureSendsNothing() {
        val stops = listOf<Pair<String, () -> Unit>>(
            "reset" to { flow.reset() },
            "setting off" to { flow.settingChanged(false) },
            "withdraw" to { flow.withdrawn() },
            "another server" to { headset.owner = SentAs("https://other.example.test/", walk.account) },
            "another account" to { headset.owner = walk.copy(account = "someone@example.test") },
        )
        for ((name, stop) in stops) {
            headset.owner = walk
            flow.settingChanged(true)
            allow()
            flow.pinched(3, "cup")
            val request = headset.crops.last()
            stop()
            headset.picture(request)
            assertTrue("$name: nothing is sent", headset.sends.isEmpty())
            flow.reset()
        }
        assertEquals(stops.size, headset.crops.size)
    }

    @Test
    fun aResetAfterTheSendCancelsItAndItsReplyChangesNothing() {
        allow()
        flow.pinched(3, "cup")
        headset.picture()
        flow.reset()
        assertTrue(headset.sends.single().cancelled)
        headset.sends.single().done(Described.Named("Blue mug", null))
        headset.run()
        assertNull(flow.named(3))
        assertNull(flow.card(3))
    }

    @Test
    fun withdrawingAsksAgain() {
        allow()
        flow.withdrawn()
        flow.pinched(3, "cup")
        assertEquals(Page.CONSENT, headset.page)
        assertTrue(headset.crops.isEmpty())
    }

    @Test
    fun turningTheSettingOffForgetsEveryYesSoTurningItOnAsksAgain() {
        allow()
        consent.grant("https://other.example.test/", walk.account)
        flow.settingChanged(false)
        assertFalse(consent.isGranted(walk.server, walk.account))
        assertFalse(consent.isGranted("https://other.example.test/", walk.account))
        flow.settingChanged(true)
        flow.pinched(3, "cup")
        assertEquals(Page.CONSENT, headset.page)
        assertTrue(headset.crops.isEmpty())
    }

    @Test
    fun theFirstPictureAfterAYesHasLongerThanLaterOnes() {
        val noModel = object : VisionModel {
            override val status = VisionStatus.NotInstalled("")
            override fun load() = Unit
            override fun analyze(frame: YuvFrame): VisionResult? = null
            override fun close() = Unit
        }
        val plane = YuvPlane(ByteArray(1), 1, 1)
        // A frame taken now that shows nothing of the object: the request waits for more, until its deadline has passed.
        fun over(request: CropRequest) = request.step(YuvFrame(640, 480, 0, headset.elapsedRealtimeNs(), plane, plane, plane),
            null, emptyList(), noModel, { _, _ -> null }, { false }, { false }) != null

        flow.pinched(3, "cup")
        flow.answered(true)
        val first = headset.crops.last()
        headset.ms += 11_000
        flow.tick()
        assertEquals("Identifying…", flow.card(3)?.title)
        assertFalse(over(first))
        headset.ms += 2_000
        assertTrue(over(first))
        headset.ms += 2_000
        flow.tick()
        assertEquals(PinchIdentify.message(CropRefusal.NOT_SEEN), flow.card(3)?.body)

        flow.pinched(4, "cup")
        headset.ms += 6_000
        assertTrue("a later pinch keeps 5 s", over(headset.crops.last()))
    }

    @Test
    fun aFailureTheServerAnsweredSaysItGotThePicture() {
        allow()
        fun footerAfter(objectId: Long, reply: Described): String? {
            flow.pinched(objectId, "cup")
            headset.picture()
            headset.sends.last().done(reply)
            headset.run()
            return flow.card(objectId)?.footer
        }
        assertEquals("Your Scan server, scan.example.test, got the picture.",
            footerAfter(3, Described.Failed("No", received = true)))
        assertNull(footerAfter(4, Described.Failed("Could not reach your Scan server.")))
    }

    @Test
    fun aRefusedPictureSaysWhyAndOneNeverTakenEnds() {
        allow()
        flow.pinched(3, "cup")
        headset.crops.last().finish(CropResult.Refused(CropRefusal.PERSON))
        headset.run()
        assertEquals(PinchIdentify.message(CropRefusal.PERSON), flow.card(3)?.body)

        flow.pinched(4, "cup")
        headset.ms += 8_000
        flow.tick()
        assertEquals(PinchIdentify.message(CropRefusal.NOT_SEEN), flow.card(4)?.body)
        assertEquals(1, headset.cropsCancelled)
        assertTrue(headset.sends.isEmpty())
    }

    @Test
    fun oneAtATime() {
        allow()
        flow.pinched(3, "cup")
        flow.pinched(4, "book")
        assertEquals(PinchIdentify.BUSY, flow.card(4)?.body)
        assertEquals(1, headset.crops.size)
    }
}
