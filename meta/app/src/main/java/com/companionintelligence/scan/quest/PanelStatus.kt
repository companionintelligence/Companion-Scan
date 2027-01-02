package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.ControlPanel.Status
import com.companionintelligence.scan.quest.ControlPanel.Tone
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.capture.CaptureAngles
import com.companionintelligence.scan.quest.capture.CaptureController
import com.companionintelligence.scan.quest.capture.CaptureSweep
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.KeyframeUploader.State
import com.companionintelligence.scan.quest.upload.ServerAddress
import com.companionintelligence.scan.quest.upload.Withdrawals
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.Locale

/** The app's state as the panel needs it: ImmersiveActivity reads it every quarter second, PanelStatus words it. */
internal data class PanelInputs(
    val capture: CaptureController.Status,
    val upload: KeyframeUploader.Status,
    /** The server address as saved in Settings, "" when none is. */
    val serverAddress: String,
    val recordLocalDataset: Boolean,
    /** The browser sign-in's session (QuestSignIn), for the server that issued it. */
    val session: ShellSession?,
    /** True while a browser sign-in waits for the browser to hand back. */
    val signInWaiting: Boolean,
    /** The camera stream's size, such as "1280×960", once the camera has opened; null before. */
    val cameraSize: String?,
    /** Why a scan could not start now (CaptureController.refusal), or null when it could. */
    val startRefusal: String?,
    /** How long the running scan has run, in seconds. */
    val scanSeconds: Long,
    /** The latest action's result, or null. */
    val message: String?,
    val headPose: String,
    val splat: String,
    /** The CI Portal sign-in (PortalSignIn.view): a code, the account, and the Scan server found for it. */
    val portal: PortalSignIn.View = PortalSignIn.View.NONE,
    /** The Portal's origin, named on the account page. */
    val portalOrigin: String = "",
    /** True when the found Scan server refused the Portal's token in this run (SessionBearer): it gets the browser sign-in. */
    val portalRefused: Boolean = false,
    /** The withdrawals' deletes: the latest one's, those no server has confirmed yet, and what the latest came to. */
    val withdrawal: Withdrawals.View = Withdrawals.View.NONE,
    /** The server the consent page asks about (ScanStarts.asking): Allow grants it, so the page names it. */
    val consentServer: String? = null,
    /** The server the consent page asks about for a pinched object's picture, during a walk; it is then worded for that. */
    val identifyServer: String? = null,
    /** A browser sign-in's return is being traded for a session (QuestSignIn.exchanging). */
    val signInExchanging: Boolean = false,
    /** A browser sign-in finished while a scan ran or was saved, and waits for it to be saved (QuestSignIn.holding). */
    val signInHeld: Boolean = false,
    /** The browser sign-in held for a scan is being kept, now that the scan is saved (ImmersiveActivity.keepHeldSignIn). */
    val signInKeeping: Boolean = false,
    /** A Start waits for the account's Scan server to be found, or for a sign-in to be finished (StartWait). */
    val startWaiting: Boolean = false,
    /** Settings' Stylus row: the main page's help line says how a stylus presses, and which hand the panel follows. */
    val stylus: Stylus = Stylus.OFF,
    val panelWrist: Hand = Hand.LEFT,
    /** What the MX Ink layer says of the stylus (MxInkFinding.of): where it is held, ahead of [stylus]'s hand. */
    val mxInk: MxInkFinding = MxInkFinding.NONE,
    /** Manual sign-in can finish without asking the wearer for camera access. */
    val cameraNeedsAction: Boolean = false,
    /** One protected guest walk. Signed-in grants keep the existing disclosure and version. */
    val guestRecovery: Boolean = false,
    val mode: WalkMode = WalkMode.SERVER,
    val pinnedCue: String? = null,
)

/**
 * Words the panel's state ([ControlPanel.Snapshot]) from [PanelInputs], as Companion Scan's Unity `ScanStatusView` words
 * its rows: a short value for each part of the scan and a tone for its icon, so the state never rests on colour alone.
 * The Companion Account page is worded as Unity's AccountPage words its own, and the consent page from ScanConsent.
 * Plain Kotlin, so the wording is tested on the JVM and the screenshot test draws the app's own sentences.
 */
internal object PanelStatus {
    /** Keep the camera and current account usable without showing the previous walk's receipts or diagnostics. */
    internal fun withoutReview(i: PanelInputs): PanelInputs = i.copy(
        capture = i.capture.copy(
            capturing = false, uploading = false, framesSeen = 0, keyframesTaken = 0, framesWithoutPose = 0,
            framesDropped = 0, datasetFramesDropped = 0, dataset = null, vision = "No active scan",
            warnings = emptyList(), angles = CaptureAngles(), sweep = CaptureSweep(), liveTags = emptyList(), tagState = null,
        ),
        upload = KeyframeUploader.Status(
            state = when (i.upload.state) {
                State.OPENING, State.ACTIVE, State.FINALIZING -> State.FINALIZING
                else -> State.IDLE
            },
            sessionId = null, sent = 0, queued = 0, skipped = 0, failed = 0,
            lastError = null, signInRequired = false, finalized = false,
        ),
    )

    fun signedInPrompt(cameraNeedsAction: Boolean) = if (cameraNeedsAction)
        "Signed in. Enable the camera, then select Start scan."
    else "Signed in. Select Start scan when you're ready."

