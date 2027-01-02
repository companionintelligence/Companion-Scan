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
import com.companionintelligence.scan.quest.auth.PairInvite
import com.companionintelligence.scan.quest.auth.WebPairing
import com.companionintelligence.scan.quest.qr.PairQrReader
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.QuestSignIn
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.GuestKey
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.SignInReturn
import com.companionintelligence.scan.quest.capture.CaptureController
import com.companionintelligence.scan.quest.capture.CropRequest
import com.companionintelligence.scan.quest.identify.IdentifyFlow
import com.companionintelligence.scan.quest.identify.PickedBy
import com.companionintelligence.scan.quest.capture.PassthroughCamera
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PoseClock
import com.companionintelligence.scan.quest.pose.PoseRingBuffer
import com.companionintelligence.scan.quest.pose.PoseTimeSource
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.splat.SplatSource
import com.companionintelligence.scan.quest.splat.SplatViewer
import com.companionintelligence.scan.quest.upload.CompanionReply
import com.companionintelligence.scan.quest.upload.Described
import com.companionintelligence.scan.quest.upload.ObjectDescriber
import com.companionintelligence.scan.quest.upload.LiveCompanion
import com.companionintelligence.scan.quest.upload.SavedAsk
import com.companionintelligence.scan.quest.upload.WalkCounts
import com.companionintelligence.scan.quest.upload.LiveModels
import com.companionintelligence.scan.quest.upload.ModelOptions
import com.companionintelligence.scan.quest.scene.viewQuestion
import com.companionintelligence.scan.quest.upload.CompanionHistory
import com.companionintelligence.scan.quest.upload.JoinedRoom
import com.companionintelligence.scan.quest.upload.JoinResult
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.PendingWalk
import com.companionintelligence.scan.quest.upload.RoomJoin
import com.companionintelligence.scan.quest.upload.signedIn
import com.companionintelligence.scan.quest.upload.localKey
import com.companionintelligence.scan.quest.upload.ScanServerClient
import com.companionintelligence.scan.quest.upload.ServerAddress
import com.companionintelligence.scan.quest.upload.Withdrawals
import com.companionintelligence.scan.quest.vision.NanoDet
import com.companionintelligence.scan.quest.vision.OnnxVisionModel
import com.companionintelligence.scan.quest.scene.LocalMap
import com.companionintelligence.scan.quest.scene.SplitMaps
import com.companionintelligence.scan.quest.scene.WalkEnd
import com.companionintelligence.scan.quest.scene.WalkMap
import com.companionintelligence.scan.quest.scene.RoomMapper
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.SceneOverlay
import com.companionintelligence.scan.quest.scene.SceneSnapshot
import com.companionintelligence.scan.quest.scene.SurfaceLayout
import com.companionintelligence.scan.quest.scene.SceneAnchor
import com.companionintelligence.scan.quest.scene.BoxEditor
import com.companionintelligence.scan.quest.scene.bounded
import com.companionintelligence.scan.quest.scene.roomYaw
import com.companionintelligence.scan.quest.scene.SceneQuestion
import com.companionintelligence.scan.quest.scene.rescanCommand
import com.companionintelligence.scan.quest.scene.SpeechIssue
import com.companionintelligence.scan.quest.scene.SceneSpeech
import com.companionintelligence.scan.quest.scene.SceneReadback
import com.companionintelligence.scan.quest.scene.roomJson
import com.companionintelligence.scan.quest.scene.RoomWalk
import com.companionintelligence.scan.quest.scene.RoomOffer
import com.companionintelligence.scan.quest.scene.structure
import com.companionintelligence.scan.quest.scene.CaptureTrailOverlay
import com.companionintelligence.scan.quest.scene.overlayMarks
import com.companionintelligence.scan.quest.scene.OverlayMark
import com.companionintelligence.scan.quest.scene.PressEdge
import com.companionintelligence.scan.quest.scene.SyncTool
import com.companionintelligence.scan.quest.scene.nearPanel
import com.companionintelligence.scan.quest.scene.pickMark
import com.meta.spatial.mruk.MRUKFeature
import com.meta.spatial.runtime.ButtonBits
import com.meta.spatial.runtime.PointerEventType
import com.meta.spatial.runtime.SemanticType
import com.meta.spatial.isdk.InteractionEventSourceBehavior
import com.meta.spatial.isdk.IsdkSystem
import com.meta.spatial.core.Entity
import com.meta.spatial.core.Pose
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.Query
import com.meta.spatial.core.SpatialFeature
import com.meta.spatial.core.SpatialSDKExperimentalAPI
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.PanelShapeLayerBlendType
import com.meta.spatial.runtime.ReferenceSpace
import com.meta.spatial.splat.SpatialSDKExperimentalSplatAPI
import com.meta.spatial.splat.SplatFeature
import com.meta.spatial.toolkit.AppSystemActivity
import com.meta.spatial.toolkit.AvatarBody
import com.meta.spatial.toolkit.AvatarSystem
import com.meta.spatial.toolkit.Controller
import com.meta.spatial.toolkit.ControllerType
import com.meta.spatial.toolkit.DpDisplayOptions
import com.meta.spatial.toolkit.Microgestures
import com.meta.spatial.toolkit.MicrogesturesSystem
import com.meta.spatial.toolkit.Panel
import com.meta.spatial.toolkit.PanelInputOptions
import com.meta.spatial.toolkit.PanelRegistration
import com.meta.spatial.toolkit.PanelRenderMode
import com.meta.spatial.toolkit.QuadShapeOptions
import com.meta.spatial.toolkit.Transform
import com.meta.spatial.toolkit.UIPanelRenderOptions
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
 * With no account or address, open WebPairing first. The computer shows a QR and approves the headset.
 * The account page can instead request a Portal code to approve on a phone. The Portal token goes to the
 * Scan server the account lists. QuestSignIn opens a selected server's own sign-in in the system browser.
 * The server's return,
 * com.companionintelligence.scan.quest://auth?code=…&state=…, comes back here through the manifest's intent filter. The
 * activity is singleTask, so a return while it runs arrives in [onNewIntent], and one that starts the app from cold in the
 * intent [onCreate] sees.
 *
 * Consent (ScanConsent) is asked on the panel before a scan's first frame leaves the headset, per server and account.
 * Withdraw stops the scan and deletes what it sent (KeyframeUploader.withdraw, Withdrawals). Not yet run on a headset.
 */
