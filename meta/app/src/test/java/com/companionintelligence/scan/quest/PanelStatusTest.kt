package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.ControlPanel.Status
import com.companionintelligence.scan.quest.ControlPanel.Tone
import com.companionintelligence.scan.quest.PanelFixtures.capture
import com.companionintelligence.scan.quest.PanelFixtures.inputs
import com.companionintelligence.scan.quest.PanelFixtures.portal
import com.companionintelligence.scan.quest.PanelFixtures.upload
import com.companionintelligence.scan.quest.auth.FoundServers
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.capture.CaptureAngles
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.PendingDelete
import com.companionintelligence.scan.quest.upload.ServerAddress
import com.companionintelligence.scan.quest.upload.Withdrawals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PanelStatusTest {
    @Test fun localCanStartWithoutServerOrRawDatasetWhileHybridNeedsAPeer() {
        val ready = PanelFixtures.noServer().copy(recordLocalDataset = false)
        assertTrue(PanelStatus.snapshot(ready.copy(mode = WalkMode.LOCAL)).canStart)
        assertFalse(PanelStatus.snapshot(ready.copy(mode = WalkMode.HYBRID)).canStart)
        assertFalse(PanelStatus.snapshot(ready.copy(mode = WalkMode.HYBRID, recordLocalDataset = true)).canStart)
        assertTrue(PanelStatus.snapshot(PanelFixtures.ready().copy(mode = WalkMode.HYBRID)).canStart)
        assertFalse(PanelStatus.snapshot(ready.copy(mode = WalkMode.LOCAL, startRefusal = "Opening")).canStart)
    }

    @Test
    fun aHiddenWalkHasNoTagsDatasetSessionReceiptsOrWithdrawAction() {
        val scan = PanelFixtures.recording()
        val hidden = PanelStatus.withoutReview(scan.copy(
            capture = scan.capture.copy(dataset = "private-folder", vision = "private-tag", liveTags = listOf("private-tag")),
            upload = scan.upload.copy(state = KeyframeUploader.State.FINISHED, sessionId = "private-session", finalized = true),
        ))
        val panel = PanelStatus.snapshot(hidden)
        assertFalse(panel.scanning)
        assertFalse(panel.savedWalk)
        assertFalse(panel.canWithdraw)
        assertNull(panel.tags)
        assertNull(panel.roomReceipt)
        assertNull(hidden.upload.sessionId)
        assertNull(hidden.capture.dataset)
        assertFalse(panel.toString().contains("private-"))
    }

    @Test
    fun tagsOnlyShowDistinctCurrentLabelsWhileScanning() {
        val scan = PanelFixtures.recording()
        val recording = scan.capture.copy(
            liveTags = listOf("chair", " chair ", "CHAIR", "", "dining table", "cup", "bottle", "clock"),
            tagState = "Looking for objects…",
        )
        val live = PanelStatus.snapshot(scan.copy(capture = recording))
        assertEquals(Status("chair · dining table · cup  +2", Tone.OK), live.tags)
        assertEquals(PanelStatus.snapshot(scan).scanGuide, live.scanGuide)
        assertNull(PanelStatus.snapshot(scan.copy(capture = recording.copy(tagState = null))).tags)
        val empty = recording.copy(liveTags = emptyList())
        assertEquals(Status("Looking for objects…", Tone.IDLE), PanelStatus.snapshot(scan.copy(capture = empty)).tags)
        val stopped = PanelFixtures.saving()
        val saved = stopped.capture.copy(liveTags = recording.liveTags, tagState = "5 tags saved")
        assertEquals(Status("5 tags saved", Tone.IDLE), PanelStatus.snapshot(stopped.copy(capture = saved)).tags)
    }

    @Test
    fun activePinsReplaceTheSweepOnlyWhileRecording() {
        val pin = "Rescan · Hold this angle steady."
        val active = PanelFixtures.recording().copy(pinnedCue = pin)
        assertEquals(pin, PanelStatus.snapshot(active).scanGuide)
        assertNull(PanelStatus.snapshot(active.copy(capture = active.capture.copy(cameraError = true))).scanGuide)
        assertNull(PanelStatus.snapshot(PanelFixtures.saving().copy(pinnedCue = pin)).scanGuide)
    }

    @Test
    fun capturePromptsForEachMissingAngleAndLeavesStopAndWarningsAvailable() {
        val i = PanelFixtures.recording()
        fun recording(down: Boolean = false, up: Boolean = false) = PanelStatus.snapshot(
            i.copy(capture = i.capture.copy(angles = CaptureAngles(down, up), warnings = listOf("Tracking interrupted"))),
        )
        val both = recording()
        assertTrue(both.scanGuide!!.contains("floor") && both.scanGuide.contains("ceiling"))
        assertTrue(recording(down = true).scanGuide!!.startsWith("Look up"))
        assertTrue(recording(up = true).scanGuide!!.startsWith("Look down"))
        val walls = recording(down = true, up = true)
        assertTrue(walls.scanGuide!!.contains("every wall"))
        assertEquals(i.message, walls.message)
        assertEquals("Tracking interrupted", walls.warning)
        assertTrue(walls.scanning && walls.canStart)
        assertNull(PanelStatus.snapshot(PanelFixtures.ready()).scanGuide)
        assertNull(PanelStatus.snapshot(PanelFixtures.saving()).scanGuide)
        assertNull(PanelStatus.snapshot(i.copy(capture = i.capture.copy(cameraError = true))).scanGuide)
    }

    @Test
    fun aReadyHeadsetCanStartAndSignIn() {
        val s = PanelStatus.snapshot(PanelFixtures.ready())
        assertEquals(Status("scan.example.org:5173 · typed in Settings", Tone.IDLE), s.server)
        assertEquals("In use: scan.example.org:5173, typed in Settings", s.serverInUse)
        assertTrue("the typed address can be cleared", s.canClearAddress)
        assertEquals(Status("signed in as ana@example.org", Tone.OK), s.signIn)
        assertEquals(Status("left passthrough, 1280×960", Tone.OK), s.camera)
        assertEquals(Status("none yet", Tone.IDLE), s.keyframes)
        assertEquals(Status("nothing sent yet", Tone.IDLE), s.upload)
        assertEquals("grey until the server has opened a session", Status("READY", Tone.IDLE), s.badge)
        assertTrue(s.canStart)
        assertTrue(s.canSignIn)
        assertFalse(s.scanning || s.saving)
        val saved = PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 44)))
        assertEquals(Status("SAVED", Tone.OK), saved.badge)
    }

    @Test
    fun withNowhereToSendAScanStartWaits() {
        val s = PanelStatus.snapshot(PanelFixtures.noServer())
        assertEquals(Status("none saved: add one in Settings", Tone.BAD), s.server)
        assertEquals("In use: none. Type your server's address, or sign in to your Companion Account", s.serverInUse)
        assertFalse("nothing to clear", s.canClearAddress)
        assertEquals(Status("OFFLINE", Tone.BAD), s.badge)
        assertFalse(s.canStart)
        assertFalse("sign-in needs a server", s.canSignIn)
        // The local dataset is somewhere to record to.
        val local = PanelStatus.snapshot(inputs(serverAddress = "", session = null, recordLocalDataset = true))
        assertEquals(Tone.IDLE, local.server.tone)
        assertEquals(Status("READY", Tone.IDLE), local.badge)
        assertTrue(local.canStart)
        // An address that cannot be used stops Start, as onStartCapture does, even with the local dataset on.
        val refused = PanelStatus.snapshot(inputs(serverAddress = "http://scan.example.org:5173", recordLocalDataset = true))
        assertEquals(Status("address not usable: fix it in Settings", Tone.BAD), refused.server)
        assertTrue(refused.serverInUse, refused.serverInUse.startsWith("The typed address is not usable: "))
        assertEquals(Status("OFFLINE", Tone.BAD), refused.badge)
        assertFalse(refused.canStart)
        // A session that could not be opened, for a reason other than sign-in.
        val unreachable = PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.FAILED, lastError = "Could not open a session: timeout")))
        assertEquals(Status("scan.example.org:5173 · could not connect", Tone.BAD), unreachable.server)
        assertEquals(Status("OFFLINE", Tone.BAD), unreachable.badge)
    }

    @Test
    fun aServerThatAsksForSignInSaysSoOnTwoRows() {
        val s = PanelStatus.snapshot(PanelFixtures.signInNeeded())
        assertEquals(Status("scan.example.org:5173 · asks for sign-in", Tone.BAD), s.server)
        assertEquals(Status("Open Settings to sign in", Tone.BAD), s.signIn)
        assertEquals(Tone.BAD, s.upload.tone)
        assertEquals(Status("SIGN IN", Tone.BAD), s.badge)
        assertTrue(s.canSignIn)
        // Signed in already, and refused: the session expired, or the account is not on the server's list.
        val refused = PanelStatus.snapshot(PanelFixtures.signInNeeded().copy(session = PanelFixtures.ready().session))
        assertEquals(Status("Last upload refused. Check Settings or retry.", Tone.BAD), refused.signIn)
    }

    @Test
    fun anActiveSignInCodeIsNotAnOfflineNotice() {
        val code = PanelStatus.snapshot(PanelFixtures.signInCode())
        assertEquals(Status("SIGN IN", Tone.BUSY), code.badge)
        assertFalse(code.canStart)
    }

    @Test
    fun theBadgeReportsCameraProblemsEvenWithALocalDataset() {
        val local = PanelFixtures.cameraError().copy(serverAddress = "", recordLocalDataset = true)
        assertEquals(Status("NO CAMERA", Tone.BAD), PanelStatus.snapshot(local).badge)
        assertFalse(PanelStatus.snapshot(local).canStart)
        val waiting = PanelFixtures.ready().copy(startRefusal = "The camera is not open yet", cameraSize = null)
        assertEquals(Status("WAITING", Tone.BUSY), PanelStatus.snapshot(waiting).badge)
        assertFalse(PanelStatus.snapshot(waiting).canStart)
    }

    @Test
    fun anEarlierServersUploadDoesNotSetTheChosenServersSignInOrReadiness() {
        val chosen = PanelFixtures.signedInFound()
        val previous = PanelFixtures.TYPED
        for (result in listOf(
            upload(KeyframeUploader.State.FAILED, server = previous, signInRequired = true),
            upload(KeyframeUploader.State.FAILED, server = previous, lastError = "timeout"),
            upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, server = previous),
        )) {
            val s = PanelStatus.snapshot(chosen.copy(upload = result))
            assertEquals(Status("signed in as ${PanelFixtures.EMAIL}", Tone.OK), s.signIn)
            assertEquals("the chosen server has not opened a session", Status("READY", Tone.IDLE), s.badge)
            assertTrue(s.upload.value, s.upload.value.contains("lab.example.org:5173"))
        }
    }

    @Test
    fun aCameraErrorShowsOnItsRowAndStopsStart() {
        val s = PanelStatus.snapshot(PanelFixtures.cameraError())
        assertEquals("the system's words are on Details", Status("permission missing", Tone.BAD), s.camera)
        assertEquals(PanelFixtures.cameraError().capture.camera, s.details.camera)
        assertEquals(Status("NO CAMERA", Tone.BAD), s.badge)
        assertFalse(s.canStart)
        // An error after the camera opened stops Start too: no frames would come.
        val dropped = PanelStatus.snapshot(inputs(capture = capture(camera = "Camera disconnected", cameraError = true)))
        assertEquals(Status("disconnected", Tone.BAD), dropped.camera)
        assertEquals(Status("NO CAMERA", Tone.BAD), dropped.badge)
        assertFalse(dropped.canStart)
    }

    @Test
    fun whileScanningStopCanBePressedAndSignInCannot() {
        val s = PanelStatus.snapshot(PanelFixtures.recording())
        assertTrue(s.scanning)
        assertEquals(Status("${ControlPanel.DOT} REC 01:23", Tone.BAD), s.badge)
        assertEquals(Status("39 sent · 3 queued", Tone.OK), s.keyframes)
        assertEquals(Status("Sending frames", Tone.OK), s.upload)
        assertEquals(Status("scan.example.org:5173 · connected", Tone.OK), s.server)
        assertTrue("Start is Stop now", s.canStart)
        assertFalse("the browser would end the scan", s.canSignIn)
        val noFrames = PanelStatus.snapshot(inputs(capture = capture(capturing = true), upload = upload(KeyframeUploader.State.ACTIVE, "s1")))
        assertEquals(Status("0 sent · no camera frames yet", Tone.BAD), noFrames.keyframes)
        val opening = PanelStatus.snapshot(inputs(capture = capture(capturing = true), upload = upload(KeyframeUploader.State.OPENING)))
        assertEquals(Status("CONNECTING", Tone.BUSY), opening.badge)
    }

    @Test
    fun aSessionWithNoAcknowledgedFramesDoesNotClaimASavedScan() {
        val empty = inputs(upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 0))
        val s = PanelStatus.snapshot(empty)
        assertEquals(Status("NO FRAMES", Tone.BAD), s.badge)
        assertEquals(Status("No frames confirmed. Try another scan.", Tone.BAD), s.upload)
        assertTrue(s.canStart)
        assertTrue(s.canWithdraw)
    }

    @Test
    fun captureProgressCountsAcceptedFramesAndNeverClaimsSuccessBeforeFinalization() {
        assertEquals(Status("42 frames captured", Tone.OK), PanelStatus.snapshot(PanelFixtures.recording()).progress)
        assertEquals(Status("Saving your scan…", Tone.BUSY), PanelStatus.snapshot(PanelFixtures.saving()).progress)
        val done = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 8)
        fun snapshot(value: KeyframeUploader.Status) = PanelStatus.snapshot(inputs(upload = value))
        assertEquals(Status("8 frames saved", Tone.OK), snapshot(done).progress)
        assertEquals(Status("PARTIAL SAVE", Tone.BUSY), snapshot(done.copy(failed = 1)).badge)
        assertEquals(Status("No frames saved", Tone.BAD), snapshot(done.copy(sent = 0)).progress)
        assertNull(snapshot(done.copy(finalized = false)).progress)
        assertEquals(Status("Scan upload failed", Tone.BAD), snapshot(done.copy(state = KeyframeUploader.State.FAILED)).progress)
    }

    @Test
    fun aWalkTheServerNoLongerHasSaysWhatCanStillBeDone() {
        val kept = PanelFixtures.lostWalk(queued = 0).let { it.copy(upload = it.upload.copy(sessionGone = false, queued = 3)) }
        val retry = PanelStatus.snapshot(kept)
        assertTrue(retry.canRetrySave && !retry.saveAsNew)
        assertNull(retry.message)
        val some = PanelStatus.snapshot(PanelFixtures.lostWalk(queued = 3))
        assertTrue(some.saveAsNew && some.canStart && some.canWithdraw)
        assertTrue(some.message!!, some.message.startsWith(
            "The server no longer has this walk. Save as new sends the 3 photos still on this headset as a new scan."))
        assertTrue(PanelStatus.snapshot(PanelFixtures.lostWalk(queued = 1)).message!!.contains("the 1 photo still"))
        val none = PanelStatus.snapshot(PanelFixtures.lostWalk(queued = 0))
        assertTrue(!none.saveAsNew && none.canWithdraw)
        assertTrue(none.message!!, none.message.contains("Withdraw in Details clears it"))
        assertEquals(
            listOf("Retry save or withdraw this scan", "Save as new or withdraw this scan", "No longer on the server")
                .map { Status(it, Tone.BUSY) },
            listOf(retry, some, none).map { it.upload },
        )
    }

    @Test
    fun aPinchedObjectIsItsOwnQuestionOnTheConsentPageAndNamesItsServer() {
        val walk = PanelStatus.snapshot(PanelFixtures.ready()).consent
        assertEquals(ScanConsent.WORDS.title, walk.title)
        val pinched = PanelStatus.snapshot(PanelFixtures.recording().copy(identifyServer = PanelFixtures.SERVER)).consent
        assertEquals(ScanConsent.IDENTIFY_WORDS.title, pinched.title)
        assertTrue(pinched.body, pinched.body.startsWith(ScanConsent.IDENTIFY_WORDS.line))
        assertTrue(pinched.body, pinched.body.endsWith("Server: ${PanelFixtures.SERVER}"))
    }

    @Test
    fun qrRequiresAnIdleSignedOutHeadset() {
        val clean = PanelFixtures.noServer()
        assertTrue(PanelStatus.snapshot(clean).canOpenPairing)
        for (blocked in listOf(PanelFixtures.recording(), PanelFixtures.saving(), PanelFixtures.ready(),
            PanelFixtures.signedInFound(), clean.copy(signInExchanging = true), clean.copy(signInHeld = true),
            clean.copy(consentServer = PanelFixtures.SERVER), clean.copy(startWaiting = true))) {
            assertFalse(PanelStatus.snapshot(blocked).canOpenPairing)
        }
        assertEquals("Signed in", PanelStatus.snapshot(PanelFixtures.ready()).account.headline)
    }

    @Test
    fun afterStopTheScanIsSavingAndStartWaits() {
        val s = PanelStatus.snapshot(PanelFixtures.saving())
        assertTrue(s.saving)
        assertEquals(Status("SAVING", Tone.BUSY), s.badge)
        assertFalse(s.canStart)
        assertFalse(s.canSignIn)
        assertEquals(Status("43 sent · finishing the last upload", Tone.BUSY), s.keyframes)
        val saved = PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 44)))
        assertEquals(Status("Saved on scan.example.org:5173", Tone.OK), saved.upload)
        assertTrue(saved.canStart)
        val notFinalized = PanelStatus.snapshot(
            inputs(upload = upload(KeyframeUploader.State.FAILED, PanelFixtures.SESSION_ID, sent = 43, lastError = "Finalize failed: HTTP 500")),
        )
        assertEquals(Status("NOT FINALIZED", Tone.BAD), notFinalized.badge)
    }

    @Test
    fun theAccountsServerComesFirstAndTheTypedAddressIsUsedWhenItHasNone() {
        // Nothing typed: the Scan server the account lists, once it answers, and its token goes there.
        val found = PanelStatus.snapshot(PanelFixtures.signedInFound())
        assertEquals(Status("scan.example.org:5173 · from your Companion Account", Tone.IDLE), found.server)
        assertEquals(Status("signed in as ${PanelFixtures.EMAIL}", Tone.OK), found.signIn)
        assertEquals("${PanelFixtures.FOUND} (from your Companion Account on ${PanelFixtures.HUB})", found.details.server)
        assertEquals("In use: scan.example.org:5173, from your Companion Account", found.serverInUse)
        assertTrue(found.canStart)
        assertFalse("the Portal's sign-in reaches it", found.account.offerBrowser)
        // Typed as well: the account's server is still the one used, and the typed address is kept for when it has none.
        val both = PanelStatus.snapshot(PanelFixtures.signedInFoundAndTyped())
        assertEquals(Status("scan.example.org:5173 · from your Companion Account", Tone.IDLE), both.server)
        assertEquals(Status("signed in as ${PanelFixtures.EMAIL}", Tone.OK), both.signIn)
        assertEquals("In use: scan.example.org:5173, from your Companion Account, not the typed address", both.serverInUse)
        assertTrue(both.canClearAddress)
        assertFalse(both.account.offerBrowser)
        assertTrue(both.account.status, both.account.status.contains(PanelStatus.TYPED_KEPT))
        // An account that lists no Scan server: the typed address, which the Portal's token is never sent to, so the
        // browser sign-in is offered for it.
        val typed = PanelStatus.snapshot(PanelFixtures.signedInTyped())
        assertEquals(Status("lab.example.org:5173 · typed: your account lists none", Tone.IDLE), typed.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings (your account lists no Scan server)", typed.serverInUse)
        assertEquals("https://lab.example.org:5173/ (typed in Settings; your account lists no Scan server)", typed.details.server)
        assertEquals(Status("${PanelFixtures.EMAIL} · not sent to a typed address", Tone.IDLE), typed.signIn)
        assertTrue(typed.account.offerBrowser)
        assertTrue(typed.account.status, typed.account.status.contains("Your account lists no Scan server: scans go to the address typed in Settings."))
        // The account's server does not answer yet, or is being checked: the typed address meanwhile, and the page says why.
        val problem = "Your Scan server at scan.example.org:5173 does not answer from this headset."
        val silent = PanelStatus.snapshot(
            inputs(
                serverAddress = PanelFixtures.TYPED,
                session = null,
                portal = portal(PortalSignIn.State.SIGNED_IN, account = true, answering = false, scanServerProblem = problem),
            ),
        )
        assertEquals(Status("lab.example.org:5173 · typed: your account's not answering", Tone.IDLE), silent.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings (your account's Scan server does not answer)", silent.serverInUse)
        assertTrue(silent.canStart)
        assertTrue(silent.account.status, silent.account.status.contains("Until it answers, scans go to the address typed in Settings"))
        val checking = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true, answering = false)),
        )
        assertEquals(Status("lab.example.org:5173 · typed: checking your account's", Tone.IDLE), checking.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings (checking your account's Scan server)", checking.serverInUse)
        // The account's server typed as it is: the same origin, so the token goes there all the same.
        val same = PanelStatus.snapshot(PanelFixtures.signedInFound().copy(serverAddress = PanelFixtures.SERVER))
        assertEquals(Status("signed in as ${PanelFixtures.EMAIL}", Tone.OK), same.signIn)
        assertFalse(same.account.offerBrowser)
        // It is not another address set aside: neither Settings nor the account page says so.
        assertEquals("In use: scan.example.org:5173, from your Companion Account", same.serverInUse)
        assertFalse(same.account.status, same.account.status.contains(PanelStatus.TYPED_KEPT))
        // A typed address that cannot be used does not stop the account's server; with none, it is the one to fix.
        val brokenBeside = PanelStatus.snapshot(PanelFixtures.signedInFound().copy(serverAddress = "http://lab.example.org:5173"))
        assertEquals(Status("scan.example.org:5173 · from your Companion Account", Tone.IDLE), brokenBeside.server)
        assertTrue(brokenBeside.canStart)
        assertEquals("In use: scan.example.org:5173, from your Companion Account, not the typed address", brokenBeside.serverInUse)
        assertFalse("no scan could go to it", brokenBeside.account.status.contains(PanelStatus.TYPED_KEPT))
        val broken = PanelStatus.snapshot(PanelFixtures.signedInTyped().copy(serverAddress = "http://lab.example.org:5173"))
        assertEquals(Status("address not usable: fix it in Settings", Tone.BAD), broken.server)
        assertFalse(broken.canStart)
        // Signed in, and discovery has not answered yet.
        val looking = PanelStatus.snapshot(inputs(serverAddress = "", session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = null)))
        assertEquals(Status("looking for your account's…", Tone.BUSY), looking.server)
        assertEquals("In use: none yet: looking for your account's Scan server", looking.serverInUse)
        assertFalse(looking.canStart)
        assertTrue(looking.account.status, looking.account.status.contains("Looking for your Scan server…"))
        val lookingTyped = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = null)),
        )
        assertEquals(Status("lab.example.org:5173 · typed: looking for your account's", Tone.IDLE), lookingTyped.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings (looking for your account's Scan server)", lookingTyped.serverInUse)
        val notLookedUp = PanelStatus.snapshot(
            inputs(
                serverAddress = PanelFixtures.TYPED,
                session = null,
                portal = portal(
                    PortalSignIn.State.SIGNED_IN,
                    account = true,
                    found = null,
                    discoveryProblem = "Couldn't ask the CI Portal for your servers (HTTP 500).",
                ),
            ),
        )
        assertEquals(Status("lab.example.org:5173 · typed: your account's not found", Tone.IDLE), notLookedUp.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings (your account's Scan server could not be looked up)", notLookedUp.serverInUse)
        assertEquals(
            "https://lab.example.org:5173/ (typed in Settings; your account's Scan server could not be looked up)",
            notLookedUp.details.server,
        )
        // Signed out, the typed address is the only one there could be: where it came from is enough.
        val signedOut = PanelStatus.snapshot(inputs(serverAddress = PanelFixtures.TYPED, session = null))
        assertEquals(Status("lab.example.org:5173 · typed in Settings", Tone.IDLE), signedOut.server)
        assertEquals("In use: lab.example.org:5173, typed in Settings", signedOut.serverInUse)
    }

    @Test
    fun anAccountThatListsNoScanServerOrCouldNotBeAskedSaysSo() {
        val listsNone = PanelStatus.snapshot(
            inputs(
                serverAddress = "",
                session = null,
                portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = FoundServers(null, PanelFixtures.FOUND_SERVERS.memory, 0L)),
            ),
        )
        assertEquals(Status("your account lists none: add one in Settings", Tone.BAD), listsNone.server)
        assertEquals("In use: none. Your account lists no Scan server: type its address", listsNone.serverInUse)
        assertFalse(listsNone.canStart)
        assertTrue(listsNone.account.status, listsNone.account.status.contains("Your account lists no Scan server: save one in Settings."))
        assertEquals("none saved", listsNone.details.server)

        val problem = "Couldn't ask the CI Portal for your servers (HTTP 500)."
        val notAsked = PanelStatus.snapshot(
            inputs(serverAddress = "", session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = null, discoveryProblem = problem)),
        )
        assertEquals(Status("your account's not found: add one in Settings", Tone.BAD), notAsked.server)
        assertTrue(notAsked.account.status, notAsked.account.status.contains(problem))
    }

    @Test
    fun anAccountThatListsNoScanServerBesideATypedAddressThatCannotBeUsedSaysToFixIt() {
        val refused = PanelStatus.snapshot(
            inputs(
                serverAddress = "http://lab.example.org:5173",
                session = null,
                portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = FoundServers(null, PanelFixtures.FOUND_SERVERS.memory, 0L)),
            ),
        )
        val status = refused.account.status
        assertFalse("no scan goes to it", status.contains("scans go to the address typed in Settings"))
        assertTrue(status, status.contains("Your account lists no Scan server, and the address typed in Settings cannot be used: fix it there."))
        assertFalse(refused.canStart)
        assertTrue(refused.serverInUse, refused.serverInUse.startsWith("The typed address is not usable: Change http:// to https://"))
    }

    @Test
    fun startWaitsWhileASignInHeldForTheScanIsFinished() {
        // The browser's, held for the scan just saved, then being kept; the Portal's approval, held, then being kept.
        val finishing = listOf(
            inputs(signInHeld = true),
            inputs(signInKeeping = true),
            inputs(portal = portal(PortalSignIn.State.APPROVED).copy(finishing = true)),
            inputs(portal = portal(PortalSignIn.State.CHECKING, account = true).copy(finishing = true)),
        )
        for (i in finishing) {
            val s = PanelStatus.snapshot(i)
            assertFalse(s.canStart)
            assertTrue(s.finishingSignIn)
            assertFalse(s.findingServer)
        }
        // A code being asked for changes no account yet: Start starts.
        val asking = PanelStatus.snapshot(inputs(portal = portal(PortalSignIn.State.CHECKING)))
        assertTrue(asking.canStart)
        assertFalse(asking.finishingSignIn)
        // While a scan runs, Start is Stop, and nothing waits.
        val scanning = PanelStatus.snapshot(inputs(capture = capture(capturing = true), signInHeld = true))
        assertTrue(scanning.canStart)
        assertFalse(scanning.finishingSignIn)
    }

    @Test
    fun aStartThatWaitsForTheAccountsScanServerSaysSoAndCannotBePressedAgain() {
        val waiting = PanelStatus.snapshot(PanelFixtures.findingServer())
        assertTrue(waiting.findingServer)
        assertFalse(waiting.canStart)
        // Signed in, nothing typed, the look-up still out: Start can be pressed, and waits for it (StartWait).
        val lookingUp = inputs(
            serverAddress = "",
            session = null,
            portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = null).copy(lookingUp = true),
        )
        assertTrue(PanelStatus.snapshot(lookingUp).canStart)
        assertFalse(PanelStatus.snapshot(lookingUp).findingServer)
        assertFalse("once it has ended with no server, there is nowhere to send to", PanelStatus.snapshot(lookingUp.copy(portal = lookingUp.portal.copy(lookingUp = false))).canStart)
    }

    @Test
    fun aFoundServerIsUsedOnlyOnceItAnswers() {
        val checking = PanelStatus.snapshot(
            inputs(serverAddress = "", session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true, answering = false)),
        )
        assertEquals(Status("scan.example.org:5173 · checking", Tone.BUSY), checking.server)
        assertFalse("no scan goes to it yet", checking.canStart)
        assertTrue(checking.account.status, checking.account.status.contains("Checking that it answers from this headset"))
        assertTrue(checking.details.server, checking.details.server.endsWith("; checking that it answers)"))

        val problem = "Your Scan server at scan.example.org:5173 does not answer from this headset."
        val silent = PanelStatus.snapshot(
            inputs(
                serverAddress = "",
                session = null,
                portal = portal(PortalSignIn.State.SIGNED_IN, account = true, answering = false, scanServerProblem = problem),
            ),
        )
        assertEquals(Status("scan.example.org:5173 · not answering", Tone.BAD), silent.server)
        assertFalse(silent.canStart)
        assertEquals(Status("signed in as ${PanelFixtures.EMAIL}", Tone.OK), silent.signIn)
        assertTrue(silent.account.status, silent.account.status.contains(problem))
        assertTrue(silent.details.server, silent.details.server.contains("not answering from this headset"))
    }

    @Test
    fun theServerRowNamesTheServerTheScanSendsTo() {
        // Settings changed during a scan: the scan's frames still go to the server it started with, and the row says so.
        val recording = PanelStatus.snapshot(PanelFixtures.recording().copy(serverAddress = PanelFixtures.TYPED))
        assertEquals(Status("scan.example.org:5173 · connected", Tone.OK), recording.server)
        assertTrue(recording.details.upload, recording.details.upload.contains("to scan.example.org:5173"))
        // Once it is over, the row is the chosen server's, and the last scan's state is not lent to it; the Upload row, on
        // the page that holds Withdraw, names the server the scan is on, where Withdraw deletes.
        val after = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 44)),
        )
        assertEquals(Status("lab.example.org:5173 · typed in Settings", Tone.IDLE), after.server)
        assertEquals(Status("Saved on scan.example.org:5173", Tone.OK), after.upload)
        assertTrue(after.canWithdraw)
        val partly = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 40, failed = 4)),
        )
        assertEquals(Status("Saved on scan.example.org:5173 · 4 frames missing", Tone.BUSY), partly.upload)
        val notFinalized = PanelStatus.snapshot(
            inputs(
                serverAddress = PanelFixtures.TYPED,
                upload = upload(KeyframeUploader.State.FAILED, PanelFixtures.SESSION_ID, sent = 43, lastError = "Finalize failed: HTTP 500"),
            ),
        )
        assertEquals(Status("session k7d2f9a1… on scan.example.org:5173: Finalize failed: HTTP 500", Tone.BAD), notFinalized.upload)
        assertTrue(notFinalized.canWithdraw)
        // On the chosen server itself: no host to name.
        val here = PanelStatus.snapshot(
            inputs(upload = upload(KeyframeUploader.State.FAILED, PanelFixtures.SESSION_ID, sent = 43, lastError = "Finalize failed: HTTP 500")),
        )
        assertEquals(Status("Finalize failed: HTTP 500", Tone.BAD), here.upload)
        val failedElsewhere = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, upload = upload(KeyframeUploader.State.FAILED, signInRequired = true)),
        )
        assertEquals(Status("lab.example.org:5173 · typed in Settings", Tone.IDLE), failedElsewhere.server)
        assertEquals(Status("scan.example.org:5173 · sign-in required", Tone.BAD), failedElsewhere.upload)
        assertFalse("no session, so nothing to withdraw there", failedElsewhere.canWithdraw)
    }

    @Test
    fun theChoiceIsTheAccountsServerThenTheTypedAddress() {
        assertEquals(ServerChoice.NONE, ServerChoice.of("", null))
        val found = ServerChoice(ServerAddress.parse(PanelFixtures.FOUND), found = true)
        assertEquals(found, ServerChoice.of(" ", PanelFixtures.FOUND))
        assertEquals("the account's server, typed or not", found, ServerChoice.of(PanelFixtures.TYPED, PanelFixtures.FOUND))
        assertEquals(found, ServerChoice.of("http://lab.example.org", PanelFixtures.FOUND))
        // None that answers: the typed address, usable or not.
        val typed = ServerChoice.of(PanelFixtures.TYPED, null)
        assertFalse(typed.found)
        assertEquals("https://lab.example.org:5173/", typed.baseUrl.toString())
        val refused = ServerChoice.of("http://lab.example.org", null)
        assertTrue(refused.parsed is ServerAddress.Parsed.Refused)
        assertNull(refused.baseUrl)
    }

    @Test
    fun aServerThatRefusesThePortalsSignInGetsTheBrowsers() {
        val s = PanelStatus.snapshot(PanelFixtures.signedInFound().copy(portalRefused = true))
        assertEquals(Status("this server refuses it: use the browser", Tone.BAD), s.signIn)
        assertTrue(s.account.offerBrowser)
        assertTrue(s.account.offerSignOut)
        assertTrue(s.account.status, s.account.status.contains("does not take this sign-in yet"))
        // Once the browser sign-in has a session for it, that is what goes.
        val browser = PanelStatus.snapshot(
            PanelFixtures.signedInFound().copy(portalRefused = true, session = ShellSession("token", PanelFixtures.FOUND, "ana@example.org")),
        )
        assertEquals(Status("signed in as ana@example.org", Tone.OK), browser.signIn)
        assertFalse(browser.account.offerBrowser)
    }

    @Test
    fun theAccountPageFollowsTheSignIn() {
        val code = PanelStatus.snapshot(PanelFixtures.signInCode()).account
        assertEquals("Sign in to Companion", code.title)
        assertEquals("WDJB-MJHT", code.code)
        assertEquals(PanelFixtures.DEVICE_URI_COMPLETE, code.qr)
        assertEquals(PanelFixtures.DEVICE_URI, code.uri)
        assertEquals("Expires in 4:37", code.countdown)
        assertEquals("Approve this code on your phone.\n${PanelStatus.PURPOSE}", code.status)
        assertTrue(code.underWay)
        assertTrue(code.offerCode)
        assertFalse(code.offerSignOut)
        assertFalse("no server to sign in to in the browser", code.offerBrowser)

        val expired = PanelStatus.snapshot(PanelFixtures.signInExpired()).account
        assertNull(expired.code)
        assertEquals("The code expired", expired.headline)
        assertTrue(expired.problem)
        assertFalse(expired.underWay)
        assertTrue(expired.offerCode)
        assertTrue(expired.status, expired.status.startsWith("The code expired. Get a new code to try again.\n${PanelStatus.PURPOSE}"))
        assertTrue(expired.status, expired.status.endsWith("CI Portal: ${PanelFixtures.PORTAL}"))

        val denied = PanelStatus.snapshot(PanelFixtures.signInDenied()).account
        assertEquals("Sign-in declined", denied.headline)
        assertTrue(denied.problem)

        val signedIn = PanelStatus.snapshot(PanelFixtures.signedInFound()).account
        assertEquals("Companion Account", signedIn.title)
        assertEquals("Signed in", signedIn.headline)
        assertFalse(signedIn.problem)
        assertFalse(signedIn.offerCode)
        assertTrue(signedIn.offerSignOut)
        assertTrue(signedIn.status, signedIn.status.startsWith("Signed in as ${PanelFixtures.EMAIL}.\nYour Scan server: scan.example.org:5173 on ${PanelFixtures.HUB}."))

        val out = PanelStatus.snapshot(inputs(session = null, portal = portal(PortalSignIn.State.IDLE, PortalSignIn.SIGNED_OUT))).account
        assertEquals("Signed out", out.headline)
        assertTrue(out.status, out.status.contains("Use Scan QR for a code on your computer. Choose New code to approve with your phone."))
        val ended = PanelStatus.snapshot(inputs(session = null, portal = portal(PortalSignIn.State.IDLE, PortalSignIn.SESSION_ENDED))).account
        assertEquals("Your sign-in has ended", ended.headline)
        assertEquals("Checking…", PanelStatus.snapshot(inputs(portal = portal(PortalSignIn.State.CHECKING, "Getting a code…"))).account.headline)
        assertEquals("Expires in 0:05", PanelStatus.countdown(5))
        assertEquals("Expires in 5:00", PanelStatus.countdown(300))
    }

    @Test
    fun theConsentPageSaysWhatIsSentAndWhere() {
        val consent = PanelStatus.snapshot(PanelFixtures.ready()).consent
        assertEquals(ScanConsent.WORDS.title, consent.title)
        assertTrue(consent.body.startsWith(ScanConsent.WORDS.line))
        ScanConsent.WORDS.details.forEach { assertTrue(it, consent.body.contains(it)) }
        assertTrue(consent.body, consent.body.endsWith("Server: ${PanelFixtures.SERVER}/"))
    }

    @Test
    fun withdrawIsForWhatWasSentAndStartWaitsForIt() {
        assertFalse("nothing sent", PanelStatus.snapshot(PanelFixtures.ready()).canWithdraw)
        assertTrue("sending", PanelStatus.snapshot(PanelFixtures.recording()).canWithdraw)
        assertTrue("saving", PanelStatus.snapshot(PanelFixtures.saving()).canWithdraw)
        assertTrue("saved", PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.FINISHED, PanelFixtures.SESSION_ID, sent = 44))).canWithdraw)
        assertTrue("opening", PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.OPENING))).canWithdraw)
        assertFalse("never opened", PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.FAILED, lastError = "timeout"))).canWithdraw)

        val s = PanelStatus.snapshot(PanelFixtures.withdrawing())
        assertTrue(s.withdrawing)
        assertEquals(Status("WITHDRAWING", Tone.BUSY), s.badge)
        assertEquals(Status("withdrawn · deleting on the server", Tone.BUSY), s.upload)
        assertFalse(s.canStart)
        assertFalse(s.canWithdraw)
        assertEquals(Withdrawals.DELETING, s.message)
        // Still being opened: deleted once it exists, and WITHDRAWING meanwhile.
        val opening = PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.WITHDRAWN, withdrawOpening = true)))
        assertEquals(Status("WITHDRAWING", Tone.BUSY), opening.badge)
        // The delete not confirmed: said, and Start can be pressed again.
        val kept = PendingDelete("${PanelFixtures.SERVER}/", PanelFixtures.SESSION_ID, 0L, lastStatus = 503)
        val unconfirmed = Withdrawals.View(withdrawing = false, server = "${PanelFixtures.SERVER}/", unconfirmed = true, waiting = listOf(kept), message = null)
        val waiting = PanelStatus.snapshot(inputs(upload = upload(KeyframeUploader.State.WITHDRAWN), withdrawal = unconfirmed))
        assertEquals(Status("withdrawn · the delete is not confirmed yet", Tone.BUSY), waiting.upload)
        assertTrue(waiting.canStart)
        assertTrue(
            waiting.details.upload,
            waiting.details.upload.contains("Withdrawal not confirmed yet on scan.example.org:5173: a scan's frames and model (the server answered HTTP 503)"),
        )
        // Another scan's delete waiting is not this scan's: this one is confirmed.
        val older = PendingDelete("https://lab.example.org:5173/", "older", 0L, lastStatus = 401)
        val confirmed = PanelStatus.snapshot(
            inputs(upload = upload(KeyframeUploader.State.WITHDRAWN), withdrawal = unconfirmed.copy(unconfirmed = false, waiting = listOf(older))),
        )
        assertEquals(Status("withdrawn · nothing more is sent", Tone.IDLE), confirmed.upload)
        assertTrue(confirmed.details.upload, confirmed.details.upload.contains("on lab.example.org:5173: a scan's frames and model (the server asks for a sign-in)"))
        // Withdrawn on a server that is not the one chosen now: the row names it, since the delete is asked there.
        val elsewhere = PanelStatus.snapshot(
            inputs(serverAddress = PanelFixtures.TYPED, upload = upload(KeyframeUploader.State.WITHDRAWN), withdrawal = unconfirmed),
        )
        assertEquals(Status("withdrawn · the delete is not confirmed yet on scan.example.org:5173", Tone.BUSY), elsewhere.upload)
    }

    @Test
    fun theAccountCannotChangeWhileAScanRunsOrIsSaved() {
        for (inputs in listOf(PanelFixtures.recording(), PanelFixtures.saving())) {
            val account = PanelStatus.snapshot(inputs.copy(portal = portal(PortalSignIn.State.SIGNED_IN, account = true))).account
            assertFalse(account.canChange)
            assertTrue(account.status, account.status.startsWith(PanelStatus.WAIT_FOR_SCAN))
        }
        val between = PanelStatus.snapshot(PanelFixtures.signedInFound()).account
        assertTrue(between.canChange)
        assertFalse(between.status.contains(PanelStatus.WAIT_FOR_SCAN))

        // A code shown when the scan began: its three lines say when approving it takes effect, and nothing more.
        val code = PanelStatus.snapshot(
            PanelFixtures.recording().copy(portal = portal(PortalSignIn.State.SHOWING_CODE, "Approve this code on your phone.", secondsLeft = 200)),
        ).account
        assertFalse(code.canChange)
        assertEquals(PanelStatus.CODE_WAITS_FOR_SCAN, code.status)
    }

    @Test
    fun aSignInThatArrivesDuringAScanSaysItWaitsForTheScan() {
        val approved = PanelStatus.snapshot(
            PanelFixtures.recording().copy(session = null, portal = portal(PortalSignIn.State.APPROVED, PortalSignIn.APPROVED_WAITS)),
        )
        assertEquals(Status("approved: signs in once the scan is saved", Tone.BUSY), approved.signIn)
        assertEquals("Approved", approved.account.headline)
        assertFalse(approved.account.problem)
        assertTrue(approved.account.status, approved.account.status.contains(PortalSignIn.APPROVED_WAITS))
        assertFalse("no new code over an approval", approved.account.offerCode)
        assertFalse("Back, not Cancel", approved.account.underWay)
        assertTrue(approved.details.signIn, approved.details.signIn.contains("a code approved on your phone signs in once the scan is saved"))

        val held = PanelStatus.snapshot(PanelFixtures.saving().copy(session = null, signInHeld = true))
        assertTrue(held.details.signIn, held.details.signIn.contains("a browser sign-in takes effect once the scan is saved"))
        assertTrue(held.account.status, held.account.status.contains("Browser sign-in: finished. It takes effect once the scan is saved."))
    }

    @Test
    fun useBrowserIsOfferedBesideNewCodeAndSignOut() {
        // A browser sign-in for another server, a typed server, and no Companion Account yet, with a code shown.
        val withCode = PanelFixtures.signInCodeWithBrowser()
        val s = PanelStatus.snapshot(withCode).account
        assertTrue(s.offerCode)
        assertTrue(s.offerBrowser)
        assertTrue(s.offerSignOut)
        assertEquals("only what fits under the QR code", "Approve this code on your phone.\n${PanelStatus.PURPOSE}", s.status)
        // Without a code, the page says which browser sign-in Sign out also ends.
        val idle = PanelStatus.snapshot(withCode.copy(portal = portal(PortalSignIn.State.IDLE))).account
        assertTrue(idle.offerBrowser)
        assertTrue(idle.status, idle.status.contains("Browser sign-in: ${PanelFixtures.EMAIL} on a.example.org, not the server scans go to."))
    }

    @Test
    fun theConsentPageNamesTheServerItAsksAbout() {
        val asked = "https://lab.example.org:5173/"
        val consent = PanelStatus.snapshot(inputs(consentServer = asked)).consent
        assertTrue(consent.body, consent.body.endsWith("Server: $asked"))
    }

    @Test
    fun aBrowserSignInBeingFinishedIsSaidAndWaitedFor() {
        val s = PanelStatus.snapshot(inputs(session = null, signInExchanging = true))
        assertEquals(Status("finishing the sign-in…", Tone.BUSY), s.signIn)
        assertFalse(s.canSignIn)
        assertTrue(s.details.signIn, s.details.signIn.contains("finishing the browser sign-in"))
    }

    @Test
    fun theBadgeClockCountsMinutesThenHours() {
        assertEquals("00:00", PanelStatus.clock(0))
        assertEquals("01:23", PanelStatus.clock(83))
        assertEquals("59:59", PanelStatus.clock(3599))
        assertEquals("1:02:03", PanelStatus.clock(3723))
    }
}