    fun snapshot(i: PanelInputs): ControlPanel.Snapshot {
        val c = i.capture
        val u = i.upload
        // The account's server once it has answered from this headset (PortalSignIn.discover), else the typed address.
        val choice = ServerChoice.of(i.serverAddress, i.portal.scanServer.takeIf { i.portal.account != null })
        val parsed = choice.parsed
        val server = choice.baseUrl
        val saving = !c.capturing && u.state == State.FINALIZING
        val withdrawing = i.withdrawal.withdrawing || u.withdrawOpening
        // ImmersiveActivity.startNow's checks, so a Start that can be pressed starts (at once, or once StartWait lets it),
        // and a camera in error, which would start a scan that gets no frames.
        val sending = u.state == State.OPENING || u.state == State.ACTIVE || u.state == State.FINALIZING
        // Signed in, the account's Scan server not known yet, and a look-up for it out: a Start waits for it (StartWait).
        val lookingUp = i.portal.account != null && i.portal.scanServer == null && i.portal.lookingUp
        val somewhere = i.mode == WalkMode.LOCAL || server != null || lookingUp || (i.mode == WalkMode.SERVER && parsed == null && i.recordLocalDataset)
        // A sign-in held for a scan is being kept: the account is about to change, so Start waits for it (StartWait).
        val finishing = !c.capturing && (i.signInHeld || i.signInKeeping || i.portal.finishing)
        val idle = !c.capturing && !sending && !withdrawing && !finishing && !i.startWaiting && somewhere
        val savedWalk = !c.capturing && !withdrawing && u.state == State.FINISHED && u.finalized && u.sent > 0
        val sign = SignIns(i, choice)
        return ControlPanel.Snapshot(
            badge = if (i.mode == WalkMode.LOCAL && !c.capturing && !saving && !withdrawing) Status("LOCAL", Tone.IDLE) else badge(i, parsed, server, saving, withdrawing),
            progress = progress(i, saving, withdrawing),
            canOpenPairing = !c.capturing && !sending && !withdrawing && !finishing && !i.startWaiting &&
                !i.signInExchanging && i.consentServer == null && i.portal.state != PortalSignIn.State.CHECKING &&
                i.portal.account == null && i.session == null,
            server = serverRow(i, choice),
            signIn = signInRow(i, sign),
            camera = cameraRow(i),
            keyframes = if (i.mode == WalkMode.LOCAL && c.capturing) Status("On headset · no frames sent", Tone.OK)
                else keyframesRow(c, u, saving),
            upload = if (i.mode == WalkMode.LOCAL) Status("Local · no walk uploads", Tone.IDLE) else uploadRow(i, server, withdrawing),
            roomReceipt = u.room?.message?.takeIf { savedWalk },
            savedWalk = savedWalk,
            canRetrySave = u.canRetrySave && !c.capturing,
            saveAsNew = u.canSaveAsNew && !c.capturing,
            tags = tagsRow(c),
            message = when {
                u.cleanupFailed -> "Could not remove the local copy. Check headset storage."
                u.storageBlocked -> "Storage full or unavailable. Stop and check the saved count."
                u.canSaveAsNew && !c.capturing -> {
                    val photos = if (u.queued == 1) "the 1 photo" else "the ${u.queued} photos"
                    "The server no longer has this walk. Save as new sends $photos still on this headset as a new scan. " +
                        "To delete instead, choose Withdraw in Details."
                }
                u.canRetrySave && u.sessionGone && !c.capturing ->
                    "The server no longer has this walk, and none of its photos are left on this headset. " +
                        "Withdraw in Details clears it, and deletes any scan the server made from it."
                else -> i.message
            },
            warning = c.warnings.firstOrNull(),
            scanGuide = when {
                !c.capturing || c.cameraError || withdrawing -> null
                else -> i.pinnedCue ?: c.sweep.nextView(c.angles)
            },
            scanning = c.capturing,
            saving = saving,
            canStart = c.capturing || (idle && (u.canRetrySave || (!i.cameraNeedsAction && i.startRefusal == null && !c.cameraError))),
            canEnableCamera = idle && !u.canRetrySave && (i.cameraNeedsAction || c.cameraError),
            startIssue = when {
                c.capturing || saving || withdrawing || finishing || i.startWaiting -> null
                u.canRetrySave -> null
                !somewhere -> ControlPanel.StartIssue.SERVER
                sending -> ControlPanel.StartIssue.SENDING
                i.cameraNeedsAction -> null
                c.cameraError -> ControlPanel.StartIssue.CAMERA
                i.startRefusal != null && i.cameraSize == null -> ControlPanel.StartIssue.OPENING
                i.startRefusal != null -> ControlPanel.StartIssue.CALIBRATION
                else -> null
            },
            finishingSignIn = finishing,
            findingServer = !c.capturing && i.startWaiting && !finishing,
            // Opening the browser pauses the app, and a pause ends a scan, so the browser sign-in waits for the scan and
            // its upload; and for a return still being finished.
            canSignIn = server != null && !c.capturing && !saving && !i.signInExchanging,
            serverInUse = serverInUse(i, choice),
            canClearAddress = i.serverAddress.isNotBlank(),
            details = ControlPanel.Details(
                server = serverLine(i, choice),
                camera = c.camera,
                signIn = signInLine(i, sign),
                headPose = i.headPose,
                capture = captureLine(c),
                upload = uploadLine(u, i.withdrawal),
                dataset = c.dataset ?: if (i.recordLocalDataset) "on, starts with the capture" else "off",
                vision = c.vision,
                splat = i.splat,
                warnings = c.warnings,
            ),
            // The account the scan is sent as must not change under it: New code and Sign out wait for it to be saved.
            account = account(i, sign, canChange = !c.capturing && !sending),
            consent = i.identifyServer?.let { consent(ScanConsent.IDENTIFY_WORDS, it) }
                ?: consent(if (i.guestRecovery) ScanConsent.GUEST_WORDS else ScanConsent.WORDS, i.consentServer ?: server?.toString()),
            canWithdraw = !withdrawing && canWithdraw(u),
            withdrawing = withdrawing,
            stylus = i.stylus,
            panelWrist = i.panelWrist,
            stylusHand = i.stylus.heldHand(i.mxInk),
            mxInkFound = i.mxInk.found(i.stylus.hand),
        )
    }

