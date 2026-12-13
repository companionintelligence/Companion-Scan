package com.companionintelligence.scan.quest

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.QuestSignIn
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.SignInReturn
import com.companionintelligence.scan.quest.capture.CaptureController
import com.companionintelligence.scan.quest.capture.PassthroughCamera
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PoseClock
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.pose.PoseTimeSource
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.splat.SplatSource
import com.companionintelligence.scan.quest.splat.SplatViewer
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.ScanServerClient
import com.companionintelligence.scan.quest.upload.ServerAddress
import com.companionintelligence.scan.quest.upload.Withdrawals
import com.companionintelligence.scan.quest.vision.OnnxVisionModel
import com.meta.spatial.core.Entity
import com.meta.spatial.core.Pose
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.Query
import com.meta.spatial.core.SpatialFeature
import com.meta.spatial.core.SpatialSDKExperimentalAPI
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.ReferenceSpace
import com.meta.spatial.splat.SpatialSDKExperimentalSplatAPI
import com.meta.spatial.splat.SplatFeature
import com.meta.spatial.toolkit.AppSystemActivity
import com.meta.spatial.toolkit.AvatarBody
import com.meta.spatial.toolkit.AvatarSystem
import com.meta.spatial.toolkit.Controller
import com.meta.spatial.toolkit.ControllerType
import com.meta.spatial.toolkit.DpDisplayOptions
import com.meta.spatial.toolkit.Panel
import com.meta.spatial.toolkit.PanelRegistration
import com.meta.spatial.toolkit.QuadShapeOptions
import com.meta.spatial.toolkit.Transform
import com.meta.spatial.toolkit.UIPanelSettings
import com.meta.spatial.toolkit.ViewPanelRegistration
import com.meta.spatial.vr.LocomotionSystem
import com.meta.spatial.vr.VRFeature
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The immersive activity: passthrough on, one panel, and the capture pipeline.
 *
 * The render loop's only capture work is [samplePose]: read `Scene.getViewerPose()` once per frame, stamp it
 * (pose/Clocks.kt) and put it in the ring buffer. Camera frames, JPEG encoding, the local dataset's files, the
 * model and HTTP run on their own threads (CaptureController, KeyframeUploader, SplatViewer); the main thread
 * keeps only small work such as preferences and the panel's text.
 *
 * Locomotion is switched off and the reference space is STAGE, so the scene stays fixed to the room and the
 * viewer pose is a physical head pose; thumbstick movement would otherwise shift every later pose.
 *
 * Sign-in, two kinds. The Companion Account (auth/PortalSignIn): a code from the CI Portal, approved on the person's phone,
 * whose token goes to the Scan server the Portal finds for the account; the panel opens its page at a first launch with no
 * sign-in and no address. The browser sign-in (auth/QuestSignIn), for a server the Portal's sign-in does not reach: the
 * panel opens the server's sign-in in the system browser, and the server's return,
 * com.companionintelligence.scan.quest://auth?code=…&state=…, comes back here through the manifest's intent filter. The
 * activity is singleTask, so a return while it runs arrives in [onNewIntent], and one that starts the app from cold in the
 * intent [onCreate] sees.
 *
 * Consent (ScanConsent) is asked on the panel before a scan's first frame leaves the headset, per server and account.
 * Withdraw stops the scan and deletes what it sent (KeyframeUploader.withdraw, Withdrawals). Not yet run on a headset.
 */
