package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.auth.FoundApp
import com.companionintelligence.scan.quest.auth.FoundServers
import com.companionintelligence.scan.quest.auth.PortalAccount
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.capture.CaptureController
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.ScanServerClient
import com.companionintelligence.scan.quest.upload.Withdrawals
import okhttp3.HttpUrl.Companion.toHttpUrl

/** The app's state in the panel's tests: a ready headset, and the states a scan goes through from there. */
internal object PanelFixtures {
    const val SERVER = "https://scan.example.org:5173"
    const val EMAIL = "ana@example.org"
    const val SESSION_ID = "k7d2f9a1c3e4b5a6"
    const val POSE = "stamped with the predicted display time (lead 38 ms), 412 in buffer"
    const val VISION = "No model installed (put a .onnx file at /data/user/0/com.companionintelligence.scan.quest/files/models/<name>.onnx)"

    /** The app's Portal (res/values/portal.xml), as the account page names it. */
    const val PORTAL = "https://hub.ci.computer"
    const val CODE = "WDJBMJHT"
    const val DEVICE_URI = "$PORTAL/device"
    const val DEVICE_URI_COMPLETE = "$PORTAL/device?user_code=$CODE"

    /** The Scan server the Portal lists for the account, on the person's Hub. */
    const val FOUND = "https://scan.example.org:5173/"
    const val HUB = "Kitchen Hub"

    fun capture(
        camera: String = "Camera streaming",
        cameraError: Boolean = false,
        capturing: Boolean = false,
        uploading: Boolean = capturing,
        framesSeen: Int = 0,
        keyframesTaken: Int = 0,
        warnings: List<String> = emptyList(),
    ) = CaptureController.Status(
        camera = camera,
        cameraError = cameraError,
        clock = "REALTIME (boot clock, used as is)",
        capturing = capturing,
        uploading = uploading,
        framesSeen = framesSeen,
        keyframesTaken = keyframesTaken,
        framesWithoutPose = 0,
        framesDropped = 0,
        datasetFramesDropped = 0,
        epoch = 0,
        dataset = null,
        vision = VISION,
        warnings = warnings,
    )

    fun upload(
        state: KeyframeUploader.State = KeyframeUploader.State.IDLE,
        sessionId: String? = null,
        sent: Int = 0,
        queued: Int = 0,
        failed: Int = 0,
        lastError: String? = null,
        signInRequired: Boolean = false,
        withdrawOpening: Boolean = false,
        /** The server the capture sends to: the saved address, from its start. */
        server: String? = if (state == KeyframeUploader.State.IDLE) null else "$SERVER/",
    ) = KeyframeUploader.Status(
        state = state,
        sessionId = sessionId,
        sent = sent,
        queued = queued,
        skipped = 0,
        failed = failed,
        lastError = lastError,
        signInRequired = signInRequired,
        finalized = state == KeyframeUploader.State.FINISHED,
        withdrawOpening = withdrawOpening,
        server = server?.toHttpUrl(),
    )

    fun inputs(
        capture: CaptureController.Status = capture(),
        upload: KeyframeUploader.Status = upload(),
        serverAddress: String = SERVER,
        recordLocalDataset: Boolean = false,
        session: ShellSession? = ShellSession("token", "$SERVER/", EMAIL),
        signInWaiting: Boolean = false,
        cameraSize: String? = "1280×960",
        startRefusal: String? = null,
        scanSeconds: Long = 0,
        message: String? = null,
        portal: PortalSignIn.View = PortalSignIn.View.NONE,
        portalRefused: Boolean = false,
        withdrawal: Withdrawals.View = Withdrawals.View.NONE,
        consentServer: String? = null,
        signInExchanging: Boolean = false,
        signInHeld: Boolean = false,
        signInKeeping: Boolean = false,
        startWaiting: Boolean = false,
        stylus: Stylus = Stylus.OFF,
        mxInk: MxInkFinding = MxInkFinding.NONE,
    ) = PanelInputs(
        capture = capture,
        upload = upload,
        serverAddress = serverAddress,
        recordLocalDataset = recordLocalDataset,
        session = session,
        signInWaiting = signInWaiting,
        cameraSize = cameraSize,
        startRefusal = startRefusal,
        scanSeconds = scanSeconds,
        message = message,
        headPose = POSE,
        splat = "No splat shown",
        portal = portal,
        portalOrigin = PORTAL,
        portalRefused = portalRefused,
        withdrawal = withdrawal,
        consentServer = consentServer,
        signInExchanging = signInExchanging,
        signInHeld = signInHeld,
        signInKeeping = signInKeeping,
        startWaiting = startWaiting,
        stylus = stylus,
        mxInk = mxInk,
    )