    /**
     * Withdraw can be pressed while a scan is being sent (its session opening, its frames going, its finalize) and after,
     * while the session it sent is known, as Unity's ScanCapture.CanWithdraw: Withdraw deletes what this headset sent.
     */
    private fun canWithdraw(u: KeyframeUploader.Status) = when (u.state) {
        State.OPENING, State.ACTIVE, State.FINALIZING -> true
        State.FINISHED, State.FAILED -> u.sessionId != null || u.canRetrySave
        State.IDLE, State.WITHDRAWN -> false
    }

    /** Which sign-in reaches the chosen server: the browser's session for it, or the Portal's token. */
    private class SignIns(i: PanelInputs, val choice: ServerChoice) {
        val account = i.portal.account
        private val server = choice.baseUrl
        /** The browser sign-in's session is for the chosen server. */
        val browserHere = i.session != null && server != null && SessionBearer.sameOrigin(server, i.session.server)
        /**
         * The chosen server is on the origin of the one the Portal found for the account, the only origin its token goes to
         * (SessionBearer): found, or typed in Settings as the same server.
         */
        private val portalReaches = account != null && server != null &&
            i.portal.scanServer?.let { SessionBearer.sameOrigin(server, it) } == true
        /** The Portal's token goes to the chosen server, which has not refused it. */
        val portalHere = portalReaches && !i.portalRefused
        /** The chosen server refused the Portal's token, even renewed. */
        val portalRefused = portalReaches && i.portalRefused
        /** A typed address the Portal's token does not go to. */
        val typedElsewhere = server != null && !choice.found && !portalReaches
        /** Use browser is offered: a server is chosen that neither sign-in reaches yet. */
        val offerBrowser = choice.baseUrl != null && !browserHere && !portalHere
        val who: String = account?.let { it.email ?: it.name } ?: "your Companion Account"
    }

    /**
     * The badge, in the words and order of Unity's `ScanApp.RefreshBadge`: while a scan runs (or is withdrawn) what it is
     * doing, otherwise whether one can start. Only a session on the chosen server can turn READY green. The Upload row
     * keeps the previous scan's result even when the next scan is going elsewhere.
     */
    private fun badge(i: PanelInputs, parsed: ServerAddress.Parsed?, server: HttpUrl?, saving: Boolean, withdrawing: Boolean): Status {
        val c = i.capture
        val u = i.upload
        return when {
            u.cleanupFailed -> Status("CHECK STORAGE", Tone.BAD)
            u.storageBlocked && c.capturing -> Status("STORAGE FULL", Tone.BAD)
            withdrawing -> Status("WITHDRAWING", Tone.BUSY)
            c.capturing && u.state == State.OPENING -> Status("CONNECTING", Tone.BUSY)
            // Unity's recording tone is its red.
            c.capturing -> Status("${ControlPanel.DOT} REC ${clock(i.scanSeconds)}", Tone.BAD)
            saving -> Status("SAVING", Tone.BUSY)
            i.portal.state == PortalSignIn.State.SHOWING_CODE -> Status("SIGN IN", Tone.BUSY)
            server == null && !(parsed == null && i.recordLocalDataset) -> Status("OFFLINE", Tone.BAD)
            u.canRetrySave -> Status("ON HEADSET", Tone.BUSY)
            i.cameraNeedsAction -> Status("CAMERA OFF", Tone.IDLE)
            c.cameraError -> Status("NO CAMERA", Tone.BAD)
            i.startRefusal != null -> Status("WAITING", Tone.BUSY)
            server == null || u.server != server -> Status("READY", Tone.IDLE)
            u.state == State.FAILED && u.sessionId != null -> Status("NOT FINALIZED", Tone.BAD)
            u.signInRequired -> Status("SIGN IN", Tone.BAD)
            u.state == State.FAILED -> Status("OFFLINE", Tone.BAD)
            u.state == State.FINISHED && u.sent == 0 -> Status("NO FRAMES", Tone.BAD)
            u.state == State.FINISHED && u.finalized && u.sent > 0 ->
                Status(if (u.failed == 0) "SAVED" else "PARTIAL SAVE", if (u.failed == 0) Tone.OK else Tone.BUSY)
            else -> Status("READY", if (u.sessionId != null) Tone.OK else Tone.IDLE)
        }
    }

    /** A scan's running time as the badge shows it: 01:23, or 1:02:03 past an hour. */
    fun clock(seconds: Long): String {
        val s = seconds.coerceAtLeast(0)
        return if (s >= 3600) {
            String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
        } else {
            String.format(Locale.ROOT, "%02d:%02d", s / 60, s % 60)
        }
    }

    /** The account page's countdown, as Unity's: "Expires in 4:59". */
    fun countdown(seconds: Int): String {
        val s = seconds.coerceAtLeast(0)
        return String.format(Locale.ROOT, "Expires in %d:%02d", s / 60, s % 60)
    }