class ImmersiveActivity : AppSystemActivity(), ControlPanel.Actions {
    private lateinit var settings: AppSettings
    private var activeMode = WalkMode.SERVER
    private val poses = PoseRingBuffer()
    private val epochs = EpochTracker(::endMappedSegment)
    private val uploader = KeyframeUploader(recoveryDir = { File(noBackupFilesDir, "pending-walks") }, log = { Log.i(TAG, "[upload] $it") }, warn = { m, e -> Log.w(TAG, "[upload] $m", e) })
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
    private val pairingIo = Executors.newSingleThreadExecutor { r -> Thread(r, "web-pairing") }
    private val qrReader = PairQrReader(pairingIo) { main.post(it) }
    private val pairing by lazy {
        WebPairing(
            http = portalHttp,
            io = pairingIo,
            post = { main.post(it) },
            now = SystemClock::elapsedRealtime,
            keep = { session ->
                if (panel.shownPage != ControlPanel.Page.PAIR || !canPair()) {
                    false
                } else {
                    settings.session = session
                    if (settings.session == session) {
                        settings.serverAddress = session.server
                        withdrawals.resume()
                        true
                    } else false
                }
            },
            render = { state ->
                panel.renderPairing(state)
                if (state.step == WebPairing.Step.DONE) promptForScan()
            },
            portal = portal,
            keepPortal = { pair ->
                if (panel.shownPage != ControlPanel.Page.PAIR || !canPair() || !portal.acceptPair(pair)) false
                else {
                    settings.serverAddress = pair.scan.url
                    withdrawals.resume()
                    true
                }
            },
        )
    }
    private val consent by lazy {
        ScanConsent(settings, pendingGrants = { PendingWalk.grants(File(noBackupFilesDir, "pending-walks")) })
    }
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
            clientFor = { server ->
                (ServerAddress.parse(server) as? ServerAddress.Parsed.Ok)?.baseUrl?.let {
                    val (account, unnamed) = sentAs(it)
                    val guest = activeGuest?.takeIf { owner -> owner.server == server && server == guestServer() }
                    if (guest != null) ScanServerClient(it, http, guest)
                    else ScanServerClient(it, http).scanAs(account, unnamed)
                }
            },
            schedule = { delayMs, task -> deletes.schedule(task, delayMs, TimeUnit.MILLISECONDS) },
            log = { Log.i(TAG, "[withdraw] $it") },
            warn = { m, e -> Log.w(TAG, "[withdraw] $m", e) },
        )
    }
    private lateinit var vision: OnnxVisionModel
    private lateinit var capture: CaptureController
    private lateinit var camera: PassthroughCamera
    private var cameraEnabled = false
    private var qrPermissionPending = false
    private lateinit var splats: SplatViewer

    private var panelEntity: Entity? = null
    private var removeContactObserver: (() -> Unit)? = null
    private val panelFollower = HandPanelFollower(PANEL_HEIGHT_M)
    private var lastPanelMs = 0L
    private var lastPanelLogMs = 0L

    /** The preferred wrist stays selected when MX Ink temporarily changes the pressing hand. */
    private var stylus = Stylus.OFF
    private var panelWrist = Hand.LEFT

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

    private val room by lazy { RoomMapper(this, roomFeature) }
    private val roomFeature by lazy { MRUKFeature(this, systemManager) }
    private var overlay: SceneOverlay? = null
    private var selection: Long? = null
    private var lastOverlayMs = -500L
    private var lastOverlayLogMs = -2000L
    private val syncTool = SyncTool()
    private val surfaceLayout = SurfaceLayout()
    private val roomNorth get() = syncTool.point?.forward ?: Vec3.Z
    private val boxEditor = BoxEditor()
    private var boxEpoch = -1
    private var editHint: String? = null

    private fun resetBoxes(epoch: Int) {
        boxEpoch = epoch
        boxEditor.reset(epoch)
        editHint = null
        selection = null
    }

    private fun liveEditor() = boxEditor.takeIf {
        ::capture.isInitialized && capture.isCapturing && boxEpoch == epochs.current()
    }
    private var pointer: RigidPose? = null
    private val rayPress = PressEdge()
    private val gazePress = PressEdge()
    private var lastCaptureState: String? = null
    private val startShortcut = CaptureShortcut()
    private val stopShortcut = CaptureShortcut()
    private val askShortcut = CaptureShortcut()
    private val handShortcuts = HandShortcuts()
    private val gestureEdges = GestureEdges()
    private val handInput = HandInput()
    private val handPinch = HandPinch()
    private var inputDisplayTimeNs = 0L
    private var lastGestureLogMs = -1000L
    private var lastGestureBlock: String? = null
    private var lastInputLogMs = -1000L
    private var lastInputState = ""
    private var lastGestureComponent: Boolean? = null
    private var aimSource: Long? = null
    private var canAimByHead = false
    private var trailOverlay: CaptureTrailOverlay? = null
    private var sceneGeneration = 0L
    private val companion by lazy { LiveCompanion(http) }
    private val models = LiveModels()
    private var modelsCall: okhttp3.Call? = null
    private val conversation = CompanionHistory()
    private var walkGrant: String? = null
    private var stoppedAsk: SavedAsk? = null
    /** Pinch-identify: the walk's server names pinched objects (identify/IdentifyFlow). */
    private val identify by lazy { identifyFlow() }
    private val describer by lazy { ObjectDescriber(http) }
    private val readback by lazy { SceneReadback(this) }
    private var questionCall: okhttp3.Call? = null
    private var questionRevision = 0L
    private val speech by lazy { SceneSpeech(this) }
    private val roomIo = Executors.newSingleThreadExecutor { r -> Thread(r, "room-export") }
    private val localMapFolder get() = File(getExternalFilesDir(null) ?: filesDir, LocalMap.FOLDER)
    /** How many maps [localMapFolder] holds, counted on [roomIo]. */
    private var localMaps = 0
    private val splitMaps = SplitMaps()
    private var pendingRoom: List<RoomPlane>? = null
    private val roomJoin = RoomJoin()
    private var joinDisplayedFor: SentAs? = null
    private var captureDestination: JoinedRoom? = null
    private var captureRoom: RoomWalk? = null
    private var roomQuestion: RoomOffer? = null
    private var syncLost = false
    private var inviteSync = false
    private var interruptedByTracking = false

    @OptIn(SpatialSDKExperimentalSplatAPI::class)
    override fun registerFeatures(): List<SpatialFeature> = listOf(
        VRFeature(this, handMicrogestureLocomotion = false),
        SplatFeature(spatialContext, systemManager),
        roomFeature,
    )

    /**
     * Keep the width and physical size of the controls fixed while extending the wrist panel vertically.
     * Ray exclusion below uses the same physical dimensions as the rendered surface.
     */
    override fun registerPanels(): List<PanelRegistration> = listOf(
        ViewPanelRegistration(
            R.id.control_panel,
            { _, context -> panel.build(context, settings) },
            {
                UIPanelSettings(
                    // Interaction SDK sends finger pokes and pinches as trigger events.
                    // A and X are app shortcuts and must not also click the pointed-at control.
                    input = PanelInputOptions(clickButtons = ButtonBits.ButtonTriggerL or ButtonBits.ButtonTriggerR),
                    rendering = UIPanelRenderOptions(
                        PanelRenderMode.Layer(layerBlendType = PanelShapeLayerBlendType.ALPHA_BLEND),
                    ),
                    shape = QuadShapeOptions(width = PANEL_WIDTH_M.toFloat(), height = PANEL_HEIGHT_M.toFloat()),
                    display = DpDisplayOptions(width = PANEL_WIDTH_DP, height = PANEL_HEIGHT_DP),
                )
            },
        ),
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        settings = AppSettings(this)
        stylus = settings.stylus
        panelWrist = settings.panelWrist
        super.onCreate(savedInstanceState)
        signInIo.execute { PendingWalk.reap(File(noBackupFilesDir, "pending-walks")) }
        roomIo.execute {
            val count = LocalMap.count(localMapFolder)
            main.post { localMaps = count }
        }
        vision = OnnxVisionModel(File(filesDir, "models")) { assets.open("nanodet.onnx").use { it.readBytes() } }
        capture = CaptureController(poses, epochs, uploader, vision, qrReader::frame)
        camera = PassthroughCamera(this, capture)
        splats = SplatViewer(File(filesDir, "splats"), getExternalFilesDir("splats"), http, main)
        uploader.onWithdrawn = { client, sessionId ->
            if (sessionId != null) withdrawals.withdraw(client.baseUrl.toString(), sessionId, requireNotNull(client.sentAs).localKey()) else withdrawals.nothingSent()
        }
        val portalSignedIn = settings.portalAccount != null
        // Let the wearer choose when to scan. Issuing a Portal code at launch starts
        // a different sign-in and can leave an expired code waiting in the headset.
        if (settings.offerPairingAtLaunch() && !portalSignedIn && settings.session == null) onOpenPairing()
        // A browser sign-in's return first: its one-time code lapses within a minute, and the one sign-in thread would
        // otherwise run the discovery before it.
        if (!openPairLink(intent)) finishSignIn(intent)
        // A cold start into Web QR needs neither camera access nor passthrough to type or review a code.
        if (panel.shownPage != ControlPanel.Page.PAIR) resumeGrantedCamera()
        // The Scan server the account lists may have moved since the last launch. The deletes a withdrawal left go once
        // that discovery has ended (snapshot) when the Portal's token may be the one they need, at once otherwise. A Start
        // meanwhile waits for it (StartWait).
        portal.lookUp()
        if (!portalSignedIn) withdrawals.resume()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!openPairLink(intent)) finishSignIn(intent)
    }

    override fun onSceneReady() {
        super.onSceneReady()
        scene.setReferenceSpace(ReferenceSpace.STAGE)
        overlay?.close()
        overlay = SceneOverlay(scene, surfaceLayout)
        trailOverlay?.close()
        trailOverlay = CaptureTrailOverlay(scene)
        systemManager.tryFindSystem<LocomotionSystem>()?.enableLocomotion(false)
        showControllerModels()
        // Not grabbable: it follows a hand (updatePanel), and a grab would fight that.
        panelEntity = Entity.create(listOf(Panel(R.id.control_panel), Transform(Pose(Vector3(0f, 1.3f, 0.9f)))))
            .also(::observePanel)
        if (cameraEnabled) {
            scene.enablePassthrough(true)
            openCameraIfPermitted(askIfMissing = false)
        }
    }

    /** Observe the panel before the SDK converts a finger contact to an Android event. */
    private fun observePanel(entity: Entity) {
        removeContactObserver?.invoke()
        removeContactObserver = null
        gestureEdges.reset()
        val gestures = systemManager.tryFindSystem<MicrogesturesSystem>()
        val handle = gestures?.addListener { bit, active ->
            gestureEdges.accept(bit, active, SystemClock.uptimeMillis())
        }
        Log.i(TAG, "input: thumb listener=" + (handle != null))
        val removeGestures = {
            if (gestures != null && handle != null) gestures.removeListener(handle)
            gestureEdges.reset()
        }
        removeContactObserver = removeGestures
        val input = systemManager.tryFindSystem<IsdkSystem>()
        if (input == null) {
            onPanelInput("pointer unavailable")
            return
        }
        val observer = input.registerInteractableObserver(entity) { event ->
            val edge = when (event.type) {
                PointerEventType.Select.id -> PanelContact.Edge.SELECT
                PointerEventType.Unselect.id -> PanelContact.Edge.RELEASE
                PointerEventType.Move.id -> if (panel.fingerOnPanel) PanelContact.Edge.MOVE else return@registerInteractableObserver
                PointerEventType.Unhover.id -> PanelContact.Edge.LEAVE
                PointerEventType.Cancel.id -> PanelContact.Edge.CANCEL
                else -> return@registerInteractableObserver
            }
            val behavior = input.getInteractionEventSourceBehavior(event)
            val controller = event.source.tryGetComponent<Controller>()
            val hand = controller?.isActive == true && controller.type == ControllerType.HAND
            val finger = hand && controller.directTouchEnabled &&
                behavior == InteractionEventSourceBehavior.COLLIDER_HOVER_CONTACT_ACTUATE
            // Recover only explicit SDK hand Select/Unselect pairs at the
            // same fixed key. PanelContact still gives Android first refusal.
            val pinch = hand && behavior == InteractionEventSourceBehavior.FAR_FIELD_HOVER_SIGNAL_ACTUATE
            if (edge != PanelContact.Edge.MOVE && edge != PanelContact.Edge.LEAVE) {
                val source = if (finger) "finger " else if (pinch) "pinch " else "pointer "
                onPanelInput(source + edge.name.lowercase(Locale.ROOT))
            }
            if (edge == PanelContact.Edge.CANCEL || edge == PanelContact.Edge.LEAVE) {
                panel.finger(event.source.id, edge, 0f, 0f)
            } else if ((finger || pinch) && event.semanticType == SemanticType.Select.id && freshHead() != null) {
                val uv = event.hitInfo.textureCoordinate
                panel.finger(event.source.id, edge, uv.x, uv.y)
            } else if (edge == PanelContact.Edge.SELECT && panel.fingerOnPanel) panel.cancelContact()
        }
        removeContactObserver = {
            removeGestures()
            input.unregisterInteractableObserver(observer)
        }
        onPanelInput("pointer ready")
    }

    private fun enableCamera() {
        cameraEnabled = true
        if (panelEntity == null) return // onSceneReady will do it once the scene exists.
        scene.enablePassthrough(true)
        openCameraIfPermitted(askIfMissing = true)
    }

    // A manual sign-in, skipping QR or a relaunch must never summon a permission dialog.
    private fun resumeGrantedCamera() {
        if (cameraEnabled || checkSelfPermission(HEADSET_CAMERA) != PackageManager.PERMISSION_GRANTED) return
        cameraEnabled = true
        if (panelEntity != null) {
            scene.enablePassthrough(true)
            openCameraIfPermitted(askIfMissing = false)
        }
    }

    private fun cameraNeedsAction() =
        !cameraEnabled || checkSelfPermission(HEADSET_CAMERA) != PackageManager.PERMISSION_GRANTED

    /** Show the newly saved account and the next action together, without starting a capture. */
    private fun promptForScan() {
        settings.finishWelcome()
        resumeGrantedCamera()
        message = PanelStatus.signedInPrompt(cameraNeedsAction())
        panel.render(snapshot())
    }

    override fun onEnableCamera() {
        if (panel.shownPage != ControlPanel.Page.MAIN || scanBusy()) return
        if (!cameraNeedsAction()) {
            if (!capture.status().cameraError) return
            camera.close()
        }
        message = "Select Start scan when the camera is ready."
        enableCamera()
    }

    override fun onSceneTick() {
        super.onSceneTick()
        samplePose()
        ticks++
        readMxInk()
        if (::capture.isInitialized && capture.isCapturing && boxEpoch != epochs.current()) {
            identify.reset()
            resetBoxes(epochs.current())
            editHint = "Tracking reset. Recheck the room before adding boxes."
        }
        updatePanel()
        identify.tick()
        val now = SystemClock.uptimeMillis()
        if (::capture.isInitialized && now - lastOverlayMs >= (if (boxEditor.active || syncTool.placing) 33L else 100L)) {
            lastOverlayMs = now
            val eye = freshHead()
            if (eye != null) room.update(now, eye.position) else room.invalidate()
            if (capture.isCapturing) {
                val epoch = epochs.current()
                val mesh = captureRoom?.takeIf { it.mismatch(epoch, room.planes) == null }?.fittingMesh
                capture.sceneGraph.room(epoch, room.planes, mesh, eye?.position?.takeIf { room.outsideMappedRoom })
            }
            val frame = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())
            // Losing focus can clear MRUK just before onPause. Absence alone is not a new origin.
            if (syncTool.active) {
                val current = epochs.current()
                val walk = captureRoom
                if (!capture.isCapturing || walk == null || !room.permitted()) syncTool.clear()
                else syncTool.observe(current, room.planes, walk.mismatch(current, room.planes) == null)
                if (!syncTool.active) syncLost = true
            }
            val cursor = if (eye != null && capture.isCapturing) aimCursor(eye) else null
            val highlight = if (boxEditor.active) boxEditor.selectedId else selection
            overlay?.update(if (eye != null) frame else null, highlight, room.planes,
                syncTool.mark()?.takeIf { room.planes.isNotEmpty() }, cursor, if (eye != null) liveEditor() else null,
                roomNorth, identify.names, identify.card(highlight?.takeUnless(::editedByHand)), tracked = eye != null)
            if (eye == null || !capture.isCapturing) trailOverlay?.hide()
            else trailOverlay?.update(capture.trail, epochs.current(), room.planes, eye.position)
            if (frame != null && now - lastOverlayLogMs >= 2000L) {
                lastOverlayLogMs = now
                Log.i(TAG, "scene: ${frame.anchors.size} boxes, ${room.planes.size} planes")
                val counts = capture.sceneGraph.fitCounts()
                Log.i(TAG, "fit: ${counts.surfaces} mesh fits, ${counts.rejected} conflicts, ${counts.duplicates} duplicates, ${counts.mapChanges} map changes, ${counts.restored} markers restored")
            }
        } else overlay?.animate(now)
        if (now - lastUiMs >= UI_PERIOD_MS) {
            lastUiMs = now
            // Held while a scan runs or is saved: a code approved meanwhile, or a browser sign-in that finished, would sign in
            // another account for the rest of a scan that consented to neither. Both wait in memory and take effect once the
            // scan is saved; a found server's re-asks wait too. A shown code is still polled, so its approval is not lost.
            val busy = scanBusy()
            portal.tick(hold = busy)
            if (!busy) keepHeldSignIn()
            if (panel.shownPage == ControlPanel.Page.PAIR) {
                if (pairing.step == WebPairing.Step.READING && capture.status().cameraError) {
                    qrReader.stop()
                    pairing.enter(CAMERA_UNAVAILABLE)
                }
                pairing.tick()
            }
            startWait.tick()
            val ui = prepareRoom(snapshot(), busy)
            panel.render(ui)
            // Only log transitions. Never log destinations, sign-in details, room names or poses here.
            val state = when {
                panel.shownPage != ControlPanel.Page.MAIN -> panel.shownPage.name
                ui.scanning -> "RECORDING"
                ui.saving -> "SAVING"
                ui.startIssue != null -> ui.startIssue.name
                ui.canEnableCamera -> "PERMISSION"
                ui.canStart -> "READY"
                else -> "WAITING"
            }
            if (state != lastCaptureState) {
                lastCaptureState = state
                Log.i(TAG, "capture: panel $state")
            }
        }
    }

    private var scannerResumed = false
    private var lastSetup = RoomSetup.NONE

    private fun prepareRoom(ui: ControlPanel.Snapshot, busy: Boolean): ControlPanel.Snapshot {
        if (busy || panelEntity == null || !scannerResumed || isFinishing || isDestroyed) return ui
        if (panel.shownPage == ControlPanel.Page.ROOM) {
            // A Start can race the asynchronous room read. Upgrade the review
            // only, with the same guards as a new deliberate approval.
            val offer = roomQuestion ?: return ui
            if (offer.snapshot != null || !room.loaded || !room.permitted() || panel.touchingPanel || panel.fingerOnPanel) return ui
            val server = choice().baseUrl ?: return ui
            val next = offer.refresh(server.toString(), sentAs(server), epochs.current(), ui.scene.roomSurfaces,
                room.recovery, room::freezeMesh) ?: return ui
            roomQuestion = next
            panel.askAboutRoom(next.snapshot, next.server, destination = roomJoin.destination?.place)
            Log.i(TAG, "setup: mapped review ready")
            return ui
        }
        if (panel.shownPage != ControlPanel.Page.MAIN || !ui.canStart || ui.scanning) return ui
        var step = RoomSetup.next(true, !busy, ui.canStart, freshHead() != null,
            settings.roomHidden, room.permitted(), room.recovery)
        if (step == RoomSetup.LOAD && room.loadExisting()) step = RoomSetup.WAIT
        if (lastSetup != step) {
            lastSetup = step
            Log.i(TAG, "setup: room $step")
        }
        val action = when (step) {
            RoomSetup.ACCESS, RoomSetup.REFUSED -> "Allow room"
            RoomSetup.WAIT -> null
            else -> ui.scene.roomAction
        }
        return ui.copy(scene = ui.scene.copy(setup = step, roomAction = action))
    }

    override fun onResume() {
        super.onResume()
        scannerResumed = true
        handInput.resume()
        speech.refresh()
        if (cameraEnabled && ::camera.isInitialized) openCameraIfPermitted(askIfMissing = false)
    }

    override fun onPause() {
        scannerResumed = false
        panel.releaseAnchor()
        guestAttempt++
        if (queuedGuest != null && panel.shownPage == ControlPanel.Page.CONSENT) {
            starts.answer(false)
            panel.show(ControlPanel.Page.MAIN)
        }
        if (panel.shownPage == ControlPanel.Page.GUEST) panel.show(ControlPanel.Page.MAIN)
        queuedGuest = null
        activeGuest = null
        handInput.close(if (panelEntity != null) scene else null)
        panel.cancelContact()
        onClearCompanion()
        speech.cancel()
        // A Start that waits is forgotten: a pause ends a scan, so it must not start one on its own once the app is back.
        startWait.cancel()
        if (panel.shownPage == ControlPanel.Page.PAIR && pairing.step == WebPairing.Step.READING) {
            qrReader.stop()
            pairing.enter("QR scanning paused. Tap Scan QR to start again.")
        }
        resetShortcuts()
        trailOverlay?.hide()
        if (panel.shownPage == ControlPanel.Page.JOIN) panel.show(ControlPanel.Page.SETTINGS)
        // Dismiss unanswered offers. A running walk already has its own explicit choice.
        if (roomQuestion != null) {
            roomQuestion = null
            panel.show(ControlPanel.Page.MAIN)
        }
        if (::capture.isInitialized) {
            if (capture.isCapturing || captureRoom != null) finishCapture(WalkEnd.PAUSED)
            camera.close()
        }
        overlay?.controllerLabels(null)
        overlay?.update(null, null, emptyList())
        room.invalidate()
        super.onPause()
    }

    override fun onDestroy() {
        modelsCall?.cancel()
        onClearCompanion()
        removeContactObserver?.invoke()
        removeContactObserver = null
        onCancelCompanion()
        speech.cancel()
        pendingRoom = null
        roomQuestion = null
        roomJoin.clear()
        com.companionintelligence.local.LocalNames.get(this).release()
        qrReader.stop()
        if (panel.shownPage == ControlPanel.Page.PAIR) pairing.cancel()
        pairingIo.shutdown()
        if (::capture.isInitialized) {
            if (capture.isCapturing || captureRoom != null) finishCapture(WalkEnd.PAUSED)
            capture.shutdown()
            camera.shutdown()
            splats.shutdown()
            vision.close()
        }
        roomIo.shutdown()
        settings.diagnostics?.close()
        uploader.close()
        signInIo.shutdownNow()
        probes.shutdownNow()
        // The deletes not confirmed yet are kept (AppSettings) and asked for again at the next launch.
        deletes.shutdownNow()
        overlay?.close()
        overlay = null
        trailOverlay?.close()
        trailOverlay = null
        syncTool.clear()
        room.clear()
        super.onDestroy()
    }

    override fun onRecenter(isUserInitiated: Boolean) {
        super.onRecenter(isUserInitiated)
        Log.i(TAG, "setup: recenter user=$isUserInitiated")
        epochs.bump(SystemClock.elapsedRealtimeNanos())
        panel.releaseAnchor()
        panelFollower.reset()
        resetShortcuts()
        trailOverlay?.hide()
        room.invalidate()
        selection = null
        identify.reset()
        Log.i(TAG, "recenter (user=$isUserInitiated); epoch is now ${epochs.current()}")
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == SceneSpeech.REQUEST_MIC) {
            panel.voicePermissionChanged(speech.granted)
            return // Listening always requires an additional button press.
        }
        if (requestCode == RoomMapper.REQUEST_ROOM) {
            room.permissionResult()
            return
        }
        if (requestCode != REQUEST_CAMERA) return
        val startQr = qrPermissionPending && panel.shownPage == ControlPanel.Page.PAIR && pairing.step == WebPairing.Step.ENTRY
        qrPermissionPending = false
        if (checkSelfPermission(HEADSET_CAMERA) == PackageManager.PERMISSION_GRANTED) {
            camera.open()
            if (startQr) readPairQr()
        } else {
            if (startQr) pairing.enter(CAMERA_UNAVAILABLE)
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
        modelsCall?.cancel()
        modelsCall = null
        models.bind(null)
        roomJoin.clear()
        forgetScene()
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

    private fun roomUser(): SentAs? {
        val server = choice().baseUrl ?: return null
        val (account, unnamed) = sentAs(server)
        return SentAs(server.toString(), account, unnamed).takeIf { it.signedIn() }
    }

    // A code never acts as a Companion login. It only unlocks a single local upload.
    @Volatile private var activeGuest: SentAs? = null
    private var queuedGuest: SentAs? = null
    private var guestAttempt = 0L

    private fun guestServer(): String? {
        if (settings.hasAccount() || portal.signedIn() || settings.session != null) return null
        return choice().baseUrl?.toString()
    }

    private fun captureOwner() = roomUser() ?: activeGuest?.takeIf { it.server == guestServer() }

    override fun onOpenGuestRecovery() {
        if (scanBusy() || startWait.waiting || panel.shownPage != ControlPanel.Page.SETTINGS) return
        val server = guestServer()
        if (server == null) {
            message = "Sign out and save the original server address first."
            panel.render(snapshot())
            return
        }
        guestAttempt++
        panel.openGuest(server, true)
    }

    override fun onGuestChoice(server: String, code: String?, recover: Boolean) {
        if (panel.shownPage != ControlPanel.Page.GUEST || startWait.waiting || scanBusy()) return
        if (server != guestServer()) return panel.guestError("Server or account changed. Go back and try again.")
        val attempt = ++guestAttempt
        if (code == null) {
            if (!recover) startGuest(SentAs(server, null))
            return
        }
        signInIo.execute {
            val allowed = !recover || runCatching { settings.reserveRecoveryAttempt() }.getOrDefault(false)
            val key = if (allowed) runCatching { GuestKey.unlock(server, code, create = !recover) }.getOrNull() else null
            main.post {
                if (!scannerResumed || isDestroyed || attempt != guestAttempt || panel.shownPage != ControlPanel.Page.GUEST) return@post
                if (scanBusy() || startWait.waiting || guestServer() != server) {
                    panel.guestError("Server or account changed. Go back and try again.")
                } else if (!allowed) {
                    panel.guestError("Wait three seconds and try again.")
                } else if (key == null) {
                    panel.guestError(if (recover) GUEST_UNAVAILABLE else "Secure storage unavailable. Retry or choose Live only.")
                } else {
                    val owner = SentAs(server, null, guest = key)
                    if (recover) recoverGuest(owner) else startGuest(owner)
                }
            }
        }
    }

    private fun startGuest(owner: SentAs) {
        queuedGuest = owner
        panel.show(ControlPanel.Page.MAIN)
        startWait.press()
        panel.render(snapshot())
    }

    private fun recoverGuest(owner: SentAs) {
        val restored = runCatching {
            starts.restore(owner) { ScanServerClient(owner.server.toHttpUrl(), http, owner) }
        }.getOrDefault(false)
        val removing = withdrawals.view(owner).waiting.isNotEmpty()
        if (!restored && !removing) return panel.guestError(GUEST_UNAVAILABLE)
        activeGuest = owner
        if (removing) withdrawals.resume()
        if (restored) forgetScene()
        withdrawalMessage = false
        message = if (restored) "Retry save to send this walk, or withdraw in Details." else "Resuming withdrawal."
        panel.show(ControlPanel.Page.MAIN)
        panel.render(snapshot())
    }

    override fun onJoinRoom(code: String) {
        if (panel.shownPage != ControlPanel.Page.JOIN || scanBusy() || startWait.waiting) return
        val user = roomUser()
        if (user != joinDisplayedFor) {
            message = RoomJoin.CHANGED
            panel.show(ControlPanel.Page.MAIN)
            return
        }
        val attempt = roomJoin.begin(user, code)
        panel.render(snapshot())
        if (attempt == null) return
        val owner = attempt.owner
        val client = ScanServerClient(owner.server.toHttpUrl(), http).scanAs(owner.account, owner.unnamed)
        roomIo.execute {
            val reply = try {
                client.joinRoom(code, attempt)
            } catch (_: RuntimeException) {
                JoinResult.Error(RoomJoin.UNAVAILABLE)
            }
            main.post {
                if (isDestroyed || panel.shownPage != ControlPanel.Page.JOIN) return@post
                roomJoin.answer(attempt, roomUser(), reply)
                if (roomJoin.destination != null) message = "Load room and check the floor before Start."
                panel.render(snapshot())
            }
        }
    }

    override fun onCancelJoin() {
        roomJoin.cancelRequest()
    }

    override fun onLeaveRoom() {
        roomJoin.clear()
        message = "Room unlinked. Your next walk uses the default Place."
        panel.render(snapshot())
    }

    private fun canPair() = !scanBusy() && !startWait.waiting && !signIn.exchanging() && !signIn.holding() &&
        settings.portalAccount == null && settings.session == null

    override fun onOpenPairing() {
        if (!canPair()) return
        portal.cancel()
        panel.openPairing(settings.serverAddress)
        pairing.enter()
    }

    /** Explicit confirmation on the pairing page is still required. An external link never sets a destination. */
    private fun openPairLink(source: Intent?): Boolean {
        val text = source?.dataString ?: return false
        if (!text.startsWith("com.companionintelligence.scan.quest://pair#")) return false
        source.data = null
        if (!canPair() || qrPermissionPending) return true
        if (panel.shownPage == ControlPanel.Page.PAIR && pairing.step != WebPairing.Step.ENTRY) return true
        val invite = PairInvite.fromAppLink(text, choice().baseUrl)
        onOpenPairing()
        if (invite == null) pairing.enter("Save your Scan server in Settings first, or scan the QR on your computer here.")
        else pairing.review(invite)
        return true
    }

    override fun onScanPairQr() {
        if (!canPair() || qrPermissionPending || pairing.step != WebPairing.Step.ENTRY) return
        qrPermissionPending = missingCameraPermission() != null
        if (!cameraEnabled || qrPermissionPending) enableCamera()
        if (!qrPermissionPending) readPairQr()
    }

    private fun readPairQr() {
        if (capture.status().cameraError) {
            pairing.enter(CAMERA_UNAVAILABLE)
            return
        }
        pairing.reading()
        qrReader.start { pairing.review(it) }
    }

    override fun onEnterPairCode(address: String, code: String) {
        pairing.review(PairInvite.fromCode(address, code))
    }

    override fun onConfirmPair() {
        if (!canPair()) {
            pairing.enter("Finish your current scan or sign out of Companion Account before pairing.")
            return
        }
        // A stale browser return must not replace the account just approved on the computer.
        settings.pending = null
        pairing.confirm()
    }

    override fun onCancelPair() {
        settings.finishWelcome()
        qrPermissionPending = false
        qrReader.stop()
        pairing.cancel()
        resumeGrantedCamera()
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
            if (text != null) main.post {
                // A cold browser return can arrive on the signed-out QR page.
                if (isFinishing || isDestroyed) return@post
                if (result is QuestSignIn.Finished.SignedIn && panel.shownPage == ControlPanel.Page.PAIR) {
                    qrPermissionPending = false
                    qrReader.stop()
                    pairing.cancel()
                    panel.closePairing()
                    promptForScan()
                } else message = text
            }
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
        if (!panel.startAvailable || scanBusy() || startWait.waiting) return
        if (!settings.walkMode.uploads && uploader.status().canRetrySave) {
            message = "Resolve the interrupted upload in Server mode first."
            panel.render(snapshot())
            return
        }
        if (!starts.reviewHidden && uploader.status().canRetrySave) {
            val asNew = panel.offersNewScan
            message = when {
                !starts.retrySave(captureOwner(), asNew) -> "Check the original sign-in and server."
                asNew -> "Sending the photos as a new scan."
                else -> "Retrying the interrupted scan."
            }
            panel.render(snapshot())
            return
        }
        queuedGuest = null
        Log.i(TAG, "capture: start requested")
        if (settings.walkMode.uploads) startWait.press() else startNow()
        panel.render(snapshot())
    }

    /** Starts a scan to the Scan server chosen now (ServerChoice), as the sign-in that reaches it, once its consent is given. */
    private fun startNow() = beginCapture(null, false, false)

    private fun beginCapture(offer: RoomOffer?, addRoom: Boolean, includeMesh: Boolean) {
        if (roomJoin.busy || panel.shownPage == ControlPanel.Page.JOIN) {
            message = "Finish joining the room, then start again."
            Log.i(TAG, "capture: waiting for join")
            return
        }
        val mode = settings.walkMode
        val guest = queuedGuest
        if (mode.keepsMap && guest?.guest != null) {
            queuedGuest = null
            message = "Guest walks use Server mode. Choose Server in Settings to continue."
            return
        }
        if (!mode.uploads && (guest != null || roomJoin.destination != null || offer != null)) {
            queuedGuest = null
            message = "Leave the shared room or choose Server in Settings."
            return
        }
        if (guest != null && guest.server != guestServer()) {
            queuedGuest = null
            message = "Server or account changed. Start again."
            return
        }
        // Never leave a parallel raw YUV dataset for a code-protected guest.
        val local = settings.recordLocalDataset && guest?.guest == null
        var client: ScanServerClient? = null
        if (mode.uploads) when (val parsed = choice().parsed) {
            is ServerAddress.Parsed.Ok -> client = ScanServerClient(parsed.baseUrl, http, guest)
            is ServerAddress.Parsed.Refused -> {
                message = parsed.reason
                return
            }
            null -> if (!local || mode == WalkMode.HYBRID) {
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
            Log.i(TAG, "capture: camera not ready")
            message = it
            return
        }
        // Consent before the first frame leaves the headset, per server and account (ScanConsent); a local dataset alone
        // sends nothing and asks nothing, and makes Withdraw forget the last scan's session once its capture has started
        // (ScanStarts).
        var approved: RoomWalk? = null
        val start = if (client == null) {
            if (offer != null || roomJoin.invalidateIfChanged(null)) {
                message = "Server changed. Press Start to review again."
                return
            }
            starts.startLocal { capture.start(upload = false, datasetDir = datasetDir) }
        } else {
            val server = client.baseUrl.toString()
            val identity = sentAs(client.baseUrl)
            if (roomJoin.invalidateIfChanged(SentAs(server, identity.first, identity.second))) {
                message = RoomJoin.CHANGED
                return
            }
            if (offer != null && !offer.matches(server, identity)) {
                message = "Server or account changed. Press Start to review again."
                return
            }
            if (guest == null && identity.first == null && identity.second == null) {
                if (server != guestServer()) {
                    message = "Check the server for your account, or sign out before a guest scan."
                } else {
                    guestAttempt++
                    panel.openGuest(server, false)
                }
                return
            }
            val principal = guest ?: SentAs(server, identity.first, identity.second)
            if (offer == null && consent.isGranted(server, principal.consentAccount)) {
                val mapped = trackedPlanes()
                val question = RoomOffer(server, identity, epochs.current(), mapped, room.recovery, room::freezeMesh)
                roomQuestion = question
                val unavailable = when {
                    !room.loaded -> room.status
                    freshHead() == null -> "Look around to restore tracking."
                    mapped.isEmpty() -> room.status
                    else -> "One mapped floor is needed. Check Quest Space Setup."
                }
                Log.i(TAG, "capture: reviewing room, mapped=${question.snapshot != null}")
                panel.askAboutRoom(question.snapshot, server, unavailable,
                    question.recovery,
                    destination = roomJoin.destination?.place)
                return
            }
            if (offer != null && addRoom) {
                approved = offer.approve(epochs.current(), trackedPlanes(), room.permitted(), includeMesh)
                if (approved == null) {
                    message = "Room or tracking changed. Check your map and press Start again."
                    return
                }
            }
            starts.startWalk(client, identity.first, identity.second, roomJoin.destination)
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
            is ScanStarts.Start.Started -> {
                stoppedAsk = null
                walkGrant = start.grant?.let { consent.grantId(it.server, it.account) }
                activeGuest = guest?.takeIf { it.guest != null }
                queuedGuest = null
            }
        }
        if (client != null) {
            val refused = capture.start(upload = true, datasetDir = datasetDir)
            if (refused != null) {
                uploader.finish()
                message = refused
                return
            }
        }
        syncTool.clear()
        syncLost = false
        interruptedByTracking = false
        activeMode = mode
        captureRoom = approved
        inviteSync = approved != null
        captureDestination = roomJoin.consume()
        if (approved != null) Log.i(TAG, "room: approved before capture")
        resetBoxes(epochs.current())
        sceneGeneration++
        splitMaps.clear()
        resetShortcuts()
        Log.i(TAG, "capture: recording started")
        scanStartedMs = SystemClock.elapsedRealtime()
        message = buildString {
            captureDestination?.let { append("${it.place} · ") }
            if (captureRoom != null) append("Room included. ")
            else if (client != null) append("Photos only. ")
            append("Capturing · ${activeMode.title}")
            if (client != null) append(", uploading to ${client.baseUrl.host}")
            if (datasetDir != null) append(", recording ${datasetDir.name}")
        }
    }

    private fun freshHead() = lastPose?.takeIf {
        SystemClock.elapsedRealtimeNanos() - lastPoseNs in -100_000_000L..500_000_000L
    }

    /** Require fresh containment for approval and for both sync samples. */
    private fun trackedPlanes(): List<RoomPlane> {
        val head = freshHead() ?: return emptyList()
        if (!room.permitted()) return emptyList()
        room.update(SystemClock.uptimeMillis(), head.position, force = true)
        return room.planes
    }

    // A new stage origin invalidates the reviewed geometry. Close the queue
    // before publishing a pose from that origin. Never attach the old room to
    // a later segment or start another upload without reviewing the map again.
    private fun endMappedSegment() {
        if (!::capture.isInitialized || !capture.isCapturing) return
        if (captureRoom == null) {
            // This walk goes on. The new origin would drop everything found so far, so that part is saved first.
            readMap()?.let { saveMap(it, WalkEnd.NEW_ORIGIN) }
            return
        }
        Log.i(TAG, "capture: tracking changed, ending mapped walk")
        settings.diagnostics?.report(QuestDiagnostics.Failure.TRACKING)
        interruptedByTracking = true
        onStopCapture()
    }

    override fun onPauseForReview(paused: Boolean) {
        if (!capture.isCapturing) return
        capture.pauseForReview(paused)
        resetAim()
        handShortcuts.reset()
        Log.i(TAG, if (paused) "capture: review paused" else "capture: review resumed")
    }

    override fun onStopCapture() {
        if (!capture.isCapturing) return
        Log.i(TAG, "capture: stop requested")
        finishCapture(if (interruptedByTracking) WalkEnd.TRACKING else WalkEnd.STOP)
        panel.show(ControlPanel.Page.MAIN)
        panel.render(snapshot())
    }

    /** The map of this stretch of tracking. A pause can find the head and the room gone already, so neither is asked for again. */
    private fun readMap(): WalkMap? = if (!capture.isCapturing || !activeMode.keepsMap) null else
        capture.sceneGraph.found(epochs.current()).map(liveEditor(), identify.names, room.permitted())

    /** Writes [map] if it holds anything, and says so on the panel either way, after [notice]. */
    private fun saveMap(map: WalkMap, end: WalkEnd, notice: String? = null) {
        val outcome = end.outcome(activeMode, map, splitMaps.any) ?: return
        message = listOfNotNull(notice, outcome.text).joinToString(" ")
        if (!outcome.save) return
        splitMaps.writing(end)
        val generation = sceneGeneration
        val directory = localMapFolder
        roomIo.execute {
            var saved = false
            val result = try {
                val file = LocalMap.save(directory, map.boxes, map.names, map.planes, map.epoch)
                saved = true
                "Saved ${map.boxes.size} tags in ${LocalMap.FOLDER}/${file.name}"
            } catch (_: Exception) { "Local map could not be saved. Check storage." }
            val count = LocalMap.count(directory)
            main.post {
                localMaps = count
                if (!isDestroyed && generation == sceneGeneration) {
                    if (!splitMaps.written(end, saved, capture.isCapturing)) return@post
                    message = listOfNotNull(notice, end.says(result)).joinToString(" ")
                    panel.render(snapshot())
                }
            }
        }
    }

    override fun onDeleteLocalMaps() {
        splitMaps.clear()
        val directory = localMapFolder
        roomIo.execute {
            val left = LocalMap.deleteAll(directory)
            main.post {
                localMaps = left
                message = if (left == 0) "Local maps deleted." else "Not every local map could be deleted. Try again."
            }
        }
    }

    /** Send exactly the pre-approved payload once, however the walk ends. */
    private fun finishCapture(end: WalkEnd) {
        val deliberate = end == WalkEnd.STOP
        val map = readMap()
        identify.reset()
        onClearCompanion()
        if (panel.shownPage == ControlPanel.Page.COMPANION || panel.shownPage == ControlPanel.Page.MODELS) {
            panel.show(ControlPanel.Page.MAIN)
        }
        onCancelCompanion()
        // Capture the last tracked counts only for a deliberate Stop. Never let an
        // unavailable assistant or invalid sign-in interrupt saving the walk.
        val owner = if (deliberate) uploader.questionOwner() else null
        val session = if (owner != null) uploader.status().sessionId else null
        val grant = walkGrant
        walkGrant = null
        val origin = epochs.current()
        val tracked = owner != null && freshHead() != null
        val anchors = if (tracked) {
            val tags = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())
                ?.takeUnless { it.doorwayPreview }?.anchors.orEmpty()
            liveEditor()?.merged(tags) ?: tags
        } else emptyList()
        capture.stop()
        resetShortcuts()
        trailOverlay?.hide()
        val save = captureRoom?.finish(epochs.current(), room.permitted(), room.planes,
            syncTool.point, syncTool.active || syncLost)
        captureRoom = null
        syncTool.clear()
        syncLost = false
        val roomToSave = save?.room?.let { approved ->
            if (approved.epoch == boxEpoch) approved.withBoxes(boxEditor.edits) else approved
        }
        uploader.finish(roomToSave, save?.notice, captureDestination)
        stoppedAsk = if (owner != null && session != null && grant != null && save?.notice == null)
            SavedAsk(owner, grant, session, sceneGeneration, origin, roomToSave?.count ?: 0,
                WalkCounts(anchors, tracked, roomToSave?.planeLabels)) else null
        resetBoxes(-1)
        captureDestination = null
        if (save != null) Log.i(TAG, when {
            save.room == null -> "room: skipped"
            save.room.sync != null -> "room: queued with sync"
            else -> "room: queued without sync"
        })
        // The upload receipt, never the act of queuing, confirms the save.
        message = save?.notice
        if (map != null) {
            saveMap(map, end, save?.notice)
            // Where the outcome is shown, also for a wearer who comes back after a pause.
            panel.show(ControlPanel.Page.MAIN)
        }
    }

    override fun onCancelRoom() {
        roomQuestion = null
        message = "Scan not started."
    }

    override fun onReviewInput(event: String) {
        Log.i(TAG, "capture: review $event")
    }

    override fun onPanelInput(event: String) {
        Log.i(TAG, "capture: touch $event")
    }

    override fun onRoomDecision(add: Boolean, includeMesh: Boolean) {
        val offer = roomQuestion ?: return
        roomQuestion = null
        Log.i(TAG, "capture: room choice, include=$add mapped=${offer.snapshot != null}")
        if (add && offer.snapshot == null) {
            // Loading or changing permissions may pause the activity. Do not start implicitly.
            // Main shows the current room status, including errors and completed maps.
            message = null
            if (!scanBusy() && offer.mayRequest(room.recovery, room.planes)) {
                if (room.loaded) room.clear()
                onLoadRoom()
            }
        } else {
            beginCapture(offer, add, includeMesh)
        }
        panel.render(snapshot())
    }

    /** The consent page's answer. Allow grants the server and account the page showed, then starts: Start asks again if either changed. */
    override fun onConsent(allowed: Boolean) {
        if (identify.answered(allowed)) return
        if (queuedGuest?.let { it.server != guestServer() } == true) {
            starts.answer(false)
            queuedGuest = null
            message = "Server or account changed. Start again."
            return
        }
        val asked = starts.answer(allowed) ?: return
        if (!allowed) queuedGuest = null
        if (allowed && !consent.isGranted(asked.server, asked.account)) {
            message = "Check headset storage. No photos sent."
            return
        }
        if (!allowed) {
            message = "Not started: nothing was sent"
            return
        }
        // Allow can arrive while an account change is finishing. Recheck the destination
        // through StartWait even if the idle panel has already switched to Waiting.
        startWait.press()
        panel.render(snapshot())
    }

    /**
     * Withdraw, confirmed on the panel: the scan stops at once and sends nothing more (its queued frames are dropped and it
     * is not finalized), the consent it ran under is withdrawn (the next scan asks again), and the session it sent is
     * deleted with its frames and every scan made from them (Withdrawals), as soon as the session exists when it is still
     * being opened. A local dataset stays on the headset: nothing of it was sent.
     */
    override fun onWithdraw() {
        if (!starts.mayWithdraw(captureOwner())) return
        resetBoxes(-1)
        captureDestination = null
        roomQuestion = null
        syncTool.clear()
        captureRoom = null
        capture.stop()
        forgetScene()
        identify.withdrawn()
        // First, so a session the uploader hands over (now, or from the worker once it opens) is this withdrawal's.
        withdrawals.begin()
        val withdrawn = starts.withdraw()
        Log.i(TAG, "withdraw: $withdrawn")
        // DELETING was handed over already; OPENING is handed over when the server answers the open.
        if (withdrawn == KeyframeUploader.Withdrawn.NOTHING_SENT) withdrawals.nothingSent()
        message = null
        withdrawalMessage = true
    }

    override fun onWalkMode(mode: WalkMode) {
        if (scanBusy() || startWait.waiting || starts.asking != null || roomQuestion != null ||
            roomJoin.busy || queuedGuest != null || (!mode.uploads && uploader.status().canRetrySave)) return
        if (!mode.uploads && roomJoin.destination != null) {
            message = "Leave the shared room first."
            return
        }
        identify.reset()
        settings.walkMode = mode
        message = mode.hint
        panel.render(snapshot())
    }

    override fun onRecordDatasetChanged(on: Boolean) {
        settings.recordLocalDataset = on
    }

    override fun onIdentifyOnPinchChanged(on: Boolean) {
        settings.identifyOnPinch = on
        identify.settingChanged(on)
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

    /** Apply the preferred wrist on the next frame, after the Settings tap ends. */
    override fun onPanelWristChanged(wrist: Hand) {
        if (panelWrist == wrist) return
        settings.panelWrist = wrist
        panelWrist = wrist
    }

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
        // A rejected head sample must never replay the previous frame's hand joints.
        inputDisplayTimeNs = 0L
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
        // STAGE reports an exact zero position before head tracking is available.
        // Never publish that placeholder as a teleport to the floor.
        if (pose.position == Vec3.ZERO) return
        val previous = lastPose
        if (previous != null && EpochTracker.isTrackingJump(previous, pose, stamp.realtimeNs - lastPoseNs)) {
            if (epochs.noteJump(stamp.realtimeNs)) {
                panel.releaseAnchor()
                Log.i(TAG, "setup: pose discontinuity")
                room.invalidate()
            }
        }
        if (poses.add(stamp.realtimeNs, pose, stamp.xrTimeNs, stamp.source)) {
            lastPose = pose
            lastPoseNs = stamp.realtimeNs
            inputDisplayTimeNs = if (timing?.isValid == true) stamp.xrTimeNs ?: 0L else 0L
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

    private fun resetShortcuts() {
        startShortcut.reset()
        stopShortcut.reset()
        askShortcut.reset()
        handShortcuts.reset()
        gestureEdges.reset()
        resetAim()
    }

    private fun resetAim() {
        handPinch.reset()
        lastInputState = ""
        pointer = null
        canAimByHead = false
        syncTool.forgetAim()
        rayPress.press(false, false)
        gazePress.press(false, false)
    }

    /**
     * Use the local AvatarBody hand or controller for each side. The chosen wrist carries the panel.
     * An active stylus always operates it from the other side. DirectTouchKeeper prevents self-pokes.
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
        val desired = PanelHands.holding(held, panelWrist)
        val touching = panel.touchingPanel || panel.pressingCaptureControl || panel.fingerOnPanel
        val hands = if (touching) panelHands ?: desired else desired
        if (hands != panelHands) {
            // Release the previous wrist's hold, keeping the actual visible pose
            // for ray exclusion and the transition to the new wrist.
            if (panelHands != null) {
                panelFollower.changeWrist()
                Log.i(TAG, "[stylus] the panel follows the ${hands.panel.word} hand now")
            }
            panelHands = hands
        }
        val leftHand = body?.leftHand
        val rightHand = body?.rightHand
        val leftController = leftHand?.tryGetComponent<Controller>()
        val rightController = rightHand?.tryGetComponent<Controller>()
        // Where the hands are, so that no hand goes into a pinched object's picture (capture/HandTrace).
        if (::capture.isInitialized && capture.isCapturing) capture.handsSeen(epochs.current(), SystemClock.elapsedRealtimeNanos(),
            leftHand?.let { trackedPosition(it, leftController) }, rightHand?.let { trackedPosition(it, rightController) })
        // B remains usable even with the hand panel out of reach. Only stop recording,
        // never make the subsequent room-sharing choice or approve a sign-in.
        val physical = rightController?.isActive == true && rightController.type == ControllerType.CONTROLLER &&
            held != Hand.RIGHT
        val leftActive = leftController?.isActive == true && leftController.type == ControllerType.CONTROLLER &&
            held != Hand.LEFT
        val headTracked = freshHead() != null
        if (headTracked && panel.shownPage == ControlPanel.Page.CONTROLS) {
            overlay?.controllerLabels(head,
                if (leftActive) trackedPosition(leftHand, leftController) else null,
                if (physical) trackedPosition(rightHand, rightController) else null)
        } else overlay?.controllerLabels(null)
        val xDown = leftActive && leftController != null && (leftController.buttonState and ButtonBits.ButtonX) != 0
        if (startShortcut.update(leftActive, xDown, panel.shortcutStartAvailable && headTracked && !touching)) {
            Log.i(TAG, "capture: controller start")
            panel.startFromController()
        }
        val bDown = physical && rightController != null && (rightController.buttonState and ButtonBits.ButtonB) != 0
        if (stopShortcut.update(physical, bDown, ::capture.isInitialized && capture.isCapturing)) {
            Log.i(TAG, "capture: controller stop")
            panel.stopFromShortcut()
        }
        val aDown = physical && rightController != null &&
            (rightController.buttonState and ButtonBits.ButtonA) != 0
        // A separate hold after release on the mapped review only. Consume the
        // completion frame so A cannot also pick an object in the new walk.
        if (panel.updateRoomHold(physical && headTracked, aDown)) return
        val yDown = leftActive && leftController != null && (leftController.buttonState and ButtonBits.ButtonY) != 0
        if (askShortcut.update(leftActive, yDown,
                headTracked && !touching && !syncing && !xDown && !aDown && !bDown && panel.askAvailable)) {
            Log.i(TAG, "companion: controller shortcut")
            panel.openAskShortcut()
        }
        val editing = panel.shownPage == ControlPanel.Page.EDIT && liveEditor() != null
        val picking = headTracked && !touching && (editing ||
            panel.shownPage == ControlPanel.Page.MAIN || panel.shownPage == ControlPanel.Page.SCENE)
        val hand = hands.pressing
        val input = hand.of(leftController, rightController)
        val tracked = hand.of(leftHand, rightHand)?.takeIf { input?.isActive == true }
        if (aimSource != tracked?.id) {
            resetAim()
            handShortcuts.reset()
            aimSource = tracked?.id
        }
        // Only a right controller without an operating pointer can use gaze
        // for a floor mark. A blocked or invalid hand ray never becomes gaze.
        canAimByHead = picking && physical && tracked == null
        val trigger = hand.of(ButtonBits.ButtonTriggerL, ButtonBits.ButtonTriggerR)
        val pen = mxInkReading?.takeIf { it.ownActionsSynced }?.hand(hand)?.takeIf { it.active && it.holdsStylus }
        val sdkDown = input != null && ((input.buttonState and trigger) != 0 ||
            (pen != null && (pen.middleForce >= .5f || pen.tipForce > .1f)))
        var panelAim = false
        pointer = if (!picking) null else tracked?.tryGetComponent<Transform>()?.transform?.let { p ->
            val q = Quat(p.q.x.toDouble(), p.q.y.toDouble(), p.q.z.toDouble(), p.q.w.toDouble())
            val pos = trackedPosition(tracked, input) ?: return@let null
            if (!q.isFinite() || q.norm() !in .5..1.5) return@let null
            val ray = RigidPose(pos, q.normalized())
            panelAim = ray.nearPanel(panelFollower.current, PANEL_WIDTH_M, PANEL_HEIGHT_M)
            if (panelAim) null else ray
        }
        val activeHand = tracked != null && input?.type == ControllerType.HAND && pen == null
        val index = if (activeHand && syncing && pointer != null)
            handInput.index(scene, hand, inputDisplayTimeNs) else HandPinch.UNAVAILABLE
        val down = handPinch.down(now, sdkDown, index)
        if (index == HandPinch.SYSTEM) pointer = null
        if (syncing && pointer == null && !canAimByHead) syncTool.forgetAim()

        // Thumb shortcuts use a curled hand. The runtime can briefly hide
        // its ray even when the tracked hand is actively reporting gestures.
        val pulse = gestureEdges.take(now)
        val practice = panel.shownPage == ControlPanel.Page.CONTROLS
        val blocked = when {
            !scannerResumed || !headTracked -> "tracking"
            !practice && panel.shownPage != ControlPanel.Page.MAIN -> "page"
            touching || panelAim -> "panel"
            !activeHand -> "inactive hand"
            syncing -> "sync"
            down -> "pinch"
            aDown || bDown || xDown || yDown -> "controller"
            else -> null
        }
        if (blocked != null) {
            handShortcuts.reset()
            if (pulse != 0 && now - lastGestureLogMs >= 120L) {
                Log.i(TAG, "input: thumb blocked=$blocked")
                lastGestureLogMs = now
            }
            // Practice has no capture or Ask route. Do not leave a stale
            // first-gesture hint after a pinch, hand loss or page change.
            val hint = if (practice) when (blocked) {
                "inactive hand" -> "Show your ${hand.word} hand without a controller."
                "tracking" -> "Waiting for tracking."
                else -> "Release, then try again away from the menu."
            } else null
            panel.thumbFeedback(handShortcuts, hand, hint)
        } else {
            val micro = tracked?.tryGetComponent<Microgestures>()
            if (lastGestureComponent != (micro != null)) {
                lastGestureComponent = micro != null
                Log.i(TAG, "input: avatar thumb component=" + lastGestureComponent)
            }
            val state = (micro?.microgestureState ?: 0) or pulse
            val changed = (micro?.changedMicrogestures ?: 0) or pulse
            micro?.recycle()
            val action = handShortcuts.update(now, hand, state, changed,
                panel.shortcutStartAvailable, ::capture.isInitialized && capture.isCapturing, panel.askAvailable, practice)
            val outcome = handShortcuts.result
            if (outcome != null && (outcome == HandShortcuts.Result.FIRST ||
                    outcome == HandShortcuts.Result.RECOGNIZED || now - lastGestureLogMs >= 120L)) {
                val context = if (practice) "practice" else "main"
                val signal = if (pulse != 0) "listener" else "component"
                Log.i(TAG, "input: thumb $context $signal ${handShortcuts.detected ?: "none"} $outcome")
                lastGestureLogMs = now
            }
            val hint = if (practice && lastGestureBlock != null && outcome == null)
                "Try twice with your ${hand.word} hand. No action will run." else null
            panel.thumbFeedback(handShortcuts, hand, hint)
            if (!practice && action != null) {
                Log.i(TAG, "hand shortcut: $action")
                when (action) {
                    HandShortcuts.Action.START -> panel.startFromController()
                    HandShortcuts.Action.STOP -> panel.stopFromShortcut()
                    HandShortcuts.Action.ASK -> panel.openAskShortcut()
                }
                resetAim()
                return
            }
        }
        lastGestureBlock = blocked
        val gesture = editing && boxEditor.active
        val press = rayPress.press(!gesture && pointer != null, down)
        val gaze = gazePress.press(!gesture && picking && physical && (!syncing || syncRay(head) != null), aDown)
        if (syncing) {
            val state = when {
                !headTracked -> "tracking"
                touching || panelAim -> "panel"
                index == HandPinch.SYSTEM -> "system"
                canAimByHead -> "head"
                pointer == null -> "no ray"
                !activeHand -> "controller"
                index == HandPinch.UNAVAILABLE -> "hand SDK"
                else -> "hand index"
            }
            if (state != lastInputState && now - lastInputLogMs >= 450L) {
                Log.i(TAG, "input: sync source=" + state)
                lastInputState = state
                lastInputLogMs = now
            }
            if (press || gaze) Log.i(TAG, "input: sync edge=" + when {
                gaze -> "A"
                !activeHand -> "trigger"
                sdkDown -> "SDK pinch"
                else -> "index pinch"
            })
        }
        if (gesture) {
            // A second pinch (or trigger) fits the actual span of the two tracked grips.
            // No ray aimed through a panel, or held over a tracking loss, can commit a change.
            val other = hands.panel
            val partner = other.of(leftController, rightController)
            val otherTrigger = other.of(ButtonBits.ButtonTriggerL, ButtonBits.ButtonTriggerR)
            val secondDown = partner?.isActive == true && (partner.buttonState and otherTrigger) != 0
            val second = other.of(leftHand, rightHand)?.takeIf { partner?.isActive == true }
                ?.let { trackedPosition(it, partner) }?.let { RigidPose(it, Quat.IDENTITY) }
            val tip = if (pen != null && pen.tipForce > .1f) pen.tipInAim?.let { t ->
                pointer?.let { it.position + it.rotation.rotate(Vec3(t.x.toDouble(), t.y.toDouble(), -t.z.toDouble())) }
            } else null
            if (boxEditor.update(epochs.current(), pointer, down, room.planes, second, secondDown, point = tip)) {
                selectEditedBox()
                panel.render(snapshot())
            }
        } else when (val by = PickedBy.of(aButton = gaze, press = press)) {
            // In a sync walk A marks along the sync ray; otherwise it takes what the head points at.
            PickedBy.A_BUTTON -> (if (syncing) syncRay(head) else head)?.let { selectAtRay(it, head, by) }
            PickedBy.POINTING -> pointer?.let { selectAtRay(it, head, by, handPress = activeHand) }
            null -> Unit
        }
        val left = leftHand?.let { trackedPosition(it, leftController) }
        val right = rightHand?.let { trackedPosition(it, rightController) }
        logPanelPosition(now, head, hands.panel, left, right)
        // While a stylus is set, or the layer finds one: the hand it is in, else the one the setting names.
        (held ?: mxInkFinding.found(stylus.hand) ?: stylus.hand)?.let {
            logStylus(now, it, held, leftHand, rightHand, leftController, rightController)
        }
        // Shortcuts and release edges above still run when tracking is stale.
        // Never carry a wrist pose into a stale head coordinate frame.
        if (!headTracked) {
            panel.cancelContact()
            return
        }
        // A pin lives only in the current tracking frame. Walking out of reach
        // must not strand Stop or leave the menu behind the wearer indefinitely.
        if (panel.anchored && !touching && (panel.readingQr || !panelFollower.canKeepPin(head))) {
            panel.releaseAnchor()
        }
        val next = panelFollower.update(
            now, dt, head,
            panelHand = hands.panel.of(left, right),
            pressingHand = hands.pressing.of(left, right),
            pairing = panel.shownPage == ControlPanel.Page.PAIR,
            readingQr = panel.readingQr,
            recording = ::capture.isInitialized && capture.isCapturing,
            review = panel.shownPage == ControlPanel.Page.ROOM || panel.shownPage == ControlPanel.Page.CONSENT ||
                panel.shownPage == ControlPanel.Page.SAVE_SYNC,
            startScreen = panel.shownPage == ControlPanel.Page.MAIN,
            interacting = touching || (input?.isActive == true && picking && down && pointer == null),
            wrist = hands.panel,
            pinned = panel.anchored,
            editing = panel.shownPage == ControlPanel.Page.EDIT || syncing,
        )
        val changes = directTouch.update(hands, held, detachedPanel = !panelFollower.onWrist) { hand ->
            val e = hand.of(leftHand, rightHand)
            val c = hand.of(leftController, rightController)
            if (e != null && c != null) ControllerTouch(e, c) else null
        }
        for (change in changes) Log.i(TAG, "[hand-panel] $change")
        if (next == null) return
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
        if (controller?.isActive != true) return null
        val t = hand.tryGetComponent<Transform>()?.transform?.t ?: return null
        val p = Vec3(t.x.toDouble(), t.y.toDouble(), t.z.toDouble())
        return if (p.isFinite() && p.length() > 0.05) p else null
    }

    /**
     * HEADSET_CAMERA is the one that decides, and it is asked for alone (CameraAccess). If the camera still
     * refuses to open, PassthroughCamera reports the SecurityException on the panel, and Retry camera asks for CAMERA.
     */
    private fun openCameraIfPermitted(askIfMissing: Boolean) {
        val missing = missingCameraPermission()
        if (askIfMissing && missing != null) {
            requestPermissions(arrayOf(missing), REQUEST_CAMERA)
        } else if (checkSelfPermission(HEADSET_CAMERA) == PackageManager.PERMISSION_GRANTED) {
            camera.open()
        }
    }

    private fun missingCameraPermission() = CameraAccess.missing(camera.openRefused) {
        checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
    }

    private fun newDatasetDir(): File? {
        val root = getExternalFilesDir(null) ?: return null
        // Stop and Start can both be tapped within one second.
        val name = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.ROOT).format(Date())
        return File(File(root, "mq3drecon"), name)
    }

    private fun forgetScene() {
        stoppedAsk = null
        walkGrant = null
        identify.reset()
        onClearCompanion()
        onCancelCompanion()
        speech.cancel()
        pendingRoom = null
        capture.sceneGraph.clear()
        trailOverlay?.hide()
        syncTool.clear()
        room.clear()
        selection = null
        sceneGeneration++
        overlay?.update(null, null, emptyList())
    }

    override fun onLoadRoom() {
        if (scanBusy()) return
        if ((selection ?: 0L) < 0) selection = null
        settings.roomHidden = room.loaded
        room.request()
    }

    override fun onSceneSelection(frameIndex: Int?, itemId: String?) {
        editHint = null
        selection = itemId?.toLongOrNull()
        if (selection != null) Log.i(TAG, if (frameIndex == null) "scene: selected plane (panel)" else "scene: selected box (panel)")
    }

    private fun selectedBox(): SceneAnchor? {
        val id = selection?.takeIf { it > 0 } ?: return null
        val editor = liveEditor() ?: return null
        editor.edits.firstOrNull { it.id == id }?.let { return it }
        if (id in editor.deleted) return null
        return capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())?.anchors
            ?.firstOrNull { it.id == id }?.aligned(roomYaw(room.planes))?.bounded(room.planes)
    }

    private fun selectEditedBox() {
        editHint = null
        selection = boxEditor.selectedId
        panel.setSceneSelectionFromGaze(selection?.toString())
    }

    override fun onBoxAction(action: ControlPanel.BoxAction, target: Long?, label: String) {
        val editor = liveEditor() ?: return
        if (panel.shownPage != ControlPanel.Page.EDIT || syncTool.placing) return
        val box = selectedBox()?.takeIf { it.id == target }
        val accepted = when (action) {
            ControlPanel.BoxAction.CANCEL -> editor.cancel()
            ControlPanel.BoxAction.CLEAR -> {
                selection = null
                panel.setSceneSelectionFromGaze(null)
                true
            }
            ControlPanel.BoxAction.CREATE -> editor.create(label.ifBlank { "Object" })
            ControlPanel.BoxAction.UNDO -> editor.undo()
            ControlPanel.BoxAction.FIT -> box != null && editor.fit(box)
            ControlPanel.BoxAction.MOVE -> box != null && editor.move(box)
            ControlPanel.BoxAction.RENAME -> box != null && editor.rename(box, label)
            ControlPanel.BoxAction.DELETE -> box != null && editor.delete(box)
        }
        editHint = when {
            accepted -> null
            editor.prompt != null -> editor.prompt
            action == ControlPanel.BoxAction.RENAME -> "Choose a different, non-empty name."
            else -> "Select a current box and try again."
        }
        if (accepted && !editor.active && action != ControlPanel.BoxAction.CLEAR &&
            action != ControlPanel.BoxAction.CANCEL) selectEditedBox()
        panel.render(snapshot())
    }

    private fun boxStatus(saves: Boolean): ControlPanel.Boxes? {
        val editor = liveEditor()?.takeUnless { syncTool.placing } ?: return null
        val box = selectedBox()
        val size = editor.preview?.halfSize ?: box?.halfSize
        return ControlPanel.Boxes(
            id = box?.id, label = box?.label.orEmpty(),
            dimensions = size?.let { String.format(Locale.US, "%.2f × %.2f × %.2f m", it.x * 2, it.y * 2, it.z * 2) }.orEmpty(),
            busy = editor.active, prompt = editHint ?: editor.prompt,
            canUndo = editor.canUndo, changeCount = editor.edits.size, savesWithRoom = saves,
        )
    }

    override fun onReviewBox() {
        Log.i(TAG, "scene: reviewed box (panel)")
    }

    override fun onPrepareVoice() {
        // A permission prompt can pause the activity and finalize a running scan.
        if (!scanBusy()) speech.requestPermission()
    }

    override fun onAskVoice(ready: () -> Unit, done: (SceneQuestion?, SpeechIssue?) -> Unit) = speech.listen(ready, done)

    override fun onCancelVoice() = speech.cancel()

    override fun onDictate(ready: () -> Unit, done: (String?, SpeechIssue?) -> Unit) = speech.dictate(ready, done)

    override fun onClearCompanion() {
        if (::capture.isInitialized) capture.rescan.clear()
        onClearChatForWristGuide()
    }

    override fun onClearChatForWristGuide() {
        if (questionCall != null) onCancelCompanion()
        conversation.clear()
        readback.stop()
    }

    private fun verifiedSave(): SavedAsk? {
        val saved = stoppedAsk ?: return null
        val upload = uploader.status()
        val owner = roomUser()
        val grant = owner?.let { consent.grantId(it.server, it.consentAccount) }
        if (capture.isCapturing || starts.reviewHidden ||
            !saved.sameWalk(owner, grant, sceneGeneration, epochs.current(), upload, room.permitted())) {
            stoppedAsk = null
            return null
        }
        return saved.takeIf { it.verified(upload) }
    }

    private fun mayReadAnswer() = panel.shownPage == ControlPanel.Page.COMPANION &&
        (if (capture.isCapturing) uploader.questionOwner()?.let { it == roomUser() } == true
         else verifiedSave() != null)

    override fun onPrepareReadback() {
        if (mayReadAnswer()) readback.prepareForRead()
    }

    override fun onReadCompanion(answer: String, started: () -> Unit, done: (Boolean) -> Unit) {
        if (!mayReadAnswer()) return done(false)
        readback.read(answer, started, done)
    }

    override fun onStopReading() = readback.interrupt()

    override fun onCancelCompanion() {
        questionRevision++
        if (questionCall != null) readback.stop()
        questionCall?.cancel()
        questionCall = null
    }

    override fun hasPinnedRescan() = ::capture.isInitialized && capture.isCapturing && capture.rescan.active

    override fun onLocalRescan(question: String): CompanionReply {
        val command = rescanCommand(question)
        if (command == null || !capture.isCapturing || panel.shownPage != ControlPanel.Page.COMPANION)
            return CompanionReply("Start a walk to guide a rescan.", answered = false)
        onCancelCompanion()
        val now = SystemClock.elapsedRealtimeNanos()
        return capture.rescan.answer(command, now, epochs.current(), rescanCamera(now), selection,
            rescanTags(capture.sceneSnapshot(now)), rescanPlanes())
    }

    private fun rescanCamera(now: Long): RigidPose? {
        val head = freshHead()?.takeIf { now - lastPoseNs in -100_000_000L..200_000_000L }
        return head?.let { pose ->
            capture.calibration?.takeIf { it.hasLensPose }?.let {
                CoordinateConversions.cameraPoseInScene(pose, it.headFromCamera)
            }
        }
    }

    private fun rescanTags(snapshot: SceneSnapshot?): List<SceneAnchor> {
        val current = snapshot?.takeUnless { it.doorwayPreview }
        // The scene graph can retain markers between photos. Only a current detection or an
        // explicitly edited box may supply a local target. Never turn the edited name into chat.
        val tags = current?.anchors.orEmpty().filter { tag -> current?.nodes?.any { it.id == tag.id } == true }
        return liveEditor()?.merged(tags) ?: tags
    }

    private fun rescanPlanes() = if (room.loaded && room.permitted()) room.planes else emptyList()

    private fun canChooseFor(user: SentAs?) = !capture.isCapturing || (user != null && user == uploader.questionOwner())

    override fun onLoadModels() {
        if (panel.shownPage != ControlPanel.Page.MODELS) return
        val owner = roomUser()
        models.bind(owner)
        if (owner != null && models.view.signedIn && canChooseFor(owner)) {
            modelsCall?.cancel()
            val ticket = models.begin()
            modelsCall = companion.models(owner) { ids ->
                main.post {
                    if (isDestroyed || ticket != models.view.revision) return@post
                    modelsCall = null
                    models.bind(roomUser())
                    models.receive(ticket, ids.takeIf { canChooseFor(owner) })
                    panel.render(snapshot())
                }
            }
        }
        panel.render(snapshot())
    }

    override fun onChooseModel(ticket: Long, id: String): Boolean {
        if (panel.shownPage != ControlPanel.Page.MODELS) return false
        val owner = roomUser()
        models.bind(owner)
        val previous = models.view.selected
        val changed = canChooseFor(owner) && models.select(ticket, id)
        if (changed && previous != models.view.selected) conversation.clear()
        panel.render(snapshot())
        return changed
    }

    override fun onAskCompanion(question: String, done: (CompanionReply) -> Unit) {
        if (rescanCommand(question) != null) return done(if (capture.isCapturing) onLocalRescan(question)
            else CompanionReply("Start a walk to rescan.", answered = false))
        val saved = verifiedSave()
        val owner = saved?.owner ?: uploader.questionOwner().takeIf { capture.isCapturing }
        if (owner == null || owner != roomUser() ||
            panel.shownPage != ControlPanel.Page.COMPANION || question.isBlank() || question.length > 240
        ) {
            onClearCompanion()
            return done(CompanionReply("Start a signed-in scan to ask about the live view.", answered = false))
        }

        onCancelCompanion()
        val generation = sceneGeneration
        val scope = CompanionHistory.Scope(owner, generation, epochs.current())
        val counts = saved?.counts ?: run {
            val eye = freshHead()
            val tracking = eye != null
            val anchors = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())?.anchors.orEmpty()
            val live = liveEditor()?.merged(anchors) ?: anchors
            viewQuestion(question, eye, selection, live, if (room.permitted()) room.planes else emptyList()) {
                val body = Query.where { has(AvatarBody.id) }.eval()
                    .firstOrNull { it.isLocal() && it.getComponent<AvatarBody>().isPlayerControlled }
                    ?.getComponent<AvatarBody>()
                listOfNotNull(body?.leftHand, body?.rightHand).mapNotNull { hand ->
                    val input = hand.tryGetComponent<Controller>()
                    if (input?.isActive == true && input.type == ControllerType.HAND) trackedPosition(hand, input) else null
                }
            }?.let { return done(it) }
            // A visible local room map is not consent to share its counts on a photos-only walk.
            val planes = room.planes.takeIf {
                tracking && room.loaded && room.permitted() && captureRoom?.let { walk ->
                    walk.mismatch(epochs.current(), it) == null
                } == true
            }
            WalkCounts(live, tracking, planes?.map { it.label })
        }
        models.bind(owner)
        val choice = models.view
        if (choice.blocked || choice.loading) {
            return done(CompanionReply(if (choice.loading) "Checking AI models. Try again in a moment."
                else "Model unavailable. Choose another AI model.", answered = false))
        }
        val revision = questionRevision
        questionCall = companion.ask(owner, question, counts, uploader.status().sent,
            conversation.previous(scope), modelId = choice.selected) { reply ->
            main.post {
                if (revision != questionRevision) return@post
                questionCall = null
                if (!isDestroyed && generation == sceneGeneration && panel.shownPage == ControlPanel.Page.COMPANION) {
                    val current = if (saved != null) verifiedSave() === saved
                        else capture.isCapturing && owner == uploader.questionOwner() && owner == roomUser()
                    if (current && scope.epoch == epochs.current()) {
                        if (!reply.answered) readback.stop()
                        if (reply.modelRejected && choice.revision == models.view.revision) models.reject()
                        val answer = if (saved == null) reply else reply.copy(find = null, guide = false)
                        conversation.remember(scope, question, answer)
                        done(answer)
                    } else {
                        onClearCompanion()
                        done(CompanionReply("Scan or account changed. Start a new question.", answered = false))
                    }
                }
            }
        }
        // A long draft may have outlived the text-free binding. Send the
        // question first and give the speech service no text or audio.
        onPrepareReadback()
    }

    override fun onExportRoom(confirmedPlanes: List<String>) {
        if (scanBusy() || !room.permitted() || room.planes.isEmpty() || pendingRoom != null ||
            room.planes.map { it.id.toString() } != confirmedPlanes
        ) {
            message = "Room unavailable. Load the room when idle."
            return
        }
        // The system picker can pause the app and invalidate tracking. Save the confirmed snapshot only.
        pendingRoom = room.planes.toList()
        val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(Intent.EXTRA_TITLE, "companion-room.json")
            putExtra(Intent.EXTRA_LOCAL_ONLY, true)
        }
        try {
            startActivityForResult(picker, REQUEST_ROOM_FILE)
        } catch (_: RuntimeException) {
            pendingRoom = null
            message = "No file picker available on this headset."
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_ROOM_FILE) return
        val snapshot = pendingRoom ?: return
        pendingRoom = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri?.scheme != "content" || !room.permitted()) {
            message = "Room export canceled."
            return
        }
        val generation = sceneGeneration
        message = "Saving room outlines…"
        roomIo.execute {
            val saved = runCatching {
                val bytes = roomJson(snapshot).toByteArray()
                check(room.permitted())
                checkNotNull(contentResolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
            }.isSuccess
            main.post {
                if (!isDestroyed && generation == sceneGeneration) {
                    message = if (saved) "Room outlines saved." else "Could not save room outlines."
                }
            }
        }
    }

    /** Explicitly armed for this walk only. Never place or send a default sync point. */
    override fun onSyncPoint() {
        val atStart = captureRoom ?: return
        if (!capture.isCapturing || panel.shownPage != ControlPanel.Page.MAIN) return
        val mapped = trackedPlanes()
        val current = epochs.current()
        if (atStart.mismatch(current, mapped) != null) return
        val cancelling = syncTool.placing
        syncTool.toggle(current, mapped, atStart)
        inviteSync = false
        syncLost = !cancelling && !syncTool.active
        releaseSyncInputs()
    }

    override fun onResetSync(remove: Boolean) {
        if (!capture.isCapturing || !syncing || remove != (syncTool.point != null)) return
        val mapped = trackedPlanes()
        val walk = captureRoom ?: return
        if (walk.mismatch(epochs.current(), mapped) != null) return
        if (remove) syncTool.clear() else syncTool.restart()
        releaseSyncInputs()
    }

    private fun releaseSyncInputs() {
        resetAim()
        handShortcuts.reset()
        panel.render(snapshot())
    }

    private val syncing get() = syncTool.placing && panel.shownPage == ControlPanel.Page.MAIN

    // A, trigger and pinch all sample the visible ring. Gaze is a fallback when
    // there is no pointing ray, and never goes through the wrist controls.
    private fun syncRay(head: RigidPose): RigidPose? {
        if (panel.touchingPanel || panel.pressingCaptureControl || panel.fingerOnPanel) return null
        return (pointer ?: head.takeIf { canAimByHead })?.takeUnless {
            it.nearPanel(panelFollower.current, PANEL_WIDTH_M, PANEL_HEIGHT_M)
        }
    }

    private fun aimCursor(head: RigidPose): OverlayMark? {
        if (syncing) return syncTool.cursor(syncRay(head), room.planes,
            SystemClock.uptimeMillis(), drawRay = pointer != null)
        val ray = pointer ?: return null
        val center = if (boxEditor.active) {
            boxEditor.cursor ?: return null
        } else {
            val frame = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())
            val marks = overlayMarks(frame, selection, room.planes, head.position, liveEditor(), roomNorth, surfaceLayout)
            val target = pickMark(ray, head, marks, room.planes)?.takeIf { it.id > 0 } ?: return null
            target.caption
        }
        val size = ((center - head.position).length() * .012).coerceIn(.012, .06)
        val dx = head.rotation.rotate(Vec3.X) * size
        val dy = head.rotation.rotate(Vec3.Y) * size
        val path = listOf(dx, dy, -dx, -dy, dx).map { center + it }
        return OverlayMark(Long.MIN_VALUE + 1, "", path, center, false)
    }

    private fun selectAtRay(ray: RigidPose, head: RigidPose, by: PickedBy, handPress: Boolean = false) {
        if (syncing) {
            if (!capture.isCapturing) return
            val pressedAt = SystemClock.uptimeMillis()
            val mapped = trackedPlanes()
            val walk = captureRoom ?: return
            val current = epochs.current()
            if (walk.mismatch(current, mapped) != null) {
                Log.i(TAG, "input: sync rejected map unavailable")
                return
            }
            val before = syncTool.step
            val result = syncTool.selectShown(ray, current, mapped, pressedAt, handPress)
            Log.i(TAG, "input: sync mark $before result=$result")
            if (!syncTool.active) syncLost = true
            else if (before != syncTool.step) Log.i(TAG, if (syncTool.placing)
                "room: sync mark 1 set" else "room: sync point placed")
            releaseSyncInputs()
            return
        }
        val frame = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())
        val marks = overlayMarks(frame, selection, room.planes, head.position, liveEditor(), roomNorth, surfaceLayout)
        val picked = pickMark(ray, head, marks, room.planes)
        editHint = null
        selection = picked?.id
        panel.setSceneSelectionFromGaze(selection?.toString())
        if (picked != null) Log.i(TAG, if (picked.id > 0) "scene: selected box" else "scene: selected plane")
        if (by.identifies && picked != null && picked.id > 0) identify.pinched(picked.id, identifyKind(picked.id))
    }

    /** A box the wearer made or changed, which keeps their words: it is not identified and shows no card. */
    private fun editedByHand(objectId: Long) = liveEditor()?.edits?.any { it.id == objectId } == true

    /** What a picked object was detected as; null for a box made or changed by hand. */
    private fun identifyKind(objectId: Long): String? {
        if (objectId >= BoxEditor.FIRST_ID || editedByHand(objectId)) return null
        return capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())?.anchors
            ?.firstOrNull { it.id == objectId }?.let { NanoDet.knownKind(it.label) }
    }

    /** Pinch-identify on this headset: its setting, panel, walk, camera and HTTP client. */
    private fun identifyFlow() = IdentifyFlow(object : IdentifyFlow.Headset {
        override val local get() = activeMode.keepsMap
        override fun nameHere(jpeg: ByteArray, done: (String?) -> Unit): () -> Unit {
            val cancel = com.companionintelligence.local.LocalNames.get(this@ImmersiveActivity).suggest(jpeg) { done(it) }
            return { cancel.run() }
        }
        override val identifyOn get() = settings.identifyOnPinch
        override val capturing get() = ::capture.isInitialized && capture.isCapturing
        override val page get() = panel.shownPage

        override fun show(page: ControlPanel.Page) {
            // Rendered first, so that the consent page never shows the walk's words under these buttons.
            if (page == ControlPanel.Page.CONSENT) panel.render(snapshot())
            panel.show(page)
        }

        override fun walkOwner() = uploader.walkOwner()
        override fun requestCrop(request: CropRequest) = capture.requestCrop(request)
        override fun cancelCrop() {
            if (::capture.isInitialized) capture.cancelCrop()
        }

        override fun send(owner: SentAs, kind: String, jpeg: ByteArray, done: (Described) -> Unit): () -> Unit {
            val call = describer.describe(owner, kind, jpeg, done)
            return { call.cancel() }
        }

        override fun post(task: () -> Unit) {
            main.post(task)
        }

        override fun uptimeMs() = SystemClock.uptimeMillis()
        override fun elapsedRealtimeNs() = SystemClock.elapsedRealtimeNanos()
    }, ScanConsent(settings.identifyConsent, version = ScanConsent.IDENTIFY_VERSION))

    private fun sceneForPanel(scanning: Boolean, uploading: Boolean, current: SceneSnapshot?): ControlPanel.Scene {
        val history = capture.sceneGraph.history().asReversed()
        val editor = liveEditor()
        val samples = if (scanning) history.filter { it.timestampNs != current?.timestampNs } + listOfNotNull(current)
            else history
        val frames = samples.map { sample ->
            ControlPanel.SceneFrame(
                index = ((sample.timestampNs / 1_000_000L - scanStartedMs).coerceAtLeast(0L) / 100L).toInt() + 1,
                objects = if (sample === current && scanning) (editor?.merged(sample.anchors) ?: sample.anchors).map { anchor ->
                    if (editor?.edits?.any { it.id == anchor.id } == true)
                        return@map ControlPanel.SceneItem(anchor.id.toString(), anchor.label, "Edited 3D box",
                            uncertain = anchor.uncertain)
                    val placement = if (anchor.estimated) "Estimated 3D box" else "Placement guide"
                    val named = identify.named(anchor.id)
                    ControlPanel.SceneItem(anchor.id.toString(), named?.first ?: anchor.label,
                        listOfNotNull(named?.second, "${(anchor.confidence * 100).toInt()}% · $placement").joinToString("\n"),
                        sample.nodes.firstOrNull { it.id == anchor.id }?.bbox, uncertain = anchor.uncertain,
                        detectedAs = anchor.label)
                } else sample.nodes.map { node ->
                    ControlPanel.SceneItem(node.id.toString(), node.label,
                        "${(node.confidence * 100).toInt()}% · 2D camera box", node.bbox)
                },
                aspect = sample.intrinsics.width.toFloat() / sample.intrinsics.height,
            )
        }.toMutableList()
        // Do not call a previous detection live while tracking is stale or the room is empty.
        if (scanning && current == null && (frames.isNotEmpty() || !editor?.edits.isNullOrEmpty())) {
            val saved = editor?.edits.orEmpty().map {
                ControlPanel.SceneItem(it.id.toString(), it.label, "Edited 3D box", uncertain = it.uncertain)
            }
            frames.add(ControlPanel.SceneFrame((frames.lastOrNull()?.index ?: 0) + 1, saved))
        }
        val viewer = freshHead()
        val mapped = if (viewer != null && room.loaded && room.permitted()) room.planes else emptyList()
        val walk = captureRoom
        val cameraPosition = viewer?.let { head ->
            capture.calibration?.let { CoordinateConversions.cameraPoseInScene(head, it.headFromCamera) }?.position
                ?: head.position
        }
        val canSync = scanning && uploading && walk != null &&
            walk.mismatch(epochs.current(), mapped) == null && mapped.any { it.label == "Floor" }
        val saved = !scanning && verifiedSave() != null
        return ControlPanel.Scene(
            frames = frames,
            roomLoaded = room.loaded,
            roomSurfaces = mapped.structure(),
            syncAction = if (canSync) syncTool.button else null,
            syncPrompt = when {
                !canSync -> null
                syncLost -> "Floor changed. Set a sync point again."
                inviteSync && SystemClock.elapsedRealtime() - scanStartedMs < 8000 ->
                    "Set a sync point to match your phone scan."
                else -> syncTool.prompt
            },
            reviewedRoom = scanning && uploading && walk != null,
            syncPlaced = scanning && uploading && walk != null && syncTool.point != null &&
                (canSync || mapped.isEmpty()),
            syncStep = if (canSync) syncTool.step else 0,
            syncStatus = if (canSync) syncTool.status else null,
            syncReady = canSync && syncTool.ready,
            syncMarks = if (canSync) syncTool.marks else null,
            roomNorth = roomNorth,
            interruptedByTracking = interruptedByTracking && !scanning,
            boxes = boxStatus(uploading && walk != null && walk.mismatch(epochs.current(), mapped) == null),
            viewer = viewer,
            roomIssue = when {
                scanning && !uploading -> "Local only. No room upload."
                scanning && walk == null -> "Photos only. Choose Start + room next time."
                scanning -> walk?.guidance(epochs.current(), mapped, cameraPosition)
                room.loaded && viewer == null -> "Waiting for tracking. Look around."
                room.loaded && mapped.none { it.label == "Floor" || it.label == "Wall" } ->
                    if (mapped.isEmpty()) room.status else "No floor or walls. Check Space Setup."
                else -> null
            },
            planes = mapped.map { plane ->
                val path = plane.corners
                val length = path.indices.sumOf { (path[it] - path[(it + 1) % path.size]).length() }
                val perimeter = String.format(Locale.US, "%.2f m perimeter", length)
                val source = if (plane.extentOnly) "Quest bounds" else "Quest outline"
                ControlPanel.SceneItem(plane.id.toString(), plane.label, "$source · $perimeter")
            },
            status = if (scanning && mapped.isEmpty()) "Estimated boxes · no room map" else room.status,
            sessionId = sceneGeneration.toString(),
            roomAction = if (scanBusy()) null else room.action,
            voiceAvailable = speech.available,
            voicePermitted = speech.granted,
            savedAsk = saved,
            canAsk = saved || scanning && uploading && uploader.questionOwner()?.let {
                panel.shownPage != ControlPanel.Page.COMPANION || it == roomUser()
            } == true,
            askEpoch = epochs.current(),
            canRead = (scanning || saved) && readback.available,
        )
    }

    private val GUEST_UNAVAILABLE = "No matching walk. Check the code, headset and server."
    private var nextRecoveryCheckMs = 0L

    private fun snapshot(): ControlPanel.Snapshot {
        if (activeGuest?.let { it.server != guestServer() } == true) activeGuest = null
        if (starts.hideReviewIfNeeded(::captureOwner)) {
            // Sign-out can arrive on the uploader thread. Apply the transition once on the UI thread,
            // before reading live tags or building any panel. Never withdraw or delete a saved scan.
            startWait.cancel()
            roomJoin.clear()
            roomQuestion = null
            captureDestination = null
            captureRoom = null
            capture.stop()
            uploader.finish()
            resetBoxes(-1)
            resetShortcuts()
            forgetScene()
            panel.show(ControlPanel.Page.MAIN)
            splatMessage = false
            withdrawalMessage = false
            message = "Scan hidden. Check your account before starting another scan."
        }
        if (!capture.isCapturing && !uploader.busy() && SystemClock.uptimeMillis() >= nextRecoveryCheckMs) {
            try {
                if (starts.restore(roomUser()) { owner ->
                    ScanServerClient(owner.server.toHttpUrl(), http, owner)
                }) {
                    forgetScene()
                    withdrawalMessage = false
                    message = "Retry save to send this walk, or withdraw in Details."
                }
            } catch (_: Exception) {
                // A previous activity can still be draining. Do not replace its session.
                nextRecoveryCheckMs = SystemClock.uptimeMillis() + 2_000
                message = "Check headset storage. Could not open the interrupted walk."
            }
        }
        val current = capture.sceneSnapshot(SystemClock.elapsedRealtimeNanos())
        val c = capture.status().copy(liveTags = current?.liveLabels(liveEditor()).orEmpty())
        val joinUser = if (panel.shownPage == ControlPanel.Page.JOIN || panel.shownPage == ControlPanel.Page.SETTINGS ||
            roomJoin.busy || roomJoin.destination != null) roomUser() else null
        val codeOwnerChanged = panel.shownPage == ControlPanel.Page.JOIN &&
            joinDisplayedFor != null && joinDisplayedFor != joinUser
        if (roomJoin.invalidateIfChanged(joinUser) || codeOwnerChanged) {
            roomQuestion = null
            if (panel.shownPage == ControlPanel.Page.JOIN || panel.shownPage == ControlPanel.Page.ROOM) {
                panel.show(ControlPanel.Page.MAIN)
            }
            message = RoomJoin.CHANGED
        }
        joinDisplayedFor = joinUser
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
        val currentUser = captureOwner()
        models.bind(currentUser)
        val withdrawal = withdrawals.view(currentUser ?: choice().baseUrl?.let { SentAs(it.toString(), null) })
        val upload = uploader.status()
        settings.diagnostics?.observe(
            camera = c.cameraError,
            upload = !upload.signInRequired && (upload.failed > 0 ||
                (upload.state == KeyframeUploader.State.FAILED && upload.sessionId == null)),
            save = !upload.signInRequired && upload.state == KeyframeUploader.State.FAILED &&
                upload.sessionId != null && upload.failed == 0,
            room = upload.finalized && upload.room?.complete == false,
        )
        return PanelStatus.snapshot(
            PanelInputs(
                mode = settings.walkMode,
                capture = c,
                pinnedCue = if (c.capturing && capture.rescan.active) {
                    val now = SystemClock.elapsedRealtimeNanos()
                    capture.rescan.liveCue(now, epochs.current(), rescanCamera(now), rescanTags(current), rescanPlanes())
                } else null,
                upload = upload,
                serverAddress = settings.serverAddress,
                recordLocalDataset = settings.recordLocalDataset && queuedGuest?.guest == null && activeGuest == null,
                session = settings.session,
                signInWaiting = signIn.waiting(),
                cameraSize = capture.calibration?.let { "${it.streamWidth}×${it.streamHeight}" },
                cameraNeedsAction = cameraNeedsAction(),
                startRefusal = capture.refusal(upload = settings.walkMode.uploads && choice().baseUrl != null),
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
                guestRecovery = queuedGuest?.guest != null,
                identifyServer = identify.askingServer,
                signInExchanging = signIn.exchanging(),
                signInHeld = signIn.holding(),
                signInKeeping = keepingHeld.get(),
                startWaiting = startWait.waiting,
                stylus = stylus,
                panelWrist = panelWrist,
                mxInk = mxInkFinding,
            ).let { if (starts.reviewHidden) PanelStatus.withoutReview(it) else it },
        ).copy(
            scene = if (starts.reviewHidden && roomQuestion == null) ControlPanel.Scene(sessionId = sceneGeneration.toString())
                else sceneForPanel(c.capturing, c.uploading, current),
            localMaps = localMaps,
            models = if (canChooseFor(currentUser)) models.view else ModelOptions(),
            join = ControlPanel.Join(joinUser?.server, roomJoin.destination?.place,
                roomJoin.destination?.sessionLabel, roomJoin.busy, roomJoin.error),
        )
    }

    internal companion object {
        private const val TAG = "ImmersiveActivity"
        private const val REQUEST_CAMERA = 1
        private const val REQUEST_ROOM_FILE = 827
        private const val UI_PERIOD_MS = 250L

        /** Start with no server while signed in: the account's server is what is missing, and Settings says why. */
        private const val NO_ACCOUNT_SERVER =
            "Your account's Scan server is not in use yet (Settings says why): type an address there, or turn on the local dataset"

        /**
         * The panel's size over the hand, in metres, and its layout, in dp (registerPanels). Internal for the panel's
         * screenshot test (ControlPanelScreensTest), which draws it at this size.
         */
        const val PANEL_WIDTH_M = 0.24
        const val PANEL_WIDTH_DP = 600f
        const val PANEL_HEIGHT_DP = 608f
        // One aspect ratio for the texture, the wrist pose and hit testing.
        const val PANEL_HEIGHT_M = PANEL_WIDTH_M * PANEL_HEIGHT_DP / PANEL_WIDTH_DP

        private const val CAMERA_UNAVAILABLE =
            "The camera is unavailable. Allow headset camera access in Settings or use the eight-letter code."
        private const val HEADSET_CAMERA = CameraAccess.HEADSET_CAMERA
    }
}