    /** What discovery finds for Ana: the Scan server and the Memory on her Hub. */
    val FOUND_SERVERS = FoundServers(
        FoundApp(FOUND, HUB, "urn:ci:device:kitchen", "public"),
        FoundApp("https://memory.example.org/", HUB, "urn:ci:device:kitchen", "public"),
        0L,
    )

    /**
     * A CI Portal sign-in in [state]; signed in as Ana with the Scan server found on her Hub when [account] is, and
     * answering from the headset when [answering] is ([scanServerProblem] says why not, when it has not).
     */
    fun portal(
        state: PortalSignIn.State,
        message: String = "",
        secondsLeft: Int = 0,
        account: Boolean = false,
        found: FoundServers? = FOUND_SERVERS.takeIf { account },
        discoveryProblem: String? = null,
        answering: Boolean = true,
        scanServerProblem: String? = null,
    ) = PortalSignIn.View(
        state = state,
        message = message,
        userCode = CODE.takeIf { state == PortalSignIn.State.SHOWING_CODE },
        verificationUri = DEVICE_URI.takeIf { state == PortalSignIn.State.SHOWING_CODE },
        verificationUriComplete = DEVICE_URI_COMPLETE.takeIf { state == PortalSignIn.State.SHOWING_CODE },
        secondsLeft = secondsLeft,
        intervalSeconds = 5,
        account = if (account) PortalAccount(PORTAL, "access-token", "refresh-token", 0L, EMAIL, "Ana", "openid profile email") else null,
        canAskForCode = true,
        renewalProblem = null,
        found = found.takeIf { account },
        discoveryProblem = discoveryProblem.takeIf { account },
        scanServer = found?.scan?.url?.takeIf { account && answering },
        scanServerProblem = scanServerProblem.takeIf { account && !answering },
    )

    /** A first launch: no address, no sign-in, and the account page showing the code the Portal gave, 4:37 left. */
    fun signInCode() = inputs(
        serverAddress = "",
        session = null,
        portal = portal(PortalSignIn.State.SHOWING_CODE, "Approve this code on your phone.", secondsLeft = 277),
    )

    fun signInExpired() = inputs(
        serverAddress = "",
        session = null,
        portal = portal(PortalSignIn.State.EXPIRED, "The code expired. Get a new code to try again."),
    )

    fun signInDenied() = inputs(
        serverAddress = "",
        session = null,
        portal = portal(PortalSignIn.State.DENIED, "The sign-in was declined. Get a new code to try again."),
    )

    /** Signed in to the Companion Account with no address saved: scans go to the Scan server the Portal found. */
    fun signedInFound() = inputs(serverAddress = "", session = null, portal = portal(PortalSignIn.State.SIGNED_IN, account = true))

    /** Another Scan server, typed in Settings: one the account does not list. */
    const val TYPED = "https://lab.example.org:5173"