    private fun serverRow(i: PanelInputs, choice: ServerChoice): Status {
        val u = i.upload
        // While a scan is being sent, the row names the server its frames go to, which Withdraw deletes on, whatever
        // Settings or the Portal say now.
        val sending = u.state == State.OPENING || u.state == State.ACTIVE || u.state == State.FINALIZING
        if (sending && u.server != null) return uploadState(hostName(u.server), u) ?: Status("${hostName(u.server)} · connecting", Tone.BUSY)
        val server = choice.baseUrl
        if (choice.parsed == null) {
            val portal = i.portal
            val listed = portal.found?.scan?.takeIf { portal.account != null }
            return when {
                i.recordLocalDataset -> Status("none saved: scans stay on the headset", Tone.IDLE)
                portal.account == null -> Status("none saved: add one in Settings", Tone.BAD)
                // Found, but not used until it answers from this headset.
                listed != null && portal.scanServerProblem != null -> Status("${place(listed.url)} · not answering", Tone.BAD)
                listed != null -> Status("${place(listed.url)} · checking", Tone.BUSY)
                portal.discoveryProblem != null -> Status("your account's not found: add one in Settings", Tone.BAD)
                portal.found == null -> Status("looking for your account's…", Tone.BUSY)
                else -> Status("your account lists none: add one in Settings", Tone.BAD)
            }
        }
        if (server == null) return Status("address not usable: fix it in Settings", Tone.BAD)
        val name = hostName(server)
        // The uploader's state is the server it last sent to: it says something about this one only when it is this one.
        if (u.server == server) uploadState(name, u)?.let { return it }
        // Where the address in use came from, and why the typed one while the account is signed in, in the row's few words;
        // Settings and Details say it in full.
        if (choice.found) return Status("$name · $FROM_ACCOUNT", Tone.IDLE)
        return Status("$name · " + (typedWhy(i)?.let { "typed: ${it.short}" } ?: TYPED), Tone.IDLE)
    }

    /**
     * Settings' line under the address, two lines at most: the Scan server in use and where its address came from, and why
     * when it is the typed one, as Unity's Settings says "Scan server" and "From". The account page says that a typed
     * address is kept while the account's server is in use ([TYPED_KEPT]).
     */
    private fun serverInUse(i: PanelInputs, choice: ServerChoice): String {
        val server = choice.baseUrl
        if (server != null) {
            // The account's own server, typed as it is, is not another address set aside.
            val aside = i.serverAddress.isNotBlank() && typedServer(i) != server
            if (choice.found) return "In use: ${hostName(server)}, $FROM_ACCOUNT" + if (aside) ", not the typed address" else ""
            return "In use: ${hostName(server)}, $TYPED" + (typedWhy(i)?.let { " (${it.full})" } ?: "")
        }
        (choice.parsed as? ServerAddress.Parsed.Refused)?.let { return "The typed address is not usable: ${it.reason}" }
        val portal = i.portal
        val listed = portal.found?.scan?.takeIf { portal.account != null }
        return when {
            i.recordLocalDataset -> "In use: none, so scans stay on the headset"
            portal.account == null -> "In use: none. Type your server's address, or sign in to your Companion Account"
            listed != null && portal.scanServerProblem != null -> "In use: none. Your account's Scan server at ${place(listed.url)} does not answer"
            listed != null -> "In use: none yet: checking your account's Scan server at ${place(listed.url)}"
            portal.discoveryProblem != null -> "In use: none. Your account's Scan server could not be looked up"
            portal.found == null -> "In use: none yet: looking for your account's Scan server"
            else -> "In use: none. Your account lists no Scan server: type its address"
        }
    }

    /** The address typed in Settings when one is and it can be used; null otherwise. */
    private fun typedServer(i: PanelInputs): HttpUrl? =
        i.serverAddress.takeIf { it.isNotBlank() }?.let { (ServerAddress.parse(it) as? ServerAddress.Parsed.Ok)?.baseUrl }

    /**
     * Why the typed address is in use although the Companion Account is signed in: in [full] for Settings and Details, and
     * in the Server row's [short] words, which fit beside a host and port at the row's least text size.
     */
    private enum class TypedWhy(val full: String, val short: String) {
        NOT_ANSWERING("your account's Scan server does not answer", "your account's not answering"),
        CHECKING("checking your account's Scan server", "checking your account's"),
        NOT_LOOKED_UP("your account's Scan server could not be looked up", "your account's not found"),
        LOOKING("looking for your account's Scan server", "looking for your account's"),
        NONE_LISTED("your account lists no Scan server", "your account lists none"),
    }

    /** Why the typed address is in use although the Companion Account is signed in; null when it is not signed in. */
    private fun typedWhy(i: PanelInputs): TypedWhy? {
        val portal = i.portal
        if (portal.account == null) return null
        val listed = portal.found?.scan
        return when {
            listed != null && portal.scanServerProblem != null -> TypedWhy.NOT_ANSWERING
            listed != null -> TypedWhy.CHECKING
            portal.discoveryProblem != null -> TypedWhy.NOT_LOOKED_UP
            portal.found == null -> TypedWhy.LOOKING
            else -> TypedWhy.NONE_LISTED
        }
    }

    /** What the uploader knows of the server it sends to, named [name]; null when it knows nothing yet. */
    private fun uploadState(name: String, u: KeyframeUploader.Status): Status? = when {
        u.signInRequired -> Status("$name · asks for sign-in", Tone.BAD)
        u.state == State.OPENING -> Status("$name · connecting", Tone.BUSY)
        // A session opened, so the server answered; a later failure is the Upload row's.
        u.sessionId != null -> Status("$name · connected", Tone.OK)
        u.state == State.FAILED -> Status("$name · could not connect", Tone.BAD)
        else -> null
    }