class ImmersiveActivity : AppSystemActivity(), ControlPanel.Actions {
    private lateinit var settings: AppSettings
    private val poses = PoseRingBuffer()
    private val epochs = EpochTracker()
    private val uploader = KeyframeUploader(log = { Log.i(TAG, "[upload] $it") }, warn = { m, e -> Log.w(TAG, "[upload] $m", e) })
    private val panel = ControlPanel(this)
    private val main = Handler(Looper.getMainLooper())
    /** The sign-ins' own calls: a browser return's exchange, the Portal's code, polls, discovery, revocation, sign-out. */
    private val signInIo = Executors.newSingleThreadExecutor { r -> Thread(r, "sign-in") }
    /** The Portal's re-asks of a found Scan server that has not answered (every 30 s), apart from the sign-in calls. */
    private val probes = Executors.newSingleThreadExecutor { r -> Thread(r, "scan-server-probes") }
    private val deletes = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "withdrawals") }

    /** A browser sign-in held during a scan is being kept on [signInIo]: one at a time. */
    private val keepingHeld = AtomicBoolean(false)

    /** The CI Portal's own calls (the code, its polls, renewals, discovery, revocation): no interceptor, so no Scan sign-in goes there. */
    private val portalHttp by lazy { ScanServerClient.httpsOnlyClientBuilder().build() }

    /** The Companion Account sign-in, at the Portal this build names (res/values/portal.xml), as client companion-unity-scan. */
    private val portal by lazy {
        PortalSignIn(
            store = settings,
            http = portalHttp,
            portal = getString(R.string.portal_url).toHttpUrl(),
            deviceName = "${Build.MANUFACTURER} ${Build.MODEL}",
            devicePlatform = "Android ${Build.VERSION.RELEASE} / API-${Build.VERSION.SDK_INT}",
            io = signInIo,
            log = { Log.i(TAG, "[portal] $it") },
            probes = probes,
            // Read on the sign-in thread when a poll comes back: an approval during a scan is held until it is saved.
            scanBusy = { ::capture.isInitialized && scanBusy() },
        )
    }

    /**
     * Every request to a Scan server carries a sign-in when there is one for it (SessionBearer): the browser sign-in's
     * session for the server that issued it, else the Portal's token for the server the Portal found. Another host gets none.
     */
    private val http by lazy { ScanServerClient.httpsOnlyClientBuilder().addInterceptor(SessionBearer(settings, portal)).build() }
    private val signIn by lazy { QuestSignIn(settings, http) }
    private val consent by lazy { ScanConsent(settings) }
    /** Start's consent gate and what Withdraw reaches: the current or last scan's session and consent. */
    private val starts by lazy { ScanStarts(consent, uploader) }

    /**
     * Start's wait: a Start pressed while a sign-in held for a scan is being kept, or while the account's Scan server is
     * being looked for, waits for it, then starts with the choice of that moment ([startNow]).
     */
    private val startWait by lazy {
        StartWait(
            clockMs = { SystemClock.uptimeMillis() },
            now = {
                StartWait.Now(
                    finishing = signIn.holding() || keepingHeld.get() || portal.finishing(),
                    signedIn = portal.signedIn(),
                    serverFound = portal.foundScanServer() != null,
                    lookingUp = portal.lookingUp(),
                    typedUsable = settings.serverAddress.isNotBlank() && ServerAddress.parse(settings.serverAddress) is ServerAddress.Parsed.Ok,
                )
            },
            start = ::startNow,
        )
    }
    private val withdrawals by lazy {
        Withdrawals(
            store = settings,
            clientFor = { server -> (ServerAddress.parse(server) as? ServerAddress.Parsed.Ok)?.baseUrl?.let { ScanServerClient(it, http) } },
            schedule = { delayMs, task -> deletes.schedule(task, delayMs, TimeUnit.MILLISECONDS) },
            log = { Log.i(TAG, "[withdraw] $it") },
            warn = { m, e -> Log.w(TAG, "[withdraw] $m", e) },
        )
    }
    private lateinit var vision: OnnxVisionModel
    private lateinit var capture: CaptureController
    private lateinit var camera: PassthroughCamera
    private lateinit var splats: SplatViewer

    private var panelEntity: Entity? = null
    private val panelFollower = HandPanelFollower(PANEL_HEIGHT_M)
    private var lastPanelMs = 0L
    private var lastPanelLogMs = 0L

    /** Settings' Stylus row as it is now (AppSettings.stylus): which hand the panel follows, and which presses it. */
    private var stylus = Stylus.OFF

    /** The MX Ink layer as the app reads it (MxInk.kt), once a frame ([readMxInk]): it can find the stylus's hand. */
    private val mxInk: MxInkSource = MxInkLayer
    /** The layer's state at the last frame; null before the first, so the first is logged. */
    private var mxInkState: MxInkState? = null
    private var mxInkReading: MxInkReading? = null
    private var mxInkFinding = MxInkFinding.NONE

    /** The hands the panel had at the last frame, so it is placed afresh over a new one; null before the first. */
    private var panelHands: PanelHands? = null

    /** The app's changes to the hands' direct touch, so each can be given back (DirectTouchKeeper). */
    private val directTouch = DirectTouchKeeper()
    private var lastStylusLogMs = 0L

    /** Every button each hand's Controller has had down since the last [stylus] log line (logStylus). */
    private var leftButtonsSeen = 0
    private var rightButtonsSeen = 0

    private var ticks = 0L
    private var lastUiMs = 0L
    /** When the running scan started (SystemClock.elapsedRealtime), for the badge's clock. */
    private var scanStartedMs = 0L

    /**
     * How many of the Portal's discoveries had ended at the last panel update: one more means the Scan server its token
     * goes to is known (or known not to answer), so the deletes waiting for it go again.
     */
    private var discoveriesSeen = 0

    /** The latest action's result, on the panel under the status rows. Setting it ends [splatMessage] and [withdrawalMessage]. */
    private var message: String? = null
        set(value) {
            field = value
            splatMessage = false
            withdrawalMessage = false
        }

    /** True after Withdraw: the panel then shows the withdrawal's own message, as the delete goes, until another action leaves one. */
    private var withdrawalMessage = false

    /**
     * True after a splat button: the panel then shows the splat viewer's own status as the message, as it changes
     * (downloading, loading, showing), until another action leaves a message.
     */
    private var splatMessage = false
    private var lastPose: RigidPose? = null
    private var lastPoseNs = 0L
    private var poseSource: PoseTimeSource? = null
    private var displayLeadMs = 0.0

    @OptIn(SpatialSDKExperimentalSplatAPI::class)
    override fun registerFeatures(): List<SpatialFeature> = listOf(
        VRFeature(this, handMicrogestureLocomotion = false),
        SplatFeature(spatialContext, systemManager),
    )

    /**
     * A hand-sized panel, Companion Scan's Unity hand panel's size (ScanApp.HandPanelSize, 300 by 260 mm), so the two
     * apps' panels match: [PANEL_WIDTH_M] by [PANEL_HEIGHT_M] laid out at [PANEL_WIDTH_DP] by [PANEL_HEIGHT_DP]
     * (2,000 dp a metre, 2 dp a Unity millimetre) at DpDisplayOptions' default 288 dpi, so text stays sharp at arm's
     * length. Until 2026-12-05 it was 0.9 by 1.2 m, too large to use over a hand.
     */
    override fun registerPanels(): List<PanelRegistration> = listOf(
        ViewPanelRegistration(
            R.id.control_panel,
            { _, context -> panel.build(context, settings) },
            {
                UIPanelSettings(
                    shape = QuadShapeOptions(width = PANEL_WIDTH_M.toFloat(), height = PANEL_HEIGHT_M.toFloat()),
                    display = DpDisplayOptions(width = PANEL_WIDTH_DP, height = PANEL_HEIGHT_DP),
                )
            },
        ),
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        settings = AppSettings(this)
        stylus = settings.stylus
        super.onCreate(savedInstanceState)
        vision = OnnxVisionModel(File(filesDir, "models"))
        capture = CaptureController(poses, epochs, uploader, vision)
        camera = PassthroughCamera(this, capture)
        splats = SplatViewer(File(filesDir, "splats"), getExternalFilesDir("splats"), http, main)
        uploader.onWithdrawn = { client, sessionId ->
            if (sessionId != null) withdrawals.withdraw(client.baseUrl.toString(), sessionId) else withdrawals.nothingSent()
        }
        val portalSignedIn = settings.portalAccount != null
        // No sign-in and no address: the Companion Account page. It asks the Portal for a code by itself only at the first
        // such launch; later it waits for New code, so launches do not spend the Portal's ten codes in ten minutes.
        if (!portalSignedIn && settings.session == null && settings.serverAddress.isBlank()) {
            panel.openAccount(ControlPanel.Page.MAIN)
            if (!settings.accountOffered) {
                settings.accountOffered = true
                portal.begin()
            }
        }
        // A browser sign-in's return first: its one-time code lapses within a minute, and the one sign-in thread would
        // otherwise run the discovery before it.
        finishSignIn(intent)
        // The Scan server the account lists may have moved since the last launch. The deletes a withdrawal left go once
        // that discovery has ended (snapshot) when the Portal's token may be the one they need, at once otherwise. A Start
        // meanwhile waits for it (StartWait).
        portal.lookUp()
        if (!portalSignedIn) withdrawals.resume()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        finishSignIn(intent)
    }

    override fun onSceneReady() {
        super.onSceneReady()
        scene.setReferenceSpace(ReferenceSpace.STAGE)
        scene.enablePassthrough(true)
        systemManager.tryFindSystem<LocomotionSystem>()?.enableLocomotion(false)
        showControllerModels()
        // Not grabbable: it follows a hand (updatePanel), and a grab would fight that.
        panelEntity = Entity.create(listOf(Panel(R.id.control_panel), Transform(Pose(Vector3(0f, 1.3f, 0.9f)))))
        openCameraIfPermitted(askIfMissing = true)
    }

    override fun onSceneTick() {
        super.onSceneTick()
        samplePose()
        ticks++
        readMxInk()
        updatePanel()
        val now = SystemClock.uptimeMillis()
        if (now - lastUiMs >= UI_PERIOD_MS) {
            lastUiMs = now
            // Held while a scan runs or is saved: a code approved meanwhile, or a browser sign-in that finished, would sign in
            // another account for the rest of a scan that consented to neither. Both wait in memory and take effect once the
            // scan is saved; a found server's re-asks wait too. A shown code is still polled, so its approval is not lost.
            val busy = scanBusy()
            portal.tick(hold = busy)
            if (!busy) keepHeldSignIn()
            startWait.tick()
            panel.render(snapshot())
        }
    }

    override fun onResume() {
        super.onResume()
        if (::camera.isInitialized) openCameraIfPermitted(askIfMissing = false)
    }

    override fun onPause() {
        // A Start that waits is forgotten: a pause ends a scan, so it must not start one on its own once the app is back.
        startWait.cancel()
        // The camera is not available in the background; a running capture ends and is finalized.
        if (::capture.isInitialized) {
            capture.stop()
            uploader.finish()
            camera.close()
        }
        super.onPause()
    }

    override fun onDestroy() {
        if (::capture.isInitialized) {
            capture.shutdown()
            camera.shutdown()
            splats.shutdown()
            vision.close()
        }
        uploader.close()
        signInIo.shutdownNow()
        probes.shutdownNow()
        // The deletes not confirmed yet are kept (AppSettings) and asked for again at the next launch.
        deletes.shutdownNow()
        super.onDestroy()
    }

    override fun onRecenter(isUserInitiated: Boolean) {
        super.onRecenter(isUserInitiated)
        epochs.bump(SystemClock.elapsedRealtimeNanos())
        panelFollower.reset()
        Log.i(TAG, "recenter (user=$isUserInitiated); epoch is now ${epochs.current()}")
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_CAMERA) return
        if (checkSelfPermission(HEADSET_CAMERA) == PackageManager.PERMISSION_GRANTED) {
            camera.open()
        } else {
            message = "Camera permission was not granted, so nothing can be captured. Grant it in Settings → Apps."
        }
    }

    // ── Panel actions (main thread) ─────────────────────────────────────────────────────────────────────────

    /**
     * Save, or Clear (an empty [text]). The Scan server the Companion Account lists comes first (ServerChoice), so while it
     * is in use another saved address is kept for when the account lists none that answers, and the message says so; the
     * account's own server, saved as it is, is simply saved.
     */
    override fun onSaveAddress(text: String) {
        val accountServer = portal.foundScanServer()
        if (text.isBlank()) {
            settings.serverAddress = ""
            message = if (accountServer != null) {
                "Address cleared: scans go to the Scan server your Companion Account lists"
            } else {
                "Address cleared"
            }
            return
        }
        message = when (val parsed = ServerAddress.parse(text)) {
            is ServerAddress.Parsed.Ok -> {
                settings.serverAddress = parsed.baseUrl.toString()
                val aside = accountServer != null &&
                    (ServerAddress.parse(accountServer) as? ServerAddress.Parsed.Ok)?.baseUrl != parsed.baseUrl
                if (aside) {
                    "Saved ${parsed.baseUrl}: scans go there while your Companion Account lists no Scan server that answers"
                } else {
                    "Saved ${parsed.baseUrl}"
                }
            }
            is ServerAddress.Parsed.Refused -> parsed.reason
        }
    }

    /**
     * The Companion Account page, opened from Settings: it asks for a code unless signed in. Not while a scan runs or is
     * saved, when a sign-in would change the account the rest of the scan is sent as, which never consented.
     */
    override fun onOpenAccount() {
        if (!scanBusy()) portal.begin()
    }

    override fun onNewCode() {
        if (scanBusy()) return
        portal.newCode()
    }

    override fun onCancelSignIn() {
        portal.cancel()
    }

    /**
     * Signs out of both: the Portal's sign-in is forgotten and its refresh token revoked (PortalSignIn.signOut); the
     * browser sign-in's session is forgotten and the Scan server told (POST /authenticate/logout, which clears its cookie;
     * the token itself lapses within seven days); a browser sign-in still waiting for the browser is dropped.
     */
    override fun onSignOut() {
        // The panel offers it only between scans: the rest of a scan, and its finalize, go with the sign-in it began with.
        if (scanBusy()) {
            message = "Sign out once the scan is saved"
            return
        }
        val session = settings.session
        portal.signOut()
        signIn.dropHeld()
        settings.session = null
        settings.pending = null
        if (session != null) {
            signInIo.execute {
                val base = (ServerAddress.parse(session.server) as? ServerAddress.Parsed.Ok)?.baseUrl ?: return@execute
                val told = ScanServerClient(base, http).logout(session.token)
                Log.i(TAG, "browser sign-in: the Scan server " + if (told) "signed it out" else "could not be told (the token lapses on its own)")
            }
        }
        message = "Signed out"
    }

    /** Use browser: the chosen Scan server's own sign-in, in the system browser. */
    override fun onBrowserSignIn() {
        val server = choice().baseUrl
        if (server == null) {
            message = "Save your server's https:// address first, then sign in"
            return
        }
        val url = signIn.begin(server)
        if (url == null) {
            message = "Couldn't keep the sign-in on this headset (Android Keystore), so the browser was not opened. Try again."
            return
        }
        message = try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "Sign in in the browser. The app finishes the sign-in when the browser hands back."
        } catch (e: ActivityNotFoundException) {
            "No browser on this headset opens the sign-in page"
        }
    }

    /**
     * Finishes a sign-in whose return is [intent]'s address, on a background thread (one HTTPS call). Any other intent is
     * ignored. One that comes back while a scan runs or is saved is held, and kept once the scan is saved ([keepHeldSignIn]).
     */
    private fun finishSignIn(intent: Intent?) {
        val url = intent?.dataString ?: return
        if (!url.startsWith(SignInReturn.PREFIX)) return
        signInIo.execute {
            val result = signIn.finish(url) { scanBusy() }
            val text = when (result) {
                is QuestSignIn.Finished.SignedIn -> "Signed in${result.email?.let { " as $it" } ?: ""}"
                is QuestSignIn.Finished.Held ->
                    "Signed in${result.email?.let { " as $it" } ?: ""} in the browser: it takes effect once the scan is saved"
                is QuestSignIn.Finished.Failed -> result.reason
                QuestSignIn.Finished.Ignored -> null
            }
            // The deletes that waited for a sign-in may go through now.
            if (result is QuestSignIn.Finished.SignedIn) withdrawals.resume()
            if (text != null) main.post { message = text }
        }
    }

    /**
     * Keeps a browser sign-in held during the scan, now that it is saved, on the sign-in thread (the Keystore). Start waits
     * meanwhile ([keepingHeld], StartWait); a scan that began all the same keeps it held for that scan in turn.
     */
    private fun keepHeldSignIn() {
        if (!signIn.holding() || !keepingHeld.compareAndSet(false, true)) return
        signInIo.execute {
            try {
                when (val result = signIn.keepHeld { scanBusy() }) {
                    is QuestSignIn.Finished.SignedIn -> {
                        withdrawals.resume()
                        val text = "Signed in${result.email?.let { " as $it" } ?: ""}: the scan is saved"
                        // Said only while no scan runs: the message line is a running scan's own.
                        main.post { if (!scanBusy()) message = text }
                    }
                    is QuestSignIn.Finished.Failed -> main.post { message = result.reason }
                    else -> Unit
                }
            } finally {
                keepingHeld.set(false)
            }
        }
    }

    /**
     * Start, or the consent page's Allow: starts now, or waits for a sign-in being finished or for the account's Scan
     * server to be found, then starts with the choice of that moment (StartWait, [startNow]).
     */
    override fun onStartCapture() {
        startWait.press()
    }

    /** Starts a scan to the Scan server chosen now (ServerChoice), as the sign-in that reaches it, once its consent is given. */
    private fun startNow() {
        val local = settings.recordLocalDataset
        var client: ScanServerClient? = null
        when (val parsed = choice().parsed) {
            is ServerAddress.Parsed.Ok -> client = ScanServerClient(parsed.baseUrl, http)
            is ServerAddress.Parsed.Refused -> {
                message = parsed.reason
                return
            }
            null -> if (!local) {
                // Signed in, what is missing is the account's server, not a sign-in: Settings says why it is not in use.
                message = if (portal.signedIn()) NO_ACCOUNT_SERVER else "Save a server address, sign in, or turn on the local dataset, before starting"
                return
            }
        }
        val datasetDir = if (local) newDatasetDir() ?: run {
            message = "The external files directory is not available, so the local dataset cannot be written"
            return
        } else {
            null
        }
        // Checked first so that no server session is opened for a capture that cannot start.
        capture.refusal(upload = client != null)?.let {
            message = it
            return
        }
        // Consent before the first frame leaves the headset, per server and account (ScanConsent); a local dataset alone
        // sends nothing and asks nothing, and makes Withdraw forget the last scan's session once its capture has started
        // (ScanStarts).
        val start = if (client == null) {
            starts.startLocal { capture.start(upload = false, datasetDir = datasetDir) }
        } else {
            val (account, unnamed) = sentAs(client.baseUrl)
            starts.start(client, account, unnamed)
        }
        when (start) {
            is ScanStarts.Start.AskConsent -> {
                Log.i(TAG, "asking for consent: version ${ScanConsent.VERSION} of the words")
                panel.show(ControlPanel.Page.CONSENT)
                return
            }
            ScanStarts.Start.Busy -> {
                message = "The previous capture is still being sent; try again in a moment"
                return
            }
            is ScanStarts.Start.Refused -> {
                message = start.reason
                return
            }
            is ScanStarts.Start.Started -> Unit
        }
        if (client != null) {
            val refused = capture.start(upload = true, datasetDir = datasetDir)
            if (refused != null) {
                uploader.finish()
                message = refused
                return
            }
        }
        scanStartedMs = SystemClock.elapsedRealtime()
        message = buildString {
            append("Capturing")
            if (client != null) append(", uploading to ${client.baseUrl.host}")
            if (datasetDir != null) append(", recording ${datasetDir.name}")
        }
    }

    override fun onStopCapture() {
        capture.stop()
        uploader.finish()
        message = "Stopped; sending the last keyframes and finalizing"
    }

    /** The consent page's answer. Allow grants the server and account the page showed, then starts: Start asks again if either changed. */
    override fun onConsent(allowed: Boolean) {
        starts.answer(allowed) ?: return
        if (!allowed) {
            message = "Not started: nothing was sent"
            return
        }
        onStartCapture()
    }

    /**
     * Withdraw, confirmed on the panel: the scan stops at once and sends nothing more (its queued frames are dropped and it
     * is not finalized), the consent it ran under is withdrawn (the next scan asks again), and the session it sent is
     * deleted with its frames and every scan made from them (Withdrawals), as soon as the session exists when it is still
     * being opened. A local dataset stays on the headset: nothing of it was sent.
     */
    override fun onWithdraw() {
        capture.stop()
        // First, so a session the uploader hands over (now, or from the worker once it opens) is this withdrawal's.
        withdrawals.begin()
        val withdrawn = starts.withdraw()
        Log.i(TAG, "withdraw: $withdrawn")
        // DELETING was handed over already; OPENING is handed over when the server answers the open.
        if (withdrawn == KeyframeUploader.Withdrawn.NOTHING_SENT) withdrawals.nothingSent()
        message = null
        withdrawalMessage = true
    }

    override fun onRecordDatasetChanged(on: Boolean) {
        settings.recordLocalDataset = on
    }

    override fun onLoadSplat(input: String) {
        settings.splatInput = input
        val server = choice().baseUrl
        when (val resolved = SplatSource.resolve(input, server)) {
            is SplatSource.Resolved.Remote -> {
                splats.loadRemote(resolved.url, resolved.fileName, settings.mirrorSplat)
                followSplat()
            }
            is SplatSource.Resolved.Refused -> message = resolved.reason
        }
    }

    override fun onShowLocalSplat() {
        splats.showNewestLocal(settings.mirrorSplat)
        followSplat()
    }

    override fun onHideSplat() {
        splats.hide()
        followSplat()
    }

    /** The main page has Show and Hide splat but not the splat's status line, so its message follows the viewer's. */
    private fun followSplat() {
        message = null
        splatMessage = true
    }

    override fun onMirrorChanged(on: Boolean) {
        settings.mirrorSplat = on
        splats.setMirror(on)
    }

    /**
     * Kept, and applied from the next frame: the panel's hand, the hand that presses it and direct touch (updatePanel,
     * which places the panel afresh when its hand changes), the controller models ([showControllerModels]) and the main
     * page's help line (snapshot).
     */
    override fun onStylusChanged(stylus: Stylus) {
        if (stylus == this.stylus) return
        settings.stylus = stylus
        this.stylus = stylus
        leftButtonsSeen = 0
        rightButtonsSeen = 0
        lastStylusLogMs = 0L
        showControllerModels()
        val held = stylus.heldHand(mxInkFinding)
        Log.i(TAG, "[stylus] set to ${stylus.stored}: the stylus is held in ${held?.let { "the ${it.word} hand" } ?: "neither hand"}")
    }

    /**
     * Spatial SDK's controller models: hidden while a stylus is set, shown otherwise. Under the legacy Touch mapping the
     * MX Ink arrives as a Touch controller, so Spatial SDK would draw a Touch controller's model where the stylus is.
     * AvatarSystem's setting is global, so a Touch controller in the other hand loses its model too; in passthrough the
     * real stylus and controller stay in view. Written only when it changes, and not at all without an AvatarSystem
     * (ToolkitFeature registers one for every AppSystemActivity).
     */
    private fun showControllerModels() {
        val avatars = systemManager.tryFindSystem<AvatarSystem>() ?: return
        val show = stylus == Stylus.OFF
        if (avatars.getShowControllers() == show) return
        avatars.setShowControllers(show)
        Log.i(TAG, "[stylus] controller models ${if (show) "shown again" else "hidden while a stylus is set"}")
    }

    // ── Internals ───────────────────────────────────────────────────────────────────────────────────────────

    /**
     * The Scan server scans go to now: the one the Companion Account lists, once it answers from this headset, else the
     * address typed in Settings (ServerChoice).
     */
    private fun choice() = ServerChoice.of(settings.serverAddress, portal.foundScanServer())

    /** A scan runs, or its frames or finalize are still being sent: the account it is sent as must not change. */
    private fun scanBusy(): Boolean {
        if (capture.status().capturing) return true
        val state = uploader.status().state
        return state == KeyframeUploader.State.OPENING || state == KeyframeUploader.State.ACTIVE || state == KeyframeUploader.State.FINALIZING
    }

    /**
     * Who scans to [server] are sent as, for the consent kept per server and account and for the scan's requests (SentAs):
     * the browser sign-in's email when its session is for that server, else the Companion Account's when its token goes
     * there; and, when that sign-in names no one, which sign-in it is (SessionBearer.unnamed, PortalSignIn.unnamed). Both
     * null when no sign-in reaches the server.
     */
    private fun sentAs(server: HttpUrl): Pair<String?, String?> {
        val session = settings.session
        if (session != null && SessionBearer.sameOrigin(server, session.server)) return session.email to SessionBearer.unnamed(session)
        val found = portal.foundScanServer() ?: return null to null
        if (!SessionBearer.sameOrigin(server, found) || portal.refuses(found)) return null to null
        return portal.account() to portal.unnamed()
    }

    /**
     * Once per rendered frame, on the render thread: cheap, no I/O. `getFrameTiming()` is marked experimental in
     * 0.15.0 and is not in the published sources jar; if it throws, poses are stamped with the read time.
     */
    @OptIn(SpatialSDKExperimentalAPI::class)
    private fun samplePose() {
        val viewer = scene.getViewerPose()
        val readRealtime = SystemClock.elapsedRealtimeNanos()
        val readMonotonic = System.nanoTime()
        val timing = try {
            spatial.getFrameTiming()
        } catch (e: RuntimeException) {
            null
        }
        val stamp = PoseClock.stamp(readRealtime, readMonotonic, timing?.predictedDisplayTimeNs, timing?.isValid == true)
        // Copied by name: the SDK's Quaternion constructor order is (w, x, y, z).
        val pose = RigidPose(
            Vec3(viewer.t.x.toDouble(), viewer.t.y.toDouble(), viewer.t.z.toDouble()),
            Quat(viewer.q.x.toDouble(), viewer.q.y.toDouble(), viewer.q.z.toDouble(), viewer.q.w.toDouble()),
        )
        if (!pose.isFinite() || pose.rotation.norm() < 0.5) return
        val previous = lastPose
        if (previous != null && EpochTracker.isTrackingJump(previous, pose, stamp.realtimeNs - lastPoseNs)) {
            epochs.noteJump(stamp.realtimeNs)
        }
        if (poses.add(stamp.realtimeNs, pose, stamp.xrTimeNs, stamp.source)) {
            lastPose = pose
            lastPoseNs = stamp.realtimeNs
            poseSource = stamp.source
            if (stamp.source == PoseTimeSource.PREDICTED_DISPLAY_TIME) {
                displayLeadMs = displayLeadMs * 0.95 + (stamp.realtimeNs - readRealtime) / 1e6 * 0.05
            }
        }
    }

    /**
     * Once a frame, before the panel moves: the MX Ink layer's state and snapshot, and so where it finds the stylus
     * (MxInkFinding), which Stylus.heldHand weighs against the setting. Changes are logged once, never each frame.
     */
    private fun readMxInk() {
        val state = mxInk.state
        val reading = mxInk.read()
        val finding = MxInkFinding.of(state, reading)
        if (state != mxInkState) Log.i(TAG, "[stylus] MX Ink layer: ${state.word}")
        if (finding != mxInkFinding) {
            Log.i(TAG, "[stylus] MX Ink layer finds the stylus out of its dock: left=${finding.left} right=${finding.right}")
        }
        mxInkState = state
        mxInkReading = reading
        mxInkFinding = finding
    }

    /**
     * Once per frame: the panel hovers over its hand (or that hand's controller), the left one, or the right one while a
     * stylus is in the left (Stylus.heldHand, PanelHands), or waits in front of the eyes while that hand is not tracked
     * (HandPanelFollower). The hands are the local player's AvatarBody, read the way Meta's Spatial Scanner sample reads
     * them for its wrist-attached panels (WristAttachedSystem). Direct touch is kept here too (DirectTouchKeeper): off
     * for the panel's hand, on for the stylus.
     */
    private fun updatePanel() {
        val entity = panelEntity ?: return
        val head = lastPose ?: return
        // Wait for tracking: until then the viewer pose sits at the origin.
        if (head.position.length() < 0.05 && ticks < 300) return
        val now = SystemClock.uptimeMillis()
        val dt = if (lastPanelMs == 0L) 0.0 else (now - lastPanelMs) / 1000.0
        lastPanelMs = now
        val body = Query.where { has(AvatarBody.id) }.eval()
            .firstOrNull { it.isLocal() && it.getComponent<AvatarBody>().isPlayerControlled }
            ?.getComponent<AvatarBody>()
        val held = stylus.heldHand(mxInkFinding)
        val hands = PanelHands.holding(held)
        if (hands != panelHands) {
            // Placed afresh over its new hand: left to follow, the panel would hold still where it is, since the hand that
            // now presses it is the one it was over, until the new hand moved away by HandPanelFollower.BREAK_HOLD_M.
            if (panelHands != null) {
                panelFollower.reset()
                Log.i(TAG, "[stylus] the panel follows the ${hands.panel.word} hand now")
            }
            panelHands = hands
        }
        val leftHand = body?.leftHand
        val rightHand = body?.rightHand
        val leftController = leftHand?.tryGetComponent<Controller>()
        val rightController = rightHand?.tryGetComponent<Controller>()
        val changes = directTouch.update(hands, held) { hand ->
            val e = hand.of(leftHand, rightHand)
            val c = hand.of(leftController, rightController)
            if (e != null && c != null) ControllerTouch(e, c) else null
        }
        for (change in changes) Log.i(TAG, "[hand-panel] $change")
        val left = leftHand?.let { trackedPosition(it, leftController) }
        val right = rightHand?.let { trackedPosition(it, rightController) }
        logPanelPosition(now, head, hands.panel, left, right)
        // While a stylus is set, or the layer finds one: the hand it is in, else the one the setting names.
        (held ?: mxInkFinding.found(stylus.hand) ?: stylus.hand)?.let {
            logStylus(now, it, held, leftHand, rightHand, leftController, rightController)
        }
        val next = panelFollower.update(
            now, dt, head,
            panelHand = hands.panel.of(left, right),
            pressingHand = hands.pressing.of(left, right),
        ) ?: return
        val q = next.rotation
        entity.setComponent(
            Transform(
                Pose(
                    Vector3(next.position.x.toFloat(), next.position.y.toFloat(), next.position.z.toFloat()),
                    // The SDK's Quaternion constructor order is (w, x, y, z).
                    Quaternion(q.w.toFloat(), q.x.toFloat(), q.y.toFloat(), q.z.toFloat()),
                ),
            ),
        )
    }

    /**
     * The Controller in one of AvatarBody's slots as DirectTouchKeeper sees it, read once a frame; a change is written back
     * to its entity. Each side has two entities, a hand and a controller, and the slot holds the active one, so the keeper
     * tells them apart by the entity's id. MX Ink under the legacy Touch mapping reads as ControllerType.CONTROLLER, a
     * tracked hand as HAND.
     */
    private class ControllerTouch(private val entity: Entity, private val controller: Controller) : DirectTouchKeeper.Touch {
        override val id: Any get() = entity.id
        override val isActive: Boolean get() = controller.isActive
        override val isController: Boolean get() = controller.type == ControllerType.CONTROLLER
        override var directTouchEnabled: Boolean
            get() = controller.directTouchEnabled
            set(value) {
                controller.directTouchEnabled = value
                entity.setComponent(controller)
            }
    }

    /**
     * Once a second: the head, both hands and the panel, in metres in the room, plus the panel's centre above and beyond
     * its hand ([panelHand]). This is how the placement is tuned against what the owner sees. The fields are named by
     * side, so with the panel over the left hand a line reads as it did before the stylus setting.
     */
    private fun logPanelPosition(now: Long, head: RigidPose, panelHand: Hand, left: Vec3?, right: Vec3?) {
        if (now - lastPanelLogMs < 1000) return
        lastPanelLogMs = now
        val panel = panelFollower.current?.position
        val under = panelHand.of(left, right)
        val rel = if (panel != null && under != null) {
            val d = panel - under
            val flat = Vec3(under.x - head.position.x, 0.0, under.z - head.position.z)
            val out = if (flat.length() > 1e-3) d.x * flat.x / flat.length() + d.z * flat.z / flat.length() else 0.0
            val side = panelHand.of("Left", "Right")
            " panelAbove$side=%.3f panelBeyond$side=%.3f ${panelHand.word}BelowHead=%.3f ${panelHand.word}Ahead=%.3f".format(
                Locale.US, d.y, out, head.position.y - under.y, flat.length(),
            )
        } else ""
        Log.i(TAG, "[hand-panel] head=${head.position.fmt()} left=${left?.fmt()} right=${right?.fmt()} panel=${panel?.fmt()}$rel")
    }

    /**
     * Once a second while a stylus is set or the MX Ink layer finds one, for [hand], a line for reading the MX Ink off a
     * headset log: the setting and the hand that holds the stylus now ([held]); for each hand, what Spatial SDK reports
     * (its Controller's type, whether it is active, its buttons as bits, those changed this frame, every bit down since the
     * last line as `seen`, so a press shorter than a second still shows, and whether direct touch and the ray are on); the
     * MX Ink layer's state and what it read in each hand (mxInkLog: the real profile and whether Spatial SDK is told Touch,
     * the forces, the buttons, docked, and the tip in the aim and grip spaces); and the stylus's pose against the panel:
     * its distance from the panel's centre and how far in front of the panel's face it is, towards the eyes (`inFront`,
     * negative behind it). States and positions only.
     */
    private fun logStylus(
        now: Long,
        hand: Hand,
        held: Hand?,
        leftHand: Entity?,
        rightHand: Entity?,
        leftController: Controller?,
        rightController: Controller?,
    ) {
        leftController?.let { leftButtonsSeen = leftButtonsSeen or it.buttonState }
        rightController?.let { rightButtonsSeen = rightButtonsSeen or it.buttonState }
        if (now - lastStylusLogMs < 1000) return
        lastStylusLogMs = now
        fun state(c: Controller?, seen: Int) = if (c == null) "none" else {
            "(%s active=%b buttons=0x%08x changed=0x%08x seen=0x%08x directTouch=%b laser=%b)".format(
                Locale.US, c.type, c.isActive, c.buttonState, c.changedButtons, seen, c.directTouchEnabled, c.laserEnabled,
            )
        }
        val line = StringBuilder("[stylus] setting=${stylus.stored} held=${held?.word ?: "none"}")
        line.append(" left=").append(state(leftController, leftButtonsSeen))
        line.append(" right=").append(state(rightController, rightButtonsSeen))
        line.append(mxInkLog(mxInkState ?: MxInkState.NOT_LOADED, mxInkReading))
        leftButtonsSeen = 0
        rightButtonsSeen = 0
        val holder = hand.of(leftHand, rightHand)
        val at = holder?.let { trackedPosition(it, hand.of(leftController, rightController)) }
        val panel = panelFollower.current
        if (holder == null || at == null) {
            line.append(" stylus=none")
        } else {
            line.append(" stylus=").append(at.fmt())
            holder.tryGetComponent<Transform>()?.transform?.q?.let { q ->
                val forward = Quat(q.x.toDouble(), q.y.toDouble(), q.z.toDouble(), q.w.toDouble()).rotate(Vec3.Z)
                line.append(" forward=").append(forward.fmt())
            }
            if (panel != null) {
                val d = at - panel.position
                // The panel's +Z points away from the eyes, so its face looks along -Z.
                line.append(" toPanel=%.3f inFront=%.3f".format(Locale.US, d.length(), -d.dot(panel.rotation.rotate(Vec3.Z))))
            }
        }
        Log.i(TAG, line.toString())
    }

    private fun Vec3.fmt() = "(%.3f, %.3f, %.3f)".format(Locale.US, x, y, z)

    /** Where a hand (or controller) is, or null when it is not tracked: inactive, or with no pose yet. */
    private fun trackedPosition(hand: Entity, controller: Controller?): Vec3? {
        if (controller?.isActive == false) return null
        val t = hand.tryGetComponent<Transform>()?.transform?.t ?: return null
        val p = Vec3(t.x.toDouble(), t.y.toDouble(), t.z.toDouble())
        return if (p.isFinite() && p.length() > 0.05) p else null
    }

    /**
     * HEADSET_CAMERA is the one that decides; CAMERA is asked for alongside it the first time. If the camera
     * still refuses to open, PassthroughCamera reports the SecurityException on the panel.
     */
    private fun openCameraIfPermitted(askIfMissing: Boolean) {
        val missing = CAMERA_PERMISSIONS.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (askIfMissing && missing.isNotEmpty()) {
            requestPermissions(missing.toTypedArray(), REQUEST_CAMERA)
        } else if (checkSelfPermission(HEADSET_CAMERA) == PackageManager.PERMISSION_GRANTED) {
            camera.open()
        }
    }

    private fun newDatasetDir(): File? {
        val root = getExternalFilesDir(null) ?: return null
        val name = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(Date())
        return File(File(root, "mq3drecon"), name)
    }

    private fun snapshot(): ControlPanel.Snapshot {
        val c = capture.status()
        val pose = when (poseSource) {
            null -> "no samples yet"
            PoseTimeSource.PREDICTED_DISPLAY_TIME ->
                "stamped with the predicted display time (lead %.0f ms), ${poses.size()} in buffer".format(Locale.ROOT, displayLeadMs)
            PoseTimeSource.READ_TIME -> "stamped with the read time (no usable frame timing), ${poses.size()} in buffer"
            // Android XR's stamp (pose/Clocks.kt); samplePose never makes one.
            PoseTimeSource.XR_UPDATE_TIME -> "stamped with an XR update's time, ${poses.size()} in buffer"
        }
        val view = portal.view()
        // A discovery ended (at launch, or after a sign-in): the Scan server the Portal's token goes to is known now, so the
        // deletes that waited for it may go through.
        if (view.discoveries != discoveriesSeen) {
            discoveriesSeen = view.discoveries
            withdrawals.resume()
        }
        val found = view.scanServer
        val withdrawal = withdrawals.view()
        return PanelStatus.snapshot(
            PanelInputs(
                capture = c,
                upload = uploader.status(),
                serverAddress = settings.serverAddress,
                recordLocalDataset = settings.recordLocalDataset,
                session = settings.session,
                signInWaiting = signIn.waiting(),
                cameraSize = capture.calibration?.let { "${it.streamWidth}×${it.streamHeight}" },
                startRefusal = capture.refusal(upload = choice().baseUrl != null),
                scanSeconds = if (c.capturing) (SystemClock.elapsedRealtime() - scanStartedMs) / 1000 else 0,
                message = when {
                    splatMessage -> splats.status
                    withdrawalMessage -> withdrawal.message ?: message
                    else -> message
                },
                headPose = pose,
                splat = splats.status,
                portal = view,
                portalOrigin = portal.origin,
                portalRefused = found != null && portal.refuses(found),
                withdrawal = withdrawal,
                consentServer = starts.asking?.server,
                signInExchanging = signIn.exchanging(),
                signInHeld = signIn.holding(),
                signInKeeping = keepingHeld.get(),
                startWaiting = startWait.waiting,
                stylus = stylus,
                mxInk = mxInkFinding,
            ),
        )
    }

    internal companion object {
        private const val TAG = "ImmersiveActivity"
        private const val REQUEST_CAMERA = 1
        private const val UI_PERIOD_MS = 250L

        /** Start with no server while signed in: the account's server is what is missing, and Settings says why. */
        private const val NO_ACCOUNT_SERVER =
            "Your account's Scan server is not in use yet (Settings says why): type an address there, or turn on the local dataset"

        /**
         * The panel's size over the hand, in metres, and its layout, in dp (registerPanels). Internal for the panel's
         * screenshot test (ControlPanelScreensTest), which draws it at this size.
         */
        const val PANEL_WIDTH_M = 0.30
        const val PANEL_HEIGHT_M = 0.26
        const val PANEL_WIDTH_DP = 600f
        const val PANEL_HEIGHT_DP = 520f

        /** Passthrough Camera API permission (Horizon OS v74+). */
        private const val HEADSET_CAMERA = "horizonos.permission.HEADSET_CAMERA"

        /** Meta's pages disagree on whether android.permission.CAMERA is needed as well, so both are asked for. */
        private val CAMERA_PERMISSIONS = listOf(HEADSET_CAMERA, android.Manifest.permission.CAMERA)
    }
}