    /**
     * Signed in to the Companion Account, which lists no Scan server, with another server's address typed in Settings:
     * scans go there, and the Portal's token is not sent there.
     */
    fun signedInTyped() = inputs(
        serverAddress = TYPED,
        session = null,
        portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = FoundServers(null, FOUND_SERVERS.memory, 0L)),
    )

    /** Signed in, with the account's Scan server answering and another address typed in Settings: the account's is used. */
    fun signedInFoundAndTyped() = signedInFound().copy(serverAddress = TYPED)

    /**
     * The scan just saved, and the browser sign-in that finished during it being kept: Start waits for it. The message is
     * still the stop's, as the app leaves it once the scan is saved.
     */
    fun finishingSignIn() = inputs(
        capture = capture(framesSeen = 1930, keyframesTaken = 44),
        upload = upload(KeyframeUploader.State.FINISHED, SESSION_ID, sent = 44),
        message = "Capture stopped.",
        signInKeeping = true,
    )

    /**
     * Signed in, an address typed in Settings, and Start pressed while the account's Scan server is still being looked for:
     * Start waits for it rather than send the scan to the typed address.
     */
    fun findingServer() = inputs(
        serverAddress = TYPED,
        session = null,
        portal = portal(PortalSignIn.State.SIGNED_IN, account = true, found = null).copy(lookingUp = true),
        startWaiting = true,
    )

    /** Signed in, no address saved, and the Scan server the account lists does not answer from the headset. */
    fun signedInFoundSilent() = inputs(
        serverAddress = "",
        session = null,
        portal = portal(
            PortalSignIn.State.SIGNED_IN,
            account = true,
            answering = false,
            scanServerProblem = "Your Scan server at scan.example.org:5173 does not answer from this headset. It may be reachable " +
                "only on your tailnet or its own machine. The app asks again every 30 s; or save an address in Settings.",
        ),
    )

    /** A code shown, with a browser sign-in for another server and a typed address: New code, Use browser and Sign out. */
    fun signInCodeWithBrowser() = inputs(
        serverAddress = TYPED,
        session = ShellSession("token", "https://a.example.org/", EMAIL),
        portal = portal(PortalSignIn.State.SHOWING_CODE, "Approve this code on your phone.", secondsLeft = 277),
    )

    /** The account page during a scan: Sign out waits for the scan to be saved. */
    fun accountWhileScanning() = recording().copy(portal = portal(PortalSignIn.State.SIGNED_IN, account = true))

    /** Withdraw confirmed during a scan: the scan stopped, and its delete is under way. */
    fun withdrawing() = inputs(
        capture = capture(framesSeen = 1840, keyframesTaken = 42),
        upload = upload(KeyframeUploader.State.WITHDRAWN, sent = 39),
        withdrawal = Withdrawals.View(
            withdrawing = true,
            server = "$SERVER/",
            unconfirmed = true,
            waiting = listOf(com.companionintelligence.scan.quest.upload.PendingDelete("$SERVER/", SESSION_ID, 0L)),
            message = Withdrawals.DELETING,
        ),
        message = Withdrawals.DELETING,
    )

    /** Server saved, signed in, camera streaming, nothing sent yet. */
    fun ready() = inputs()

    /** Ready, with Settings' Stylus row on [stylus]: a Logitech MX Ink in that hand. */
    fun stylus(stylus: Stylus) = inputs(stylus = stylus)

    /** Ready, Settings' Stylus row on [stylus], and the MX Ink layer active and finding the stylus in [hand]. */
    fun mxInkFound(stylus: Stylus, hand: Hand) =
        inputs(stylus = stylus, mxInk = MxInkFinding(active = true, left = hand == Hand.LEFT, right = hand == Hand.RIGHT))

    fun noServer() = inputs(serverAddress = "", session = null)

    /** The server answered 401 when the scan opened its session. */
    fun signInNeeded() = inputs(
        session = null,
        upload = upload(KeyframeUploader.State.FAILED, lastError = ScanServerClient.SIGN_IN_MESSAGE, signInRequired = true),
    )

    fun cameraError() = inputs(
        capture = capture(camera = "Camera permission missing: Lacking privileges to access camera service", cameraError = true),
        cameraSize = null,
        startRefusal = "The camera is not open yet",
        message = "Camera permission was not granted, so nothing can be captured. Grant it in Settings → Apps.",
    )

    fun withMessage() = inputs(
        capture = capture(warnings = listOf("1280×960 was not offered; using 1280×1024")),
        cameraSize = "1280×1024",
        message = "Saved $SERVER/",
    )

    /** A scan 1 min 23 s in, 42 keyframes taken and 39 of them sent. */
    fun recording() = inputs(
        capture = capture(capturing = true, framesSeen = 1840, keyframesTaken = 42),
        upload = upload(KeyframeUploader.State.ACTIVE, sessionId = SESSION_ID, sent = 39, queued = 3),
        startRefusal = "A capture is already running",
        scanSeconds = 83,
        message = "Capturing, uploading to scan.example.org",
    )

    /** A walk kept on the headset that the server answers it no longer has, with [queued] photos it never confirmed. */
    fun lostWalk(queued: Int) = inputs(
        upload = upload(KeyframeUploader.State.FAILED, sessionId = SESSION_ID, sent = 41, queued = queued)
            .copy(canRetrySave = true, sessionGone = true),
    )

    /** Just stopped: the last keyframe and the finalize are on their way. */
    fun saving() = inputs(
        capture = capture(framesSeen = 1930, keyframesTaken = 44),
        upload = upload(KeyframeUploader.State.FINALIZING, sessionId = SESSION_ID, sent = 43, queued = 1),
        message = "Capture stopped.",
    )
}