    /** The Details page's server line: the address in use, where it came from, and why. */
    private fun serverLine(i: PanelInputs, choice: ServerChoice): String {
        val server = choice.baseUrl
        if (server != null) {
            if (!choice.found) return "$server ($TYPED" + (typedWhy(i)?.let { "; ${it.full}" } ?: "") + ")"
            val device = i.portal.found?.scan?.deviceName?.takeIf { it.isNotBlank() }
            return "$server ($FROM_ACCOUNT" + (device?.let { " on $it" } ?: "") + ")"
        }
        return when (val parsed = choice.parsed) {
            null -> i.portal.found?.scan?.takeIf { i.portal.account != null }?.let { listed ->
                "${listed.url} (found by your Companion Account" + (listed.deviceName.takeIf { it.isNotBlank() }?.let { " on $it" } ?: "") +
                    "; " + (if (i.portal.scanServerProblem != null) "not answering from this headset" else "checking that it answers") + ")"
            } ?: "none saved"
            is ServerAddress.Parsed.Refused -> "${i.serverAddress} is not usable: ${parsed.reason}"
            is ServerAddress.Parsed.Ok -> parsed.baseUrl.toString()
        }
    }

    private fun signInRow(i: PanelInputs, sign: SignIns): Status {
        val portal = i.portal
        val refusedHere = i.upload.signInRequired && i.upload.server != null && i.upload.server == sign.choice.baseUrl
        return when {
            // 401 with a sign-in (it expired, or the server does not take it) or 403 (not on the server's list).
            refusedHere && (sign.browserHere || sign.portalHere) -> Status("Last upload refused. Check Settings or retry.", Tone.BAD)
            refusedHere -> Status("Open Settings to sign in", Tone.BAD)
            sign.browserHere -> Status(i.session?.email?.let { "signed in as $it" } ?: "signed in", Tone.OK)
            sign.portalHere -> Status("signed in as ${sign.who}", Tone.OK)
            sign.portalRefused -> Status("this server refuses it: use the browser", Tone.BAD)
            i.signInExchanging -> Status("finishing the sign-in…", Tone.BUSY)
            portal.state == PortalSignIn.State.SHOWING_CODE -> Status("enter the code on your phone", Tone.BUSY)
            portal.state == PortalSignIn.State.APPROVED -> Status("approved: signs in once the scan is saved", Tone.BUSY)
            portal.state == PortalSignIn.State.CHECKING -> Status("checking…", Tone.BUSY)
            i.signInWaiting -> Status("waiting for the browser", Tone.BUSY)
            // The Portal's token goes only to the server it found, never to a typed one (SessionBearer).
            sign.account != null && sign.choice.baseUrl != null -> Status("${sign.who} · not sent to a typed address", Tone.IDLE)
            sign.account != null -> Status("signed in as ${sign.who}", Tone.OK)
            i.session != null && sign.choice.baseUrl != null -> Status("for another server: sign in again", Tone.BUSY)
            else -> Status("not signed in (only if the server asks)", Tone.IDLE)
        }
    }

    /** The Details page's and Settings' sign-in line: each sign-in the app holds, and whether it reaches the chosen server. */
    private fun signInLine(i: PanelInputs, sign: SignIns): String {
        val parts = mutableListOf<String>()
        when {
            sign.account != null -> parts += "Companion Account ${sign.who}" + when {
                sign.portalHere -> ", sent to this server"
                sign.portalRefused -> ", refused by this server: use the browser sign-in"
                sign.choice.baseUrl != null -> ", not sent to a typed address"
                else -> ""
            }
            i.portal.state == PortalSignIn.State.SHOWING_CODE -> parts += "a code waits for approval on your phone"
            i.portal.state == PortalSignIn.State.APPROVED -> parts += "a code approved on your phone signs in once the scan is saved"
            i.portal.state == PortalSignIn.State.CHECKING -> parts += "checking with the ${PortalSignIn.LABEL}"
        }
        val session = i.session
        when {
            sign.browserHere -> parts += "browser sign-in" + (session?.email?.let { " as $it" } ?: "") + " for this server"
            session != null -> parts += "browser sign-in for another server; sign in again for this one"
        }
        if (i.signInExchanging) parts += "finishing the browser sign-in" else if (i.signInWaiting) parts += "waiting for the browser"
        if (i.signInHeld) parts += "a browser sign-in takes effect once the scan is saved"
        return if (parts.isEmpty()) "not signed in (needed only when the server has sign-in on)" else parts.joinToString("; ")
    }

    /**
     * The Companion Account page, in the words of Unity's AccountPage (Refresh, Headline, Details) and its Portal sign-in:
     * while a code is shown, the code, the QR code, the address and the time left; otherwise a headline and the details.
     * This app adds the Scan server the account lists, and the browser sign-in for a server the Portal's sign-in does not
     * reach.
     */
    private fun account(i: PanelInputs, sign: SignIns, canChange: Boolean): ControlPanel.Account {
        val v = i.portal
        val signedIn = v.account != null
        val code = v.state == PortalSignIn.State.SHOWING_CODE && !v.userCode.isNullOrEmpty()
        val lines = mutableListOf<String>()
        val offerCode = !signedIn && v.state in OFFER_CODE
        val offerSignOut = (signedIn && v.state != PortalSignIn.State.CHECKING) || i.session != null
        if (code) {
            // Three lines fit under the QR code at the least size, as on Unity's page: what to do and where the sign-in
            // goes; or, while a scan runs or is saved, when an approval takes effect (PortalSignIn.tick holds the polls).
            if (canChange) {
                lines += v.message
                lines += PURPOSE
            } else {
                lines += CODE_WAITS_FOR_SCAN
            }
        } else {
            if (!canChange && (offerCode || offerSignOut)) lines += WAIT_FOR_SCAN
            when (v.state) {
                PortalSignIn.State.SIGNED_IN -> {
                    lines += "Signed in as ${sign.who}."
                    lines += v.message
                    v.renewalProblem?.let { lines += it }
                    lines += foundLines(i, sign)
                    lines += PURPOSE
                }
                PortalSignIn.State.IDLE -> {
                    lines += v.message
                    if (!offerSignOut) lines += "Use Scan QR for a code on your computer. Choose New code to approve with your phone."
                    lines += PURPOSE
                }
                else -> {
                    lines += v.message
                    if (v.state == PortalSignIn.State.EXPIRED || v.state == PortalSignIn.State.DENIED) lines += PURPOSE
                }
            }
            browserLine(i, sign)?.let { lines += it }
            if (i.portalOrigin.isNotEmpty()) lines += "${PortalSignIn.LABEL}: ${i.portalOrigin}"
        }
        val headline = when (v.state) {
            PortalSignIn.State.CHECKING -> "Checking…"
            PortalSignIn.State.APPROVED -> "Approved"
            PortalSignIn.State.SIGNED_IN -> "Signed in"
            PortalSignIn.State.EXPIRED -> "The code expired"
            PortalSignIn.State.DENIED -> "Sign-in declined"
            PortalSignIn.State.FAILED -> "Couldn't sign in"
            PortalSignIn.State.IDLE, PortalSignIn.State.SHOWING_CODE -> when (v.message) {
                PortalSignIn.SIGNED_OUT -> "Signed out"
                PortalSignIn.SESSION_ENDED -> "Your sign-in has ended"
                else -> "Not signed in"
            }
        }
        val underWay = v.state == PortalSignIn.State.CHECKING || code
        return ControlPanel.Account(
            title = if (v.state == PortalSignIn.State.SIGNED_IN || (v.state == PortalSignIn.State.IDLE && i.session != null)) SIGNED_IN_TITLE else SIGN_IN_TITLE,
            code = if (code) PortalSignIn.groupCode(v.userCode) else null,
            qr = if (code) v.verificationUriComplete ?: v.verificationUri else null,
            uri = if (code) v.verificationUri else null,
            countdown = if (code) countdown(v.secondsLeft) else null,
            headline = if (v.state == PortalSignIn.State.IDLE && i.session != null) "Signed in" else headline,
            problem = v.state == PortalSignIn.State.FAILED || v.state == PortalSignIn.State.EXPIRED || v.state == PortalSignIn.State.DENIED,
            status = lines.filter { it.isNotEmpty() }.joinToString("\n"),
            underWay = underWay,
            offerCode = offerCode,
            canAskForCode = v.canAskForCode,
            offerSignOut = offerSignOut,
            offerBrowser = sign.offerBrowser,
            canChange = canChange,
        )
    }

    /** What the account page says about the Scan server the account lists, and which server scans go to. */
    private fun foundLines(i: PanelInputs, sign: SignIns): List<String> {
        val found = i.portal.found
        val scan = found?.scan
        val lines = mutableListOf<String>()
        when {
            scan != null -> {
                val on = scan.deviceName.takeIf { it.isNotBlank() }?.let { " on $it" } ?: ""
                lines += when {
                    i.portal.scanServer != null -> "Your Scan server: ${place(scan.url)}$on."
                    i.portal.scanServerProblem != null -> i.portal.scanServerProblem
                    else -> "Your Scan server: ${place(scan.url)}$on. Checking that it answers from this headset…"
                }
                when {
                    sign.portalRefused -> lines += "It does not take this sign-in yet: Use browser signs in there."
                    sign.typedElsewhere ->
                        lines += "Until it answers, scans go to the address typed in Settings, which this sign-in is not sent to."
                    // Another server typed in Settings, one scans could go to: the account's own, typed, is not kept aside.
                    sign.choice.found && typedServer(i)?.let { it != sign.choice.baseUrl } == true -> lines += "$TYPED_KEPT."
                }
            }
            i.portal.discoveryProblem != null -> lines += i.portal.discoveryProblem
            found != null && typedServer(i) != null -> lines += "Your account lists no Scan server: scans go to the address typed in Settings."
            // Typed, but not an address a scan can go to: Settings says why.
            found != null && i.serverAddress.isNotBlank() ->
                lines += "Your account lists no Scan server, and the address typed in Settings cannot be used: fix it there."
            found != null -> lines += "Your account lists no Scan server: save one in Settings."
            else -> lines += "Looking for your Scan server…"
        }
        return lines
    }

    /** The browser sign-in's line on the account page, when there is one or one is waiting. */
    private fun browserLine(i: PanelInputs, sign: SignIns): String? {
        val session = i.session
        return when {
            session != null -> {
                val host = session.server.toHttpUrlOrNull()?.let(::hostName) ?: session.server
                "Browser sign-in: " + (session.email ?: "signed in") + " on $host" + if (sign.browserHere) "." else ", not the server scans go to."
            }
            i.signInHeld -> "Browser sign-in: finished. It takes effect once the scan is saved."
            i.signInWaiting -> "Browser sign-in: waiting for the browser."
            else -> null
        }
    }

    /**
     * The consent page: ScanConsent's words, then the server the frames would go to, as Unity's RefreshConsent ends: the one
     * the page asks about, which Allow grants, while it asks.
     */
    private fun consent(words: ScanConsent.Words, server: String?): ControlPanel.Consent {
        val body = (listOf(words.line) + words.details + "Server: ${server ?: "not usable (Settings says why)"}").joinToString("\n")
        return ControlPanel.Consent(words.title, body)
    }

    private fun cameraRow(i: PanelInputs): Status {
        val c = i.capture
        return when {
            i.cameraNeedsAction -> Status("off", Tone.IDLE)
            // The camera's messages read "Camera <what went wrong>: <the system's words>". The row's label says "Camera",
            // the row keeps what went wrong, and Details has the system's words, as the Upload row leaves the server's.
            c.cameraError -> Status(c.camera.removePrefix("Camera ").substringBefore(": ").replaceFirstChar { it.lowercaseChar() }, Tone.BAD)
            i.cameraSize != null -> Status("left passthrough, ${i.cameraSize}", Tone.OK)
            else -> Status("not open yet", Tone.IDLE)
        }
    }

    /** Keep the first detections in model order. Never carry object names into the stopped summary. */
    private fun tagsRow(c: CaptureController.Status): Status? {
        val state = c.tagState ?: return null
        if (!c.capturing || c.cameraError || c.liveTags.isEmpty()) return Status(state, Tone.IDLE)
        val labels = c.liveTags.map { it.trim() }.filter { it.isNotEmpty() }.distinctBy { it.lowercase(Locale.ROOT) }
        if (labels.isEmpty()) return Status(state, Tone.IDLE)
        val shown = labels.take(3)
        val more = labels.size - shown.size
        return Status(shown.joinToString(" · ") + if (more > 0) "  +$more" else "", Tone.OK)
    }

    /** The headline counts what was captured until the server confirms how much was actually saved. */
    private fun progress(i: PanelInputs, saving: Boolean, withdrawing: Boolean): Status? {
        val c = i.capture
        val u = i.upload
        fun frames(count: Int) = if (count == 1) "1 frame" else "$count frames"
        return when {
            withdrawing -> Status("Removing this scan…", Tone.BUSY)
            c.capturing && c.cameraError -> Status("Check the camera", Tone.BAD)
            c.capturing && !c.uploading -> Status("Recording on this headset", Tone.OK)
            c.capturing && c.keyframesTaken == 0 -> Status("Waiting for a clear view…", Tone.BUSY)
            c.capturing -> Status("${frames(c.keyframesTaken)} captured", Tone.OK)
            saving -> Status("Saving your scan…", Tone.BUSY)
            u.canRetrySave -> Status("Scan waiting to save", Tone.BUSY)
            u.state == State.FAILED -> Status("Scan upload failed", Tone.BAD)
            u.state == State.FINISHED && u.sent == 0 -> Status("No frames saved", Tone.BAD)
            u.state == State.FINISHED && u.finalized && u.sent > 0 ->
                Status("${frames(u.sent)} saved", if (u.failed > 0) Tone.BUSY else Tone.OK)
            else -> null
        }
    }

    private fun keyframesRow(c: CaptureController.Status, u: KeyframeUploader.Status, saving: Boolean): Status {
        val counts = buildString {
            if (!c.capturing) append("${c.keyframesTaken} taken · ")
            append("${u.sent} sent")
            if (u.queued > 0) append(" · ${u.queued} queued")
            if (u.failed > 0) append(" · ${u.failed} failed")
        }
        return when {
            c.capturing && !c.uploading -> Status("none: no server, local dataset only", Tone.IDLE)
            c.capturing && c.framesSeen == 0 -> Status("${u.sent} sent · no camera frames yet", Tone.BAD)
            c.capturing -> Status(counts, if (u.failed > 0) Tone.BUSY else Tone.OK)
            saving -> Status("${u.sent} sent · finishing the last upload", Tone.BUSY)
            c.keyframesTaken > 0 || u.sent > 0 -> Status(counts, Tone.IDLE)
            else -> Status("none yet", Tone.IDLE)
        }
    }

    private fun uploadRow(i: PanelInputs, server: HttpUrl?, withdrawing: Boolean): Status {
        val u = i.upload
        val id = u.sessionId?.let { if (it.length > SHORT_ID) it.take(SHORT_ID) + "…" else it }
        // The scan's server is named when it is not the one chosen now: Withdraw, on this page, deletes there, and a
        // withdrawal's delete is asked there.
        val elsewhere = u.server?.takeIf { it != server }?.let { " on ${hostName(it)}" } ?: ""
        return when (u.state) {
            State.IDLE -> Status(if (server == null && i.recordLocalDataset) "local dataset only" else "nothing sent yet", Tone.IDLE)
            State.OPENING -> Status("opening a session", Tone.BUSY)
            State.ACTIVE -> when {
                u.storageBlocked -> Status("Photo not saved. Check storage.", Tone.BAD)
                u.holdingPhotos -> Status("On headset · retry after Stop", Tone.BUSY)
                u.scanFull -> Status("Scan full · Stop to save it", Tone.BUSY)
                else -> Status("Sending frames", Tone.OK)
            }
            State.FINALIZING -> Status("Waiting for server confirmation", Tone.BUSY)
            State.FINISHED -> when {
                !u.finalized -> Status("Waiting for server confirmation", Tone.BUSY)
                u.sent == 0 -> Status("No frames confirmed$elsewhere. Try another scan.", Tone.BAD)
                u.room != null -> {
                    val partial = if (u.failed > 0) " · ${u.failed} frames missing" else ""
                    Status("Scan saved$elsewhere · ${u.room.message}$partial",
                        if (u.room.complete && u.failed == 0) Tone.OK else Tone.BUSY)
                }
                u.failed > 0 -> Status("Saved$elsewhere · ${u.failed} frames missing", Tone.BUSY)
                else -> Status("Saved on ${u.server?.let(::hostName) ?: "the server"}", Tone.OK)
            }
            // The Sign-in row says what to do; the server's own words are on Details.
            State.FAILED -> {
                if (u.canRetrySave) return Status(when {
                    u.canSaveAsNew -> "Save as new or withdraw this scan"
                    u.sessionGone -> "No longer on the server"
                    else -> "Retry save or withdraw this scan"
                }, Tone.BUSY)
                val why = if (u.signInRequired) "refused: sign in, then scan again" else u.lastError ?: "the upload failed"
                val failure = when {
                    u.server == null || u.server == server -> why
                    id != null -> "session $id$elsewhere: $why"
                    u.signInRequired -> "${hostName(u.server)} · sign-in required"
                    else -> "${hostName(u.server)} · $why"
                }
                Status(failure, Tone.BAD)
            }
            // The message under the rows says what the delete came to, in the server's words.
            State.WITHDRAWN -> when {
                u.cleanupFailed -> Status("Local removal incomplete", Tone.BAD)
                withdrawing -> Status("withdrawn · deleting " + (if (elsewhere.isEmpty()) "on the server" else elsewhere.trim()), Tone.BUSY)
                i.withdrawal.unconfirmed -> Status("withdrawn · the delete is not confirmed yet$elsewhere", Tone.BUSY)
                else -> Status("withdrawn · nothing more is sent", Tone.IDLE)
            }
        }
    }

    private fun captureLine(c: CaptureController.Status) = buildString {
        append(if (c.capturing) "running" else "stopped")
        append(" — frames seen ${c.framesSeen}, keyframes ${c.keyframesTaken}, epoch ${c.epoch}")
        if (c.framesWithoutPose > 0) append(", no pose for ${c.framesWithoutPose}")
        if (c.framesDropped > 0) append(", dropped ${c.framesDropped}")
        if (c.datasetFramesDropped > 0) append(", dataset frames dropped ${c.datasetFramesDropped} (the writer fell behind)")
        c.clock?.let { append("\nCamera clock: $it") }
    }

    private fun uploadLine(u: KeyframeUploader.Status, w: Withdrawals.View) = buildString {
        append(u.state.name.lowercase())
        u.server?.let { append(" — to ${hostName(it)}") }
        u.sessionId?.let { append(" — session $it") }
        append(" — sent ${u.sent}, queued ${u.queued}, skipped ${u.skipped}, failed ${u.failed}")
        if (u.finalized) append(", finalized")
        u.room?.let { append("\n${it.message}") }
        u.lastError?.let { append("\n$it") }
        // Every delete still waiting, by server, as Unity's PendingWithdrawalStore.Describe lists them.
        Withdrawals.describe(w.waiting, w.framesOnly)?.let { append("\n$it") }
    }

    /** host, or host:port when the port is not the scheme's own. */
    private fun hostName(url: HttpUrl) = if (url.port == HttpUrl.defaultPort(url.scheme)) url.host else "${url.host}:${url.port}"

    /** [url] (a base address) as [hostName] names it. */
    private fun place(url: String) = url.toHttpUrlOrNull()?.let(::hostName) ?: url

    /** A session id longer than this is cut on the main page; Details shows it whole. */
    private const val SHORT_ID = 8

    /** Unity's AccountPage.Title and SignedInTitle. */
    const val SIGN_IN_TITLE = "Sign in to Companion"
    const val SIGNED_IN_TITLE = "Companion Account"

    /**
     * What signing in does in this app, as Unity's Scan says its own (ScanApp.AccountPurpose): the Portal's sign-in goes
     * only to the Scan server the account lists (SessionBearer).
     */
    const val PURPOSE = "Scan for Quest sends this sign-in only to the Scan server your account lists, with each upload and delete."

    /** On the account page while a scan runs or is saved: New code and Sign out wait for it. */
    const val WAIT_FOR_SCAN = "New code and Sign out wait until the scan is saved: it is sent as the account it began with."

    /**
     * Under a code shown while a scan runs or is saved: the code is still polled, and an approval is held until the scan is
     * saved (PortalSignIn.tick), so approving it before it runs out is enough.
     */
    const val CODE_WAITS_FOR_SCAN = "Approving this code signs in once the scan is saved: the scan is sent as the account it began with."

    /** Where the Scan server in use came from: the Companion Account lists it, or its address was typed in Settings. */
    const val FROM_ACCOUNT = "from your Companion Account"
    const val TYPED = "typed in Settings"

    /** A typed address while the account's Scan server is in use, as Unity's TypedAddressKeptNotice says it. */
    const val TYPED_KEPT = "The typed address is kept: scans go there while your account lists no Scan server that answers"

    /** The states in which New code is offered, as Unity's AccountPage offers it. */
    private val OFFER_CODE = setOf(
        PortalSignIn.State.SHOWING_CODE,
        PortalSignIn.State.EXPIRED,
        PortalSignIn.State.DENIED,
        PortalSignIn.State.IDLE,
        PortalSignIn.State.FAILED,
    )
}
