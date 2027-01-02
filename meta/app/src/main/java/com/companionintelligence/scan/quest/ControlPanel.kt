package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.auth.GuestKey

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.text.Editable
import android.text.Html
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.TextUtils
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.ReplacementSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.companionintelligence.scan.quest.auth.WebPairing
import com.companionintelligence.scan.quest.qr.QrView
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.RoomSnapshot
import com.companionintelligence.scan.quest.scene.RoomRecovery
import com.companionintelligence.scan.quest.scene.RoomSummary
import com.companionintelligence.scan.quest.scene.RoomWalk
import com.companionintelligence.scan.quest.scene.SceneFocus
import com.companionintelligence.scan.quest.scene.SceneQuestion
import com.companionintelligence.scan.quest.scene.rescanCommand
import com.companionintelligence.scan.quest.scene.SpeechIssue
import com.companionintelligence.scan.quest.scene.SyncMarks
import com.companionintelligence.scan.quest.upload.CompanionReply
import com.companionintelligence.scan.quest.upload.ModelOptions
import com.companionintelligence.scan.quest.upload.ServerAddress
import com.companionintelligence.scan.quest.vision.NanoDet
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * A hand panel with fixed capture controls and a separate first-run sign-in. Capture stays visible in Scene and Details,
 * including while a question is open. Only Settings exposes account controls after setup.
 * Withdraw in Details needs two presses within [ARM_MS]. Any other button or page disarms it.
 * The panel is 300 by 260 mm at 2 dp per millimetre. [render] runs on the main thread.
 */
class ControlPanel(
    private val actions: Actions,
    /** The clock for room review and withdrawal confirmation, using uptime in the app; the tests set it by hand. */
    private val clockMs: () -> Long = { SystemClock.uptimeMillis() },
) {

    /** What the panel's buttons, fields and boxes do; ImmersiveActivity does it, on the main thread. */
    interface Actions {
        fun onSaveAddress(text: String)

        /** The Companion Account page opened from Settings: the CI Portal sign-in begins (a code, or the account). */
        fun onOpenAccount()

        fun onNewCode()

        /** Cancel on the account page while a code is asked for or shown: no more polls. */
        fun onCancelSignIn()

        /** Sign out: the CI Portal's sign-in and the browser's, both. */
        fun onSignOut()

        /** Use browser: the Scan server's own sign-in in the system browser, for a server the Portal's sign-in does not reach. */
        fun onBrowserSignIn()
        fun onJoinRoom(code: String) {}
        fun onOpenGuestRecovery() {}
        fun onGuestChoice(server: String, code: String?, recover: Boolean) {}
        fun onCancelJoin() {}
        fun onLeaveRoom() {}
        fun onOpenPairing()
        fun onScanPairQr()
        fun onEnterPairCode(address: String, code: String)
        fun onConfirmPair()
        fun onCancelPair()
        /** Permission and camera preview only. A separate Start scan press is required. */
        fun onEnableCamera()
        /** Current object in a camera frame, or a plane when frameIndex is null. Null item clears the highlight. */
        fun onSceneSelection(frameIndex: Int?, itemId: String?) {}
        fun onBoxAction(action: BoxAction, target: Long?, label: String) {}
        fun onLoadRoom() {}
        fun onSyncPoint() {}
        fun onResetSync(remove: Boolean) {}
        fun onReviewBox() {}
        fun onPrepareVoice() {}
        fun onAskVoice(ready: () -> Unit, done: (SceneQuestion?, SpeechIssue?) -> Unit) = done(null, null)
        fun onCancelVoice() {}
        fun onDictate(ready: () -> Unit, done: (String?, SpeechIssue?) -> Unit) = done(null, null)
        fun onLoadModels() {}
        fun onChooseModel(ticket: Long, id: String): Boolean = false
        fun onAskCompanion(question: String, done: (CompanionReply) -> Unit) = done(CompanionReply("Unavailable", answered = false))
        fun onLocalRescan(question: String) = CompanionReply("Guide unavailable.", answered = false)
        fun hasPinnedRescan() = false
        fun onCancelCompanion() {}
        fun onClearCompanion() {}
        fun onClearChatForWristGuide() = onClearCompanion()
        fun onPrepareReadback() {}
        fun onReadCompanion(answer: String, started: () -> Unit, done: (Boolean) -> Unit) = done(false)
        fun onStopReading() {}
        fun onExportRoom(confirmedPlanes: List<String>) {}
        fun onCancelRoom() {}
        fun onReviewInput(event: String) {}
        fun onPanelInput(event: String) {}
        fun onRoomDecision(add: Boolean, includeMesh: Boolean = false) {}

        /** The consent page's answer. For the walk: Allow (true) continues to room review, Not now (false) does not. */
        fun onConsent(allowed: Boolean)

        /** Settings' "Identify pinched objects". */
        fun onIdentifyOnPinchChanged(on: Boolean) {}

        /** Withdraw, pressed again to confirm: nothing more is sent, and what this headset sent for the scan is deleted. */
        fun onWithdraw()

        fun onStartCapture()
        fun onPauseForReview(paused: Boolean)
        fun onStopCapture()
        fun onWalkMode(mode: WalkMode) {}
        /** Settings' Delete maps, pressed again to confirm. */
        fun onDeleteLocalMaps() {}
        fun onRecordDatasetChanged(on: Boolean)
        fun onLoadSplat(input: String)
        fun onShowLocalSplat()
        fun onHideSplat()
        fun onMirrorChanged(on: Boolean)

        /** Settings' Stylus row, pressed on another choice: kept, and applied at once. */
        fun onStylusChanged(stylus: Stylus)
        fun onPanelWristChanged(wrist: Hand)
    }

    /** A status row's state, shown by its icon's colour as Unity's lights are: grey, green, amber, red. The value says it too. */
    enum class Tone { IDLE, OK, BUSY, BAD }

    /** One row of the main page: what follows its label, and its state. */
    data class Status(val value: String, val tone: Tone)

    /** A box is normalized image XYXY. An unprojected room plane has no image box. */
    data class SceneItem(
        val id: String, val label: String, val detail: String,
        val bbox: List<Float>? = null, val uncertain: Boolean = false,
        /** What it was detected as, when [label] is the name the walk's server gave it. */
        val detectedAs: String? = null,
    ) {
        /** What finds and counts go by. */
        val kind: String get() = detectedAs ?: label
    }
    data class SceneFrame(
        val index: Int,
        val objects: List<SceneItem>,
        val aspect: Float = 4f / 3f,
        val preview: Bitmap? = null,
    )
    /** Oldest to newest. The caller changes sessionId when the displayed capture is replaced. */
    data class Scene(
        val frames: List<SceneFrame> = emptyList(),
        val planes: List<SceneItem> = emptyList(),
        val status: String = "",
        val sessionId: String = "",
        val roomAction: String? = null,
        val setup: RoomSetup = RoomSetup.NONE,
        val voiceAvailable: Boolean = false,
        val voicePermitted: Boolean = false,
        val canAsk: Boolean = false,
        val savedAsk: Boolean = false,
        val askEpoch: Int = 0,
        val canRead: Boolean = false,
        val roomLoaded: Boolean = false,
        val roomSurfaces: List<RoomPlane> = emptyList(),
        val viewer: RigidPose? = null,
        /** A live map can be visible but ineligible to accompany this walk. */
        val roomIssue: String? = null,
        val syncAction: String? = null,
        val syncPrompt: String? = null,
        val syncPlaced: Boolean = false,
        /** The approved map survives a brief loss of floor tracking. */
        val reviewedRoom: Boolean = false,
        val syncStep: Int = 0,
        val syncStatus: String? = null,
        val syncReady: Boolean = false,
        val syncMarks: SyncMarks? = null,
        val interruptedByTracking: Boolean = false,
        val boxes: Boxes? = null,
        /** Local +Z until a sync arrow sets the room reference. */
        val roomNorth: Vec3 = Vec3.Z,
    ) {
        val needsSyncReview get() = (reviewedRoom || syncAction != null) && !syncPlaced
    }

    enum class BoxAction { CREATE, MOVE, FIT, RENAME, DELETE, UNDO, CANCEL, CLEAR }

    data class Boxes(
        val id: Long? = null,
        val label: String = "",
        val dimensions: String = "",
        val prompt: String? = null,
        val busy: Boolean = false,
        val canUndo: Boolean = false,
        val changeCount: Int = 0,
        val savesWithRoom: Boolean = false,
    )

    /** The Details page: every status line in full. */
    data class Details(
        val server: String,
        val camera: String,
        val signIn: String,
        val headPose: String,
        val capture: String,
        val upload: String,
        val dataset: String,
        val vision: String,
        val splat: String,
        val warnings: List<String>,
    )

    /** Everything the panel shows; PanelStatus words it from the app's state. */
    data class Snapshot(
        /** The title band's badge: what the scan is doing, or whether one can start. A leading "●" is drawn as a dot. */
        val badge: Status,
        val progress: Status?,
        val canOpenPairing: Boolean,
        val server: Status,
        val signIn: Status,
        val camera: Status,
        val keyframes: Status,
        val upload: Status,
        /** The latest action's result, shown above the help line. */
        val message: String?,
        /** The first thing that needs attention (CaptureController's warnings), shown in the caution colour. */
        val warning: String?,
        /** During capture the next angle to try replaces the usual panel instructions. */
        val scanGuide: String? = null,
        /** A scan runs: Start is Stop. */
        val scanning: Boolean,
        /** Stopped, and the last keyframes and the finalize are still being sent: Start waits. */
        val saving: Boolean,
        /** Start would start: there is a server or a local dataset to record to, and the camera is open without an error. */
        val canStart: Boolean,
        /** An opted-out or not-yet-opened camera needs a separate action before Start. */
        val canEnableCamera: Boolean = false,
        /** A sign-in held for the scan just saved is being kept: Start waits for it (StartWait). */
        val finishingSignIn: Boolean = false,
        /** A Start waits for the account's Scan server to be found (StartWait). */
        val findingServer: Boolean = false,
        /** Use browser can be pressed: a server is chosen and no scan runs (the browser pauses the app, which ends a scan). */
        val canSignIn: Boolean,
        /** Settings' line under the address: the Scan server in use, where its address came from, and why. */
        val serverInUse: String,
        /** Clear can be pressed: an address is typed and saved. */
        val canClearAddress: Boolean,
        val details: Details,
        val account: Account,
        val consent: Consent,
        /** Withdraw can be pressed: a scan is being sent, or the session it sent is known. */
        val canWithdraw: Boolean,
        /** A withdrawal's delete is under way: the badge says WITHDRAWING and Start waits. */
        val withdrawing: Boolean,
        /** Settings' Stylus row: off, or the hand a stylus is held in. The main page's help line says how it presses. */
        val stylus: Stylus = Stylus.OFF,
        val panelWrist: Hand = Hand.LEFT,
        /**
         * The hand that holds the stylus now (Stylus.heldHand), or null for none: [stylus]'s hand, unless the MX Ink layer
         * found the stylus elsewhere or docked. The help line names the panel's hand from it.
         */
        val stylusHand: Hand? = stylus.hand,
        /** The hand the MX Ink layer found the stylus in, out of its dock (MxInkFinding.found), or null: Settings says so. */
        val mxInkFound: Hand? = null,
        /** How many local maps this headset keeps, for Settings. */
        val localMaps: Int = 0,
        /** Current object names during capture, or a neutral status. Absent when the tagger is disabled. */
        val tags: Status? = null,
        val scene: Scene = Scene(),
        val join: Join = Join(),
        val roomReceipt: String? = null,
        val savedWalk: Boolean = false,
        val canRetrySave: Boolean = false,
        /** The server no longer has the walk. Its photos on this headset can only be sent as a new scan. */
        val saveAsNew: Boolean = false,
        val startIssue: StartIssue? = null,
        val models: ModelOptions = ModelOptions(),
    )

    enum class StartIssue { SERVER, SENDING, CAMERA, OPENING, CALIBRATION }

    data class Join(
        val server: String? = null,
        val place: String? = null,
        val session: String? = null,
        val busy: Boolean = false,
        val error: String? = null,
    )

    /** The Companion Account page, as Unity's AccountPage shows it: a code to approve, or a headline and the details. */
    data class Account(
        /** The page's title: "Sign in to Companion", or "Companion Account" once signed in. */
        val title: String,
        /** The code in groups for reading (WDJB-MJHT) while one is shown; null shows [headline] instead. */
        val code: String?,
        /** What the QR code holds: the address with the code in it. */
        val qr: String?,
        /** The short address to open on the phone. */
        val uri: String?,
        /** "Expires in 4:59", while a code is shown. */
        val countdown: String?,
        /** Without a code: signed in, or what went wrong. */
        val headline: String,
        /** The headline is a problem (expired, declined, failed): it is drawn in the caution colour. */
        val problem: Boolean,
        /** Under the code, what is happening; without one, the details. Each ends with what signing in does in this app. */
        val status: String,
        /** A code is being asked for or is shown: the first button is Cancel, otherwise Back. */
        val underWay: Boolean,
        val offerCode: Boolean,
        /** New code would ask for one now: no wait after too many attempts runs. */
        val canAskForCode: Boolean,
        val offerSignOut: Boolean,
        /** Use browser: the chosen server is one neither sign-in reaches yet. */
        val offerBrowser: Boolean,
        /** New code and Sign out can be pressed: no scan runs or is being saved, whose account must not change under it. */
        val canChange: Boolean = true,
    )

    /** The consent page: the question as its title, and what is sent, where, and what Withdraw does. */
    data class Consent(val title: String, val body: String)

    /** The panel's pages; internal so that the screenshot test can open each. */
    internal enum class Page { MAIN, SETTINGS, CONTROLS, DETAILS, SCENE, COMPANION, MODELS, EDIT, ACCOUNT, PAIR, JOIN, GUEST, CONSENT, ROOM, SAVE_SYNC, LICENCES }

    /**
     * The account page's views that change with the sign-in. Each button keeps its own column, so no column changes what
     * it does under the hand as a code is asked for and shown: Cancel or Back, New code, Use browser when it is offered,
     * Sign out.
     */
    private class AccountViews(
        val layout: AccountLayout,
        val row: GridRow,
        val cancel: PanelButton,
        val newCode: PanelButton,
        val browser: PanelButton,
        val signOut: PanelButton,
        val pair: PanelButton,
    )

    private class Row(val view: View, val light: IconDrawable, val label: TextView, val value: TextView)

    private var page = Page.MAIN
    private var pages: Map<Page, View> = emptyMap()
    private var title: TextView? = null
    private var titleIcon: IconDrawable? = null
    private var titleMark: View? = null
    private var quickHelp: PanelButton? = null
    private var quickHand: PanelButton? = null
    private var anchorButton: PanelButton? = null
    private var controlsReturn = Page.SETTINGS
    internal var anchored = false
        private set
    private var badge: TextView? = null
    private var badgeFill: GradientDrawable? = null
    private var shownBadge: Status? = null
    private var headline: TextView? = null
    private var practiceLine: TextView? = null
    private var shortcutPrompt: String? = null
    private var progressRow: Row? = null
    private var refreshWalkMode: (() -> Unit)? = null
    private var settingsButton: PanelButton? = null
    private var companionButton: PanelButton? = null
    private var companionPage: CompanionPage? = null
    private var modelPage: ModelPage? = null
    private var modelReturn = Page.SETTINGS
    private var modelValue: TextView? = null
    private var modelButton: PanelButton? = null
    private var askModels: PanelButton? = null
    private var sceneButton: PanelButton? = null
    private var stopHint: TextView? = null
    private var syncButton: PanelButton? = null
    private var confirmStopAt = 0L
    private var saveWithoutSync: PanelButton? = null
    private var resumeScan: View? = null
    private var resumeSync: PanelButton? = null
    private var syncExplanation: TextView? = null
    private var detailsStop: PanelButton? = null
    private var toolsButton: PanelButton? = null
    private var editPage: EditPage? = null
    private var tagRow: Row? = null
    private var walkMap: RoomMapView? = null
    private var roomRow: Row? = null
    private var roomButton: PanelButton? = null
    private var scenePage: ScenePage? = null
    private var sceneSelection: String? = null
    private var planeSelected = false
    private var notice: TextView? = null
    private var shownNotice: String? = null
    private var startStop: PanelButton? = null
    private var withdrawButton: PanelButton? = null
    /** When Withdraw was first pressed ([clockMs]), or [NOT_ARMED]. */
    private var armedAtMs = NOT_ARMED
    private var mapsLine: TextView? = null
    private var mapsButton: PanelButton? = null
    /** As [armedAtMs], for Settings' Delete maps. */
    private var mapsArmedAtMs = NOT_ARMED
    /** Page to restore when leaving the account screen. */
    private var accountReturn = Page.SETTINGS
    private var accountViews: AccountViews? = null
    private var settingsAccount: PanelButton? = null
    private var settingsScroll: ScrollView? = null
    private var settingsPairRow: View? = null
    private var settingsJoinRow: View? = null
    private var settingsRecoveryRow: View? = null
    private var settingsRoom: TextView? = null
    private var settingsPair: PanelButton? = null
    private var settingsJoin: PanelButton? = null
    private var guestPage: GuestPage? = null
    private var recoverGuest: PanelButton? = null
    private var joinPage: JoinPage? = null
    private var panelRoot: LinearLayout? = null
    private var panelFill: WristGlass? = null
    private var panelHeader: View? = null
    private var divider: View? = null
    private var manualEntry = false
    // A cold launch can choose a manual server before the spatial panel exists.
    private var pairServer: String? = null
    private var pairViews: PairViews? = null
    private var pairState: WebPairing.View? = null
    private var consentBody: TextView? = null
    private var roomBody: TextView? = null
    private var roomQuestion = ""
    private var checkingRoom = false
    private var roomReadyAt = 0L
    private var mappedReview = false
    private var releasedA = false
    private var heldSince: Long? = null
    private var lastHoldTick: Long? = null
    private var holdPercent = 0
    private var reviewNoticeUntil = 0L
    private var roomAction = "Start + room"
    private var photosOnly: PanelButton? = null
    private var roomPreview: RoomMapView? = null
    private var roomOutlines: List<RoomPlane> = emptyList()
    private var addRoom: PanelButton? = null
    private var addMesh: PanelButton? = null
    private var meshAvailable = false
    private val browserButtons = mutableListOf<PanelButton>()
    private var signInLine: TextView? = null
    private var serverInUseLine: TextView? = null
    private var clearButton: PanelButton? = null
    private var splatNote: TextView? = null
    /** Settings' Stylus row: a button for each choice, in the order of [Stylus.entries]. */
    private var stylusButtons: List<Pair<Stylus, PanelButton>> = emptyList()
    /** The choice the Stylus row shows now. */
    private var shownStylus = Stylus.OFF
    private var wristButtons: List<Pair<Hand, PanelButton>> = emptyList()
    private var shownWrist = Hand.LEFT
    private var wristHint: TextView? = null
    internal var touchingPanel = false
        private set
    private val contact = PanelContact(clockMs, actions::onPanelInput)
    internal val fingerOnPanel get() = contact.active

    internal fun cancelContact() {
        contact.reset()
        resetRoomHold()
        // Tracking loss or pause may swallow the native UP. End the gesture without
        // clicking so a stuck pressed state cannot freeze the wrist or block A.
        if (touchingPanel) {
            touchingPanel = false
            val now = clockMs()
            val cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
            try { panelRoot?.dispatchTouchEvent(cancel) } finally { cancel.recycle() }
        }
    }

    internal fun finger(source: Long, edge: PanelContact.Edge, u: Float, v: Float) {
        val root = panelRoot ?: return
        if (edge == PanelContact.Edge.SELECT) {
            resetRoomHold()
            if (page == Page.ROOM) {
                if (clockMs() < roomReadyAt) {
                    contact.reset()
                    reviewNoticeUntil = roomReadyAt + 900
                    actions.onPanelInput("finger guarded")
                    renderTitle()
                    return
                }
                renderTitle()
            }
        }
        if (touchingPanel || pressingCaptureControl) return contact.reset()
        contact.event(root, source, edge, u, v) {
            // Restrict recovery to the fixed capture and header controls. Never replay a sign-in,
            // mesh opt-in, deletion, or a gesture in a scroll container.
            when (page) {
                Page.MAIN -> listOfNotNull(quickHelp, quickHand, anchorButton, startStop, walkMap, sceneButton, companionButton, roomButton, settingsButton, syncButton,
                    toolsButton?.takeIf { last?.scene?.syncStep == 0 })
                Page.SETTINGS -> listOfNotNull(quickHelp, quickHand, anchorButton)
                Page.ROOM -> if (mappedReview && clockMs() >= roomReadyAt) listOfNotNull(addRoom) else emptyList()
                else -> emptyList()
            }
        }
    }
    /** The line under the Stylus row that says where the MX Ink layer found the stylus, gone while it found none. */
    private var mxInkFoundLine: TextView? = null
    private var detailRows: List<Pair<View, TextView>> = emptyList()
    private var last: Snapshot? = null

    fun build(context: Context, settings: AppSettings): View {
        // Any other button puts an armed Withdraw or Delete maps back.
        val ui = Ui(context) { pressed -> if (pressed !== withdrawButton && pressed !== mapsButton) disarm() }
        companionPage?.reset()
        browserButtons.clear()
        shownBadge = null
        shownNotice = null
        val root = object : LinearLayout(context) {
            // Hold the wrist steady through a poke, ray press or scroll on any page.
            override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                if (contact.consumeLateEvent(event)) return true
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> actions.onPanelInput("android down")
                    MotionEvent.ACTION_UP -> actions.onPanelInput("android up")
                    MotionEvent.ACTION_CANCEL -> actions.onPanelInput("android cancel")
                }
                // Measure delivered presses without storing touch positions or room data.
                // Never turn a touch which began during the transition into consent.
                if (page == Page.SAVE_SYNC && event.actionMasked == MotionEvent.ACTION_DOWN && clockMs() < confirmStopAt) return true
                if (page == Page.ROOM) {
                    when (event.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            resetRoomHold()
                            if (clockMs() < roomReadyAt) {
                                reviewNoticeUntil = roomReadyAt + 900
                                actions.onReviewInput("guarded")
                                renderTitle()
                                return true
                            }
                            renderTitle() // A poke can beat the next status tick.
                        }
                        MotionEvent.ACTION_CANCEL -> actions.onReviewInput("cancel")
                        MotionEvent.ACTION_UP -> actions.onReviewInput("up")
                    }
                }
                val handled = super.dispatchTouchEvent(event)
                if (page == Page.ROOM && event.actionMasked == MotionEvent.ACTION_DOWN) {
                    actions.onReviewInput(when {
                        addRoom?.isPressed == true -> "primary down"
                        photosOnly?.isPressed == true -> "photos down"
                        handled -> "panel down"
                        else -> "miss"
                    })
                }
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> touchingPanel = handled
                    MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> touchingPanel = false
                }
                return handled
            }

            private val textBounds = Rect()

            override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
                super.onLayout(changed, l, t, r, b)
                // Only Main has a reserved gap above the keys. Other pages scroll,
                // so the entire pane needs the darker backing.
                val prompt = notice
                val lines = prompt?.layout
                panelFill?.clearBelow = if (page != Page.MAIN || prompt == null || lines == null) null else {
                    textBounds.set(0, 0, prompt.width, prompt.totalPaddingTop + lines.height)
                    offsetDescendantRectToMyCoords(prompt, textBounds)
                    textBounds.bottom
                }
            }

            override fun onDetachedFromWindow() {
                if (panelRoot === this) cancelContact()
                super.onDetachedFromWindow()
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            val side = ui.px(Dimen.FRAME + Dimen.PAD)
            setPadding(side, ui.px(Dimen.FRAME + Dimen.TITLE_INSET), side, ui.px(Dimen.FRAME + Dimen.CONTENT_BOTTOM))
            // The wrist surface uses source alpha. The QR reader removes it entirely.
            background = WristGlass(ui.pxF(1f), ui.pxF(Dimen.CORNER)).also { panelFill = it }
            // A sub-page's scroll bar sits in the padding, outside the page (Ui.subPage).
            clipChildren = false
            clipToPadding = false
        }
        panelRoot = root
        root.addView(header(ui).also { panelHeader = it }, LinearLayout.LayoutParams(MATCH, ui.px(Dimen.TITLE_BAND - Dimen.TITLE_INSET - Dimen.TITLE_GAP)))
        root.addView(
            View(context).apply { setBackgroundColor(Theme.DIVIDER) }.also { divider = it },
            LinearLayout.LayoutParams(MATCH, ui.px(Dimen.DIVIDER)).apply {
                topMargin = ui.px(Dimen.TITLE_GAP - Dimen.DIVIDER / 2)
                // The pages start at the line's middle, where Unity's title band ends.
                bottomMargin = -ui.px(Dimen.DIVIDER / 2)
            },
        )
        val stack = FrameLayout(context).apply { clipChildren = false }
        pages = mapOf(
            Page.MAIN to mainPage(ui),
            Page.SETTINGS to settingsPage(ui, settings),
            Page.CONTROLS to controlsPage(ui),
            Page.LICENCES to licencesPage(ui),
            Page.DETAILS to detailsPage(ui),
            Page.MODELS to ModelPage(ui).also { modelPage = it }.root,
            Page.COMPANION to CompanionPage(ui).also { companionPage = it }.root,
            Page.SCENE to ScenePage(ui).also { scenePage = it }.root,
            Page.EDIT to EditPage(ui).also { editPage = it }.root,
            Page.ACCOUNT to accountPage(ui),
            Page.PAIR to pairingPage(ui, settings),
            Page.GUEST to GuestPage(ui, settings).also { guestPage = it }.root,
            Page.JOIN to JoinPage(ui).also { joinPage = it }.root,
            Page.CONSENT to consentPage(ui),
            Page.ROOM to roomPage(ui),
            Page.SAVE_SYNC to saveSyncPage(ui),
        )
        pages.values.forEach { stack.addView(it, FrameLayout.LayoutParams(MATCH, MATCH)) }
        root.addView(stack, LinearLayout.LayoutParams(MATCH, 0, 1f))
        show(page)
        last?.let { render(it) }
        return root
    }

    fun render(s: Snapshot) {
        val previous = last?.scene
        if ((onAskPath() || actions.hasPinnedRescan()) && (s.scene.sessionId != previous?.sessionId ||
                s.models.accountEpoch != last?.models?.accountEpoch ||
                s.scene.askEpoch != previous.askEpoch ||
                last?.scanning == true && !s.scanning || previous?.canAsk == true && !s.scene.canAsk)) {
            companionPage?.reset()
        } else if (onAskPath() && last?.models?.selected != s.models.selected) {
            companionPage?.modelChanged()
        }
        if (s.scene.sessionId != previous?.sessionId ||
            (s.scene.frames.isEmpty() && s.scene.planes.isEmpty() &&
                (previous.frames.isNotEmpty() || previous.planes.isNotEmpty()))
        ) {
            scenePage?.reset()
            clearSceneSelection()
        }
        // Identified names go with their walk (IdentifyFlow.reset), so a frame held from it goes too: a pause ends a walk
        // and leaves this page up.
        if (last?.scanning == true && !s.scanning) scenePage?.unfreeze()
        last = s
        refreshWalkMode?.invoke()
        set(modelValue, s.models.current)
        modelButton?.isEnabled = s.models.signedIn
        if (page == Page.MODELS) modelPage?.render(s)
        if (page == Page.SAVE_SYNC) {
            if (!s.scanning || s.scene.sessionId != previous?.sessionId) show(Page.MAIN)
            else renderSyncReview(s.scene)
        }
        if (page == Page.ROOM && checkingRoom) {
            set(roomBody, "${s.scene.roomIssue ?: s.scene.status}\n$roomQuestion")
        }
        val boxes = s.scene.boxes.takeIf { s.scanning }
        val placingSync = s.scanning && s.scene.syncStep > 0
        toolsButton?.let { button ->
            if (placingSync && s.scene.syncPlaced) button.set("Remove sync", PanelIcon.CLOSE, ButtonFill.CAUTION)
            else if (placingSync && s.scene.syncStep == 2) button.set("Start over", PanelIcon.RESET, ButtonFill.NORMAL)
            else if (placingSync || boxes == null) button.set("Details", PanelIcon.DETAILS, ButtonFill.NORMAL)
            else button.set(if (boxes.id == null) "Boxes" else "Edit box", PanelIcon.SHOW, ButtonFill.NORMAL)
        }
        if (page == Page.EDIT) {
            if (boxes == null) show(Page.MAIN) else editPage?.render(boxes)
        }
        companionButton?.apply {
            isEnabled = !placingSync && !s.withdrawing
            shortcut = Shortcut.ASK.takeIf { isEnabled }
        }
        if (page == Page.COMPANION) companionPage?.update()
        if (page == Page.SCENE) scenePage?.update()
        val mapped = s.scene.roomSurfaces
        walkMap?.let { map ->
            val showMap = mapped.isNotEmpty() && s.scene.roomIssue == null
            map.visibility = if (showMap) View.VISIBLE else View.GONE
            if (showMap) map.show(mapped, s.scene.viewer, null, syncMarks = s.scene.syncMarks)
        }
        val problem = when {
            s.signIn.tone == Tone.BAD -> s.signIn
            s.camera.tone == Tone.BAD -> s.camera
            s.server.tone == Tone.BAD -> s.server
            else -> null
        }
        val focus = s.progress ?: when {
            s.signIn.tone == Tone.BAD -> Status("Check your account", Tone.BAD)
            s.camera.tone == Tone.BAD -> Status("Check camera access", Tone.BAD)
            s.startIssue == StartIssue.SERVER && s.canOpenPairing && !s.canClearAddress ->
                Status("Sign in or set up a server", Tone.IDLE)
            s.server.tone == Tone.BAD -> Status("Check your server", Tone.BAD)
            s.startIssue == StartIssue.OPENING -> Status("Waiting for the camera", Tone.BUSY)
            s.startIssue == StartIssue.CALIBRATION -> Status("Check camera calibration in Details", Tone.BAD)
            s.canEnableCamera -> Status("Enable the camera to begin", Tone.IDLE)
            s.scene.setup == RoomSetup.ACCESS || s.scene.setup == RoomSetup.REFUSED -> Status("Allow room for floor marks", Tone.IDLE)
            s.scene.setup == RoomSetup.WAIT -> Status("Loading your Quest room", Tone.BUSY)
            s.scene.setup == RoomSetup.TRACK -> Status("Look around to find the room", Tone.IDLE)
            s.scene.setup == RoomSetup.SETUP -> Status("Map the room in Space Setup", Tone.IDLE)
            s.scene.setup == RoomSetup.RETRY -> Status("Check your Quest room", Tone.IDLE)
            mapped.isNotEmpty() -> Status("Room loaded", Tone.OK)
            s.scene.roomAction == "Load room" -> Status("Start with a floor plan", Tone.IDLE)
            else -> Status("Prepare your scan", Tone.IDLE)
        }
        // Like the phone camera, keep one next view above the counts and controls.
        val interrupted = s.scene.interruptedByTracking && !s.scanning && problem == null &&
            !s.withdrawing && s.upload.tone != Tone.BAD
        val resetHint = if (s.saving) "Tracking reset. Saving the first part…"
            else "Tracking reset. Check the floor and start a new walk."
        val gesture = shortcutPrompt.takeIf { problem == null && focus.tone != Tone.BAD && !placingSync }
        set(headline, if (interrupted) resetHint else s.scene.syncPrompt ?: gesture ?: s.scanGuide ?: focus.value)
        val headlineColor = if (interrupted) Theme.CAUTION_TEXT else when (focus.tone) {
            Tone.BAD -> Theme.CAUTION_TEXT
            Tone.OK -> Theme.ACCENT
            else -> Theme.TITLE
        }
        headline?.let { if (it.currentTextColor != headlineColor) it.setTextColor(headlineColor) }
        progressRow?.let { row ->
            val status = when {
                problem != null -> problem
                s.upload.tone == Tone.BAD -> s.upload
                s.scanning || s.saving -> s.keyframes
                s.progress != null || s.withdrawing || s.upload.tone == Tone.BUSY -> s.upload
                else -> null
            }
            row.view.visibility = if (status != null) View.VISIBLE else View.GONE
            if (status != null) {
                set(row.label, when {
                    status === s.signIn -> "Account"
                    status === s.server -> "Server"
                    status === s.camera -> "Camera"
                    else -> "Upload"
                })
                val compact = if (status === s.upload && s.roomReceipt != null && s.join.place == null) {
                    status.value.replace(" · ${s.roomReceipt}", "")
                } else status.value
                set(row.value, compact)
                row.light.icon = when (status) {
                    s.signIn -> PanelIcon.ACCOUNT
                    s.camera -> PanelIcon.CAMERA
                    s.server -> PanelIcon.SERVER
                    else -> PanelIcon.UPLOAD
                }
                row.light.color = Theme.tone(status.tone)
            }
        }
        sceneButton?.set(if (s.savedWalk && s.scene.frames.isNotEmpty()) "Review" else "Scene",
            PanelIcon.APP, ButtonFill.NORMAL)
        settingsButton?.visibility = if (s.scanning) View.GONE else View.VISIBLE
        val syncAction = s.scene.syncAction.takeIf { s.scanning }
        stopHint?.visibility = if (s.scanning && syncAction == null) View.VISIBLE else View.GONE
        syncButton?.let { button ->
            button.visibility = if (syncAction == null) View.GONE else View.VISIBLE
            if (syncAction != null) button.set(syncAction, when {
                !placingSync -> PanelIcon.SHOW
                s.scene.syncPlaced -> PanelIcon.CHECK
                else -> PanelIcon.CLOSE
            }, if (!s.scene.syncPlaced && !placingSync) ButtonFill.PRIMARY else ButtonFill.NORMAL)
        }
        detailsStop?.visibility = if (s.scanning) View.VISIBLE else View.GONE
        tagRow?.let { row ->
            val tags = s.scene.syncStatus?.let { Status(it, if (s.scene.syncReady) Tone.OK else Tone.BUSY) } ?: s.tags
            val highlight = nextLiveObject()
            row.view.isClickable = highlight != null
            row.view.isFocusable = highlight != null
            row.view.contentDescription = highlight?.let { "Highlight ${it.label}" }
            set(row.label, when {
                placingSync -> "Sync point"
                highlight == null -> "Tags"
                else -> "Highlight"
            })
            row.view.visibility = if (tags == null) View.GONE else View.VISIBLE
            set(row.value, tags?.value.orEmpty())
            row.light.color = Theme.tone(tags?.tone ?: Tone.IDLE)
            val ink = when {
                tags?.tone == Tone.OK -> Theme.ACCENT
                placingSync -> Theme.BUSY
                else -> Theme.BODY
            }
            if (row.value.currentTextColor != ink) row.value.setTextColor(ink)
        }
        roomRow?.let { row ->
            val issue = s.scene.roomIssue
            // Keep the save outcome out of the variable-length notice. A redo preserves the last pair.
            val unmarked = s.scanning && s.scene.needsSyncReview
            val line = when {
                issue != null -> issue
                placingSync && s.scene.syncPlaced -> "Stop keeps the original marks."
                unmarked -> "No sync yet. Stop asks before saving."
                s.scene.syncPlaced -> "Sync point set · saves with room"
                mapped.isNotEmpty() -> RoomSummary(mapped).short
                s.scanning || s.withdrawing || s.saving -> ""
                s.scene.setup == RoomSetup.ACCESS -> "Spatial access is optional."
                s.scene.setup == RoomSetup.WAIT -> "Reading the saved OS map…"
                s.scene.setup == RoomSetup.SETUP -> "No floor plan found."
                s.scene.roomAction == "Load room" -> "Load room to include the floor, walls and ceiling."
                else -> s.scene.status
            }
            row.view.visibility = if (line.isEmpty()) View.GONE else View.VISIBLE
            set(row.label, if (issue == null && syncAction != null) "On save" else "Local map")
            set(row.value, line)
            val color = if (unmarked || issue != null) Theme.BUSY else Theme.BODY
            if (row.value.currentTextColor != color) row.value.setTextColor(color)
            row.light.color = when {
                issue != null || unmarked -> Theme.BUSY
                mapped.isNotEmpty() -> Theme.ACCENT
                else -> Theme.IDLE
            }
        }
        roomButton?.let { button ->
            val map = s.scene.roomLoaded || s.scanning || s.saving || s.withdrawing
            val label = if (map) "Room map" else s.scene.roomAction ?: "Loading…"
            button.set(label, PanelIcon.APP, ButtonFill.NORMAL)
            button.isEnabled = if (map) s.scene.roomLoaded else s.scene.roomAction != null
        }
        renderNotice(s)
        startStop?.let { button ->
            button.shortcut = when {
                s.scanning -> Shortcut.STOP
                s.canStart && !s.saving && !s.withdrawing && !s.saveAsNew -> Shortcut.START
                else -> null
            }
            when {
                s.scanning -> button.set("Stop & save", PanelIcon.STOP, ButtonFill.DANGER)
                // Unity's StartLabel while its capture is withdrawing.
                s.withdrawing -> button.set("Withdrawing…", PanelIcon.RECORD, ButtonFill.PRIMARY)
                s.saving -> button.set("Saving…", PanelIcon.RECORD, ButtonFill.PRIMARY)
                s.finishingSignIn -> button.set(FINISHING_SIGN_IN, PanelIcon.RECORD, ButtonFill.PRIMARY)
                s.findingServer -> button.set(FINDING_SERVER, PanelIcon.RECORD, ButtonFill.PRIMARY)
                s.saveAsNew -> button.set("Save as new", PanelIcon.UPLOAD, ButtonFill.PRIMARY)
                s.canRetrySave -> button.set("Retry save", PanelIcon.UPLOAD, ButtonFill.PRIMARY)
                s.startIssue == StartIssue.SERVER && s.canOpenPairing && !s.canClearAddress ->
                    button.set("Sign in", PanelIcon.ACCOUNT, ButtonFill.PRIMARY)
                s.startIssue == StartIssue.SERVER -> button.set("Set up server", PanelIcon.SETTINGS, ButtonFill.PRIMARY)
                s.startIssue == StartIssue.SENDING -> button.set("Sending…", PanelIcon.UPLOAD, ButtonFill.NORMAL)
                s.startIssue == StartIssue.OPENING -> button.set("Opening camera…", PanelIcon.CAMERA, ButtonFill.PRIMARY)
                s.startIssue == StartIssue.CALIBRATION -> button.set("Camera details", PanelIcon.DETAILS, ButtonFill.NORMAL)
                s.startIssue == StartIssue.CAMERA -> button.set("Retry camera", PanelIcon.CAMERA, ButtonFill.PRIMARY)
                s.canEnableCamera -> button.set("Enable camera", PanelIcon.CAMERA, ButtonFill.PRIMARY)
                s.canStart -> button.set("Start scan", PanelIcon.RECORD, ButtonFill.PRIMARY)
                else -> button.set("Please wait…", PanelIcon.RECORD, ButtonFill.NORMAL)
            }
            button.isEnabled = s.scanning || (!s.saving && !s.withdrawing &&
                (s.canStart || s.canEnableCamera || s.startIssue == StartIssue.SERVER || s.startIssue == StartIssue.CALIBRATION))
        }
        if (armedAtMs != NOT_ARMED && (!s.canWithdraw || clockMs() - armedAtMs > ARM_MS)) armedAtMs = NOT_ARMED
        renderWithdraw()
        renderMaps()
        // Sign out from the account page before starting a new QR sign-in.
        val offerPhone = s.canOpenPairing && s.account.canChange && !s.account.underWay
        pairViews?.phone?.isEnabled = offerPhone
        settingsAccount?.set(if (offerPhone) "Sign in by phone" else "Manage", PanelIcon.ACCOUNT, ButtonFill.NORMAL)
        settingsPairRow?.visibility = if (s.account.offerSignOut) View.GONE else View.VISIBLE
        settingsRecoveryRow?.visibility = if (s.account.offerSignOut) View.GONE else View.VISIBLE
        settingsJoinRow?.visibility = if (s.account.offerSignOut) View.VISIBLE else View.GONE
        set(settingsRoom, s.join.place ?: "Enter a room code")
        settingsPair?.isEnabled = s.canOpenPairing
        recoverGuest?.apply {
            isEnabled = s.account.canChange && !s.finishingSignIn && !s.findingServer
        }
        settingsJoin?.apply {
            isEnabled = s.account.canChange && !s.finishingSignIn && !s.findingServer
            set(if (s.join.place == null) "Join room" else "Joined room", PanelIcon.APP, ButtonFill.NORMAL)
        }
        joinPage?.render(s.join)
        browserButtons.forEach { it.isEnabled = s.canSignIn }
        set(signInLine, s.signIn.value.replaceFirstChar { it.uppercase() })
        signInLine?.apply {
            if (contentDescription != s.details.signIn) contentDescription = s.details.signIn
            val color = when (s.signIn.tone) {
                Tone.BAD -> Theme.CAUTION_TEXT
                Tone.OK -> Theme.ACCENT
                else -> Theme.BODY
            }
            if (currentTextColor != color) setTextColor(color)
        }
        set(serverInUseLine, s.serverInUse)
        clearButton?.isEnabled = s.canClearAddress
        set(splatNote, s.details.splat)
        renderStylus(s.stylus)
        renderWrist(s.panelWrist, s.stylusHand)
        renderMxInk(s)
        detailRows.zip(s.details.lines()).forEach { (row, text) ->
            set(row.second, text)
            row.first.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
        }
        renderAccount(s.account)
        set(consentBody, s.consent.body)
        renderTitle()
    }

    /** Shows page [p]. Another page puts an armed Withdraw back. */
    internal fun show(p: Page, wristGuide: Boolean = false) {
        if (p != page) {
            shortcutPrompt = null
            if (p == Page.CONTROLS) controlsReturn = if (page == Page.MAIN) Page.MAIN else Page.SETTINGS
            if (p == Page.CONTROLS) set(practiceLine, "Try a shortcut here. No action will run.")
        }
        contact.reset()
        disarm()
        if (onAskPath() && p != Page.COMPANION && p != Page.MODELS)
            companionPage?.reset(keepPin = wristGuide && page == Page.COMPANION && p == Page.MAIN && actions.hasPinnedRescan())
        if (page == Page.SCENE && p != page) scenePage?.reset()
        if (page == Page.EDIT && p != page) editPage?.reset()
        if (page == Page.GUEST && p != page) guestPage?.erase()
        if (page == Page.JOIN && p != page) {
            joinPage?.erase()
            actions.onCancelJoin()
        }
        if (page == Page.ROOM && p != page) {
            resetRoomHold()
            mappedReview = false
            roomQuestion = ""
            roomOutlines = emptyList()
            meshAvailable = false
            addMesh?.visibility = View.GONE
            set(roomBody, "")
            roomPreview?.show(emptyList(), null, null)
        }
        val openingAsk = p == Page.COMPANION && page != p
        if (p == Page.SETTINGS && page == Page.MAIN) settingsScroll?.scrollTo(0, 0)
        page = p
        pages.forEach { (key, view) -> view.visibility = if (key == p) View.VISIBLE else View.GONE }
        if (p == Page.MODELS) last?.let { modelPage?.render(it) }
        if (p == Page.COMPANION) companionPage?.update()
        if (openingAsk && last?.let { (it.scanning || it.scene.savedAsk) && it.scene.canAsk && it.scene.canRead } == true) {
            actions.onPrepareReadback()
        }
        if (p == Page.SCENE) scenePage?.followSelection()
        if (p == Page.EDIT) last?.scene?.boxes?.let { editPage?.render(it) }
        renderReader()
        renderTitle()
    }

    /** Opens the Companion Account page; its Cancel or Back goes to [returnTo]. */
    internal fun openAccount(returnTo: Page) {
        accountReturn = returnTo
        show(Page.ACCOUNT)
    }

    /** The page shown now. */
    internal val shownPage: Page get() = page
    internal val pressingCaptureControl get() = startStop?.isPressed == true ||
        addRoom?.isPressed == true || photosOnly?.isPressed == true || addMesh?.isPressed == true ||
        roomButton?.isPressed == true || syncButton?.isPressed == true || toolsButton?.isPressed == true

    internal val startAvailable get() = page == Page.MAIN && last?.let {
        it.canStart && !it.scanning && !it.saving && !it.withdrawing
    } == true

    /** The button offers a new scan of a walk that the server no longer has, which may have been deleted on purpose. */
    internal val offersNewScan get() = last?.saveAsNew == true
    /** X and the thumb do not take that offer. It needs a press on the button that says so. */
    internal val shortcutStartAvailable get() = startAvailable && !offersNewScan

    /** X and a panel press use the same consent, room review and capture gates. */
    internal fun startFromController() {
        if (shortcutStartAvailable) actions.onStartCapture()
    }

    // Button, Y and hand shortcuts share one gate. Opening Ask never records or sends a question.
    internal val askAvailable get() = page == Page.MAIN && last != null && companionButton?.isEnabled == true

    private fun onAskPath() = page == Page.COMPANION || (page == Page.MODELS && modelReturn == Page.COMPANION)

    private fun openModels() {
        if ((page != Page.COMPANION && page != Page.SETTINGS) || last?.models?.signedIn != true) return
        modelReturn = page
        show(Page.MODELS)
        actions.onLoadModels()
    }

    private inner class ModelPage(private val ui: Ui) {
        private val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        private val refresh = ui.button("Refresh", PanelIcon.SWAP) { actions.onLoadModels() }
        private val stop = ui.button("Stop & save", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
            stopFromShortcut()
        }
        val root = ui.scrollPage(column, ui.grid(
            ui.button("Back", PanelIcon.BACK) { show(modelReturn) } to GridRow.Cell(0),
            refresh to GridRow.Cell(1),
            stop to GridRow.Cell(2),
        ))
        private var rendered: ModelOptions? = null

        fun render(s: Snapshot) {
            stop.visibility = if (s.scanning) View.VISIBLE else View.GONE
            val state = s.models
            if (state == rendered) return
            rendered = state
            refresh.isEnabled = state.signedIn && !state.loading
            column.removeAllViews()
            val status = when {
                !state.signedIn -> "Sign in to choose a Hub model."
                state.loading -> "Checking available models…"
                state.blocked -> "${state.selected} is unavailable. Refresh or choose another model before asking."
                state.failed -> "Model list unavailable. Refresh to try again."
                else -> "Choose a model for this session. Switching accounts or servers clears your choice."
            }
            column.addView(ui.text(status, Type.BODY, if (state.blocked || state.failed) Theme.CAUTION_TEXT else Theme.BODY))
            for ((index, id) in state.ids.withIndex()) {
                val chosen = id == state.selected || state.selected == null && index == 0
                val use = if (chosen) ui.text("In use", Type.BODY, Theme.ACCENT, bold = true).apply {
                    gravity = Gravity.CENTER
                    contentDescription = "Using $id"
                } else ui.button("Use", PanelIcon.COMPANION) {
                    if (page == Page.MODELS && actions.onChooseModel(state.revision, id)) show(modelReturn)
                }.apply { contentDescription = "Use $id" }
                val row = LinearLayout(ui.context).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    val name = if (index == 0) "$id  ·  Default" else id
                    addView(ui.text(name, Type.BODY, if (chosen) Theme.ACCENT else Theme.TITLE, bold = true),
                        LinearLayout.LayoutParams(0, WRAP, 1f))
                    addView(use, LinearLayout.LayoutParams(ui.px(144f), ui.px(Dimen.BUTTON)).apply { marginStart = ui.px(Dimen.GAP) })
                }
                column.addView(row, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.GAP) })
                column.addView(View(ui.context).apply { setBackgroundColor(Theme.DIVIDER) }, ui.rowParams(1f, Dimen.GAP))
            }
        }
    }

    internal fun openAskShortcut() {
        if (askAvailable) show(Page.COMPANION)
    }

    /** Only deliberate Stop actions come here. Focus loss and tracking resets still stop immediately. */
    internal fun stopFromShortcut() {
        val s = last?.takeIf { it.scanning } ?: return
        if (page == Page.SAVE_SYNC) {
            if (clockMs() < confirmStopAt) return
        } else if (s.scene.needsSyncReview) {
            actions.onPauseForReview(true)
            confirmStopAt = clockMs() + START_TAP_GUARD_MS
            renderSyncReview(s.scene)
            show(Page.SAVE_SYNC)
            return
        }
        show(Page.MAIN)
        actions.onStopCapture()
    }

    private fun renderTitle() {
        val s = last
        if (s != null) renderBadge(when (page) {
            Page.PAIR -> when (pairState?.step) {
                WebPairing.Step.ENTRY -> Status("1 OF 3", Tone.IDLE)
                WebPairing.Step.CONFIRM -> Status("2 OF 3", Tone.IDLE)
                WebPairing.Step.MATCH -> Status("3 OF 3", Tone.OK)
                else -> Status("SIGN IN", Tone.BUSY)
            }
            Page.GUEST -> Status("SIGNED OUT", Tone.IDLE)
            Page.SAVE_SYNC -> Status("PAUSED", Tone.BUSY)
            Page.CONTROLS -> Status("PRACTICE", Tone.IDLE)
            Page.ROOM -> {
                val ready = clockMs() >= roomReadyAt
                addRoom?.isEnabled = ready
                photosOnly?.isEnabled = ready
                addMesh?.isEnabled = ready && meshAvailable
                when {
                    !ready -> Status("WAIT", Tone.BUSY)
                    heldSince != null -> Status("A  $holdPercent%", Tone.OK)
                    clockMs() < reviewNoticeUntil -> Status("TAP AGAIN", Tone.BUSY)
                    else -> Status("REVIEW", Tone.IDLE)
                }
            }
            else -> s.badge
        })
        val text = when (page) {
            Page.MAIN -> if (s?.scanning == true) s.progress?.value ?: "Recording" else "Scan"
            Page.SETTINGS -> "Settings"
            Page.CONTROLS -> "Hands & controllers"
            Page.LICENCES -> "Licences"
            Page.DETAILS -> "Details"
            Page.COMPANION -> "Ask Companion"
            Page.MODELS -> "AI model"
            Page.SCENE -> "Scene"
            Page.EDIT -> "Object boxes"
            Page.ACCOUNT -> s?.account?.title ?: PanelStatus.SIGN_IN_TITLE
            Page.PAIR -> when (pairState?.step) {
                WebPairing.Step.CONFIRM -> "Check the server"
                WebPairing.Step.MATCH -> "Approve sign-in"
                else -> "Sign in to Companion Scan"
            }
            Page.CONSENT -> s?.consent?.title ?: ScanConsent.WORDS.title
            Page.GUEST -> "Guest scan"
            Page.JOIN -> "Join room from phone"
            Page.ROOM -> "Before you scan"
            Page.SAVE_SYNC -> "Finish your scan"
        }
        set(title, text)
        // Keep sign-in, consent and other modal decisions free of navigation shortcuts.
        val quick = page == Page.MAIN || page == Page.SETTINGS
        val visible = if (quick) View.VISIBLE else View.GONE
        quickHelp?.visibility = visible
        quickHand?.visibility = visible
        askModels?.visibility = if (page == Page.COMPANION) View.VISIBLE else View.GONE
        titleMark?.visibility = if (quick) View.GONE else View.VISIBLE
        titleIcon?.icon = when (page) {
            Page.COMPANION, Page.MODELS -> PanelIcon.COMPANION
            Page.MAIN, Page.SCENE, Page.EDIT -> PanelIcon.APP
            Page.SETTINGS, Page.CONTROLS -> PanelIcon.SETTINGS
            Page.DETAILS, Page.LICENCES -> PanelIcon.DETAILS
            Page.ACCOUNT, Page.PAIR, Page.JOIN, Page.GUEST -> PanelIcon.ACCOUNT
            // Unity's consent page has the keyframes icon: it asks about the frames.
            Page.CONSENT, Page.ROOM, Page.SAVE_SYNC -> PanelIcon.KEYFRAMES
        }
    }

    // ── Scene inspection ──────────────────────────────────────────────────────────────────────────────────

    /** External selection is already highlighted. Reflect it without generating another callback. */
    fun setSceneSelectionFromGaze(id: String?) {
        val plane = id != null && last?.scene?.planes?.any { it.id == id } == true
        if (sceneSelection == id && planeSelected == plane) return
        sceneSelection = id
        planeSelected = plane
        if (page == Page.SCENE) scenePage?.followSelection()
    }

    fun voicePermissionChanged(granted: Boolean) {
        if (page == Page.COMPANION) companionPage?.permission(granted)
        if (page == Page.SCENE) scenePage?.voicePermissionChanged(granted)
    }

    /** Presets and local speech only draft a question. Send is the sole network action. */
    private inner class CompanionPage(ui: Ui) {
        private var revision = 0L
        private var answered = false
        private var reading = false
        private var speaking = false
        private var readFailed = false
        private var readRevision = 0L
        private var listening = false
        private var micReady = false
        private var dictationNotice: String? = null
        private var waiting = false
        private var guiding = false
        private var suggestedGuide = false
        private var find: String? = null
        private var localFind = false
        private var localRescanReply = false
        private var counted: String? = null
        private var ideaTags: Set<String> = emptySet()
        private val draft = ui.field("", "Ask about this walk").apply {
            contentDescription = "Question for Companion"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            setHorizontallyScrolling(false)
            maxLines = 2
            includeFontPadding = false
            setTextSize(TypedValue.COMPLEX_UNIT_SP, Type.SMALL)
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            filters = arrayOf(android.text.InputFilter.LengthFilter(240))
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        private val answer = ui.text("", Type.BODY, Theme.BODY).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        private val scroll = ScrollView(ui.context).apply {
            isVerticalScrollBarEnabled = true
            setPadding(ui.px(12f), ui.px(8f), ui.px(12f), ui.px(8f))
            background = GradientDrawable().apply {
                cornerRadius = ui.px(Dimen.BUTTON_CORNER).toFloat()
                setColor(Theme.PANEL)
                setStroke(ui.px(1f), Theme.DIVIDER)
            }
            addView(answer)
        }
        private val hint = ui.text("", Type.SMALL, Theme.TITLE).apply {
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 2
            ui.autoSize(this, Type.STATUS_MIN, Type.SMALL)
        }
        private val inventory = ui.button("Inventory", PanelIcon.APP) {
            val follow = answered && !guiding
            draft.setText(when {
                actions.hasPinnedRescan() -> "Did you get it?"
                follow -> "What else should I check from your last answer?"
                last?.scene?.savedAsk == true -> "Which objects were tagged in my saved walk?"
                else -> "What objects can you see?"
            })
            if (follow) draft.selectAll() else draft.setSelection(0)
        }
        private val next = ui.button("Rescan", PanelIcon.CAMERA) {
            if (reading) {
                stopReading()
            } else if (answered && !guiding && last?.scene?.canRead == true) {
                val turn = ++readRevision
                dictationNotice = null
                reading = true
                speaking = false
                readFailed = false
                actions.onReadCompanion(response, {
                    if (turn == readRevision && reading) {
                        speaking = true
                        update()
                    }
                }) { ok ->
                    if (turn == readRevision && reading) {
                        reading = false
                        readFailed = !ok
                        update()
                    }
                }
            } else {
                draft.setText(when {
                    last?.scene?.savedAsk == true -> "Summarize the tags and room surfaces from this scan."
                    sceneSelection != null -> "Rescan selected"
                    else -> "What should I scan again and from which angle?"
                })
                draft.setSelection(0)
            }
            update()
        }
        private val ideas = ui.button("Ideas", PanelIcon.COMPANION) {
            if (actions.hasPinnedRescan()) {
                draft.setText("Rescan it")
                draft.setSelection(0)
                update()
                return@button
            }
            val tags = liveFrame()?.objects.orEmpty().filterNot { it.uncertain }
                .mapNotNull { NanoDet.knownKind(it.kind) }.toSet()
            val suggestion = WalkIdeas.next(tags, if (tags == ideaTags) draft.text.toString() else "")
            ideaTags = tags
            draft.setText(suggestion.question)
            draft.setSelection(0)
            val context = suggestion.tags.firstOrNull(tags::contains)?.let { "Suggested from the $it tag." }
                ?: "Try this question about your walk."
            result("$context\nTap Ideas for another question, or Send to ask.")
            update()
        }
        private val voice = ui.button("Dictate", PanelIcon.RECORD) { speak() }
        private val send = ui.button("Send", PanelIcon.UPLOAD, ButtonFill.PRIMARY) { submit() }
        private val count = ui.button("Count tag", PanelIcon.KEYFRAMES) { countTag() }
        private val inspect = ui.button("Scene", PanelIcon.SHOW) {
            if (actions.hasPinnedRescan() && find == null) show(Page.MAIN, wristGuide = true) else inspectLive()
        }
        private val guide = ui.button("Guide", PanelIcon.CAMERA) {
            stopReading()
            if (actions.hasPinnedRescan()) result(actions.onLocalRescan("Stop guiding").text, localRescan = true)
            else guiding = !guiding
            scroll.scrollTo(0, 0)
            update()
        }
        private val stop = ui.button("Stop & save", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
            stopFromShortcut()
        }
        private val clearSaved = ui.button("Clear chat", PanelIcon.RESET) {
            reset()
            update()
        }
        private val liveTools = ui.grid(
            count to GridRow.Cell(0), inspect to GridRow.Cell(1), guide to GridRow.Cell(2),
        )
        private var response = ""

        val root = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(ui.grid(
                inventory to GridRow.Cell(0), next to GridRow.Cell(1), voice to GridRow.Cell(2),
            ), ui.rowParams(Dimen.SMALL, 16f))
            addView(ui.grid(draft to GridRow.Cell(0, 2), send to GridRow.Cell(2)), ui.rowParams(Dimen.SMALL, 16f))
            addView(hint, ui.rowParams(54f))
            addView(scroll, LinearLayout.LayoutParams(MATCH, 0, 1f))
            addView(liveTools, ui.rowParams(Dimen.SMALL, 16f))
            addView(ui.grid(
                ui.button("Back", PanelIcon.BACK) { show(Page.MAIN) } to GridRow.Cell(0),
                ideas to GridRow.Cell(1),
                FrameLayout(ui.context).apply {
                    addView(stop, FrameLayout.LayoutParams(MATCH, MATCH))
                    addView(clearSaved, FrameLayout.LayoutParams(MATCH, MATCH))
                } to GridRow.Cell(2),
            ), ui.rowParams(Dimen.BUTTON, 16f))
            draft.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    // A new question retires any action attached to the previous
                    // answer. Local matching does not send or select anything.
                    val kind = WalkIdeas.target(s.toString()).takeIf { last?.scene?.savedAsk != true }
                    result("", kind)
                    localFind = kind != null
                    update()
                }
            })
        }

        private fun stopReading() {
            if (reading) {
                readRevision++
                reading = false
                actions.onStopReading()
            }
            readFailed = false
        }

        private fun result(text: String, kind: String? = null, suggestGuide: Boolean = false,
                           localRescan: Boolean = false) {
            stopReading()
            dictationNotice = null
            answered = false
            response = text
            localRescanReply = localRescan
            find = kind
            localFind = false
            guiding = false
            suggestedGuide = suggestGuide
            scroll.scrollTo(0, 0)
        }

        // The activity dropped the old model's history. Retire its follow-up, readback
        // and suggestions too, without losing a draft or its local matching action.
        fun modelChanged() {
            val kind = WalkIdeas.target(draft.text.toString()).takeIf { last?.scene?.savedAsk != true }
            result("", kind)
            localFind = kind != null
        }

        fun reset(keepPin: Boolean = false) {
            revision++
            if (listening) actions.onCancelVoice()
            if (waiting) actions.onCancelCompanion()
            if (keepPin) actions.onClearChatForWristGuide() else actions.onClearCompanion()
            listening = false
            waiting = false
            result("")
            counted = null
            ideaTags = emptySet()
            draft.text.clear()
            answer.text = ""
        }

        fun permission(granted: Boolean) {
            result(if (granted) "Microphone enabled. Tap Dictate to start a draft." else "The microphone is not allowed. Use a preset or type a question. To dictate, allow it in Settings → Apps.")
            update()
        }

        private fun speak() {
            val s = last ?: return
            if (listening) {
                revision++
                listening = false
                actions.onCancelVoice()
                dictationNotice = "Dictation stopped."
            } else if (!s.scene.voicePermitted) {
                if (!s.scanning && !s.saving && !s.withdrawing) actions.onPrepareVoice()
            } else if (s.scene.voiceAvailable) {
                val turn = ++revision
                listening = true
                // Stop playback before opening the microphone. Only a successful
                // transcript edits the draft and retires the previous answer.
                stopReading()
                scroll.scrollTo(0, 0)
                dictationNotice = null
                micReady = false
                actions.onDictate({
                    if (turn == revision && listening) {
                        micReady = true
                        update()
                    }
                }) { text, issue ->
                    if (turn != revision || !listening) return@onDictate
                    listening = false
                    if (!text.isNullOrBlank()) {
                        draft.setText(text)
                        draft.setSelection(0)
                        if (text.length > draft.length()) result("Draft shortened to 240 characters. Check it before sending.")
                        else if (rescanCommand(text) != null) result("")
                        else if (!localFind) result("Check the words before sending.")
                    } else dictationNotice = issue?.let { "${it.message} Type a question or try Ideas." }
                        ?: "No speech recognized. Try again or type a question."
                    update()
                }
            }
            update()
        }

        private fun submit() {
            if (waiting) {
                revision++
                waiting = false
                actions.onCancelCompanion()
                result("Request canceled.")
                update()
                return
            }
            val text = draft.text.toString().trim()
            if (!listening && last?.scanning == true && rescanCommand(text) != null) {
                revision++
                stopReading()
                draft.clearFocus()
                val local = actions.onLocalRescan(text)
                draft.text.clear()
                result(local.text, localRescan = true)
                answered = local.answered && actions.hasPinnedRescan()
                update()
                return
            }
            if (text.isEmpty() || listening || last?.scene?.canAsk != true) return
            val turn = ++revision
            waiting = true
            draft.clearFocus()
            result("Asking Companion…")
            update()
            actions.onAskCompanion(text) { reply ->
                if (turn != revision || !waiting) return@onAskCompanion
                waiting = false
                if (reply.answered) draft.text.clear()
                result(reply.text, reply.find, reply.guide)
                answered = reply.answered
                update()
            }
        }

        /** A previous walk's timeline can remain visible while idle. Never use it as live evidence. */
        private fun liveFrame() = last?.takeIf { it.scanning && it.scene.viewer != null }?.scene?.frames?.lastOrNull()

        /** Prefer the wearer's selection, then uncertain or repeated sightings worth reviewing. */
        private fun countTag() {
            val items = liveFrame()?.objects ?: return
            val names = items.groupBy { NanoDet.knownKind(it.kind) }.entries.sortedBy { (_, tags) ->
                when {
                    !planeSelected && tags.any { it.id == sceneSelection } -> 0
                    tags.any { it.uncertain } -> 1
                    tags.size > 1 -> 2
                    else -> 3
                }
            }.mapNotNull { it.key }
            if (names.isEmpty()) return
            val kind = names[(names.indexOf(counted) + 1) % names.size]
            counted = kind
            draft.setText("Count $kind")
            draft.setSelection(0)
            result(if (names.size > 1) "Tap Count tag to switch labels." else "", kind)
            localFind = true
            update()
        }

        /** Look up the kind again on tap. Never project a historic image detection onto a different view. */
        private fun inspectLive() {
            val kind = find
            if (kind != null) {
                val current = liveFrame()
                val matches = current?.objects?.filter { NanoDet.knownKind(it.kind) == kind }.orEmpty()
                val chosen = matches.firstOrNull { !planeSelected && it.id == sceneSelection }
                val weak = chosen?.takeIf { it.uncertain } ?: matches.firstOrNull { it.uncertain }
                // Guide asks the wearer to verify the weak tag, even if a different
                // object with the same label is already selected in Scene.
                val item = (if (guiding) weak ?: chosen else chosen ?: weak) ?: matches.firstOrNull()
                if (current == null || item == null) {
                    // A missing tag is temporary. Keep the answer and recheck on each new frame.
                    guiding = true
                    scroll.scrollTo(0, 0)
                    update()
                    return
                }
                selectSceneItem(current.index, item)
            }
            show(Page.SCENE)
        }

        fun update() {
            val s = last ?: return
            val scene = s.scene
            val idle = !s.scanning && !s.saving && !s.withdrawing
            val free = !waiting && !listening
            askModels?.isEnabled = free && !reading && s.models.signedIn
            val follow = answered && !guiding
            val saved = !s.scanning && scene.canAsk && scene.savedAsk
            liveTools.visibility = if (saved) View.GONE else View.VISIBLE
            clearSaved.visibility = if (saved) View.VISIBLE else View.GONE
            val prompt = when {
                follow -> "Ask a follow-up"
                saved -> "Ask about this saved walk"
                else -> "Ask about this walk"
            }
            if (draft.hint != prompt) draft.hint = prompt
            val pinned = actions.hasPinnedRescan()
            val local = s.scanning && rescanCommand(draft.text.toString()) != null
            inventory.set(if (pinned) "Check view" else if (follow) "Follow up" else "Inventory",
                if (follow) PanelIcon.COMPANION else PanelIcon.APP, ButtonFill.NORMAL)
            when {
                reading -> next.set("Stop voice", PanelIcon.STOP, ButtonFill.NORMAL)
                follow && scene.canRead -> next.set("Read aloud", PanelIcon.SPEAKER, ButtonFill.NORMAL)
                saved -> next.set("Summary", PanelIcon.DETAILS, ButtonFill.NORMAL)
                else -> next.set("Rescan", PanelIcon.CAMERA, ButtonFill.NORMAL)
            }
            inventory.isEnabled = free && (s.scanning || saved)
            next.isEnabled = free && (s.scanning || saved)
            ideas.set(if (pinned) "Retry pin" else "Ideas", PanelIcon.COMPANION, ButtonFill.NORMAL)
            ideas.isEnabled = free && (s.scanning || saved) && (pinned || scene.canAsk)
            draft.isEnabled = free
            stop.visibility = if (s.scanning) View.VISIBLE else View.GONE
            voice.set(when {
                listening -> "Cancel mic"
                !scene.voiceAvailable -> "No dictation"
                !scene.voicePermitted -> "Enable mic"
                else -> "Dictate"
            }, if (listening) PanelIcon.CLOSE else PanelIcon.RECORD, ButtonFill.NORMAL)
            voice.isEnabled = listening || (!waiting && scene.voiceAvailable && (idle || scene.voicePermitted))
            send.isEnabled = waiting || (free && (local || scene.canAsk) && draft.text.isNotBlank())
            if (waiting) send.set("Cancel", PanelIcon.CLOSE, ButtonFill.NORMAL)
            else if (local) send.set("Ask locally", PanelIcon.COMPANION, ButtonFill.PRIMARY)
            else send.set("Send", PanelIcon.UPLOAD, if (find != null || suggestedGuide) ButtonFill.NORMAL else ButtonFill.PRIMARY)
            val items = liveFrame()?.objects.orEmpty()
            val hasTags = items.any { NanoDet.knownKind(it.kind) != null }
            count.isEnabled = free && hasTags
            val matches = find?.let { kind -> items.filter { NanoDet.knownKind(it.kind) == kind } }.orEmpty()
            val uncertain = matches.count { it.uncertain }
            val needsView = uncertain > 0 || (matches.isEmpty() && (find != null || suggestedGuide)) ||
                (!scene.canAsk && !hasTags)
            val offerWrist = pinned && find == null
            inspect.isEnabled = if (offerWrist) free && s.scanning else find == null || (s.scanning && (!guiding || matches.isNotEmpty()))
            inspect.set(if (offerWrist) "Wrist guide" else find?.let { "Find $it" } ?: "Scene", PanelIcon.SHOW,
                if (offerWrist || matches.isNotEmpty() && (!needsView || guiding)) ButtonFill.PRIMARY else ButtonFill.NORMAL)
            guide.isEnabled = free && s.scanning
            guide.set(when {
                pinned -> "Stop guide"
                guiding -> "Close guide"
                suggestedGuide -> "Guide rescan"
                else -> "Guide"
            }, if (guiding) PanelIcon.BACK else PanelIcon.CAMERA,
                if (!pinned && needsView && !guiding) ButtonFill.PRIMARY else ButtonFill.NORMAL)
            set(hint, when {
                listening && !micReady -> "Preparing offline dictation… Tap Cancel mic to stop."
                listening -> "Listening on this headset… Tap Cancel mic to stop."
                local -> "Ask locally keeps this request on the headset."
                offerWrist && draft.text.isBlank() && !reading -> "Wrist guide keeps the pin while you scan. Back clears it."
                localRescanReply && !reading -> "This request stayed on the headset."
                !scene.canAsk && s.scanning && !hasTags -> "Send unavailable. Guide works on this headset."
                !scene.canAsk && s.scanning -> "Send unavailable. Count tag and Guide work on this headset."
                !scene.canAsk -> "Start a signed-in scan to send questions. The guide stays on this headset."
                reading && !speaking -> "Starting offline voice… You can stop at any time."
                reading -> "Reading aloud on this headset. Stop voice to interrupt."
                readFailed -> "Readback stopped. Try again or check your offline English voice."
                saved -> "Saved walk · Send shares text, recent chat, counts and tracking with Scan and Hub."
                else -> "Send shares text, recent chat, counts and tracking with Scan and Hub. Back clears chat."
            })
            val message = if (guiding) when {
                scene.viewer == null -> (find?.let { "No live $it tag. " } ?: "") +
                    "Pause and look around until tracking returns."
                find != null && matches.isEmpty() -> "No live $find tag. Try another angle with all edges in view.\n" +
                    "Find $find will be available when the tag returns."
                uncertain > 0 -> (if (matches.size == 1) "Check the $find tag from another angle.\n"
                    else "Check an uncertain $find tag from another angle.\n") +
                    "Pause with all edges in view, then tap Find $find."
                else -> listOfNotNull(
                    find?.let { "Keep the $it in view from another angle. Pause for a clear photo." },
                    s.scanGuide ?: scene.roomIssue ?: "Check corners and edges from another angle. Pause at each view.",
                ).joinToString("\n")
            } else if (localFind && find != null) {
                when {
                    !s.scanning -> "Start a walk to find tags."
                    scene.viewer == null -> "Pause and look around until tracking returns."
                    matches.isEmpty() -> "No live $find tag. Tap Guide and try another angle."
                    uncertain > 0 -> "Live tags · $find × ${matches.size} · $uncertain uncertain\nTap Guide for another view or Find $find to inspect."
                    matches.size > 1 -> "Live tags · $find × ${matches.size}\nTap Find $find to check for duplicate sightings."
                    else -> "On this headset · $find × ${matches.size}. Tap Find $find to highlight a match without sending." +
                        if (response.isEmpty()) "" else "\n$response"
                }
            } else response.ifEmpty {
                if (saved && draft.text.isNotBlank()) "Check your question, then tap Send."
                else if (saved) "Ask about the last saved walk. Only the counts at Stop are available. Start a new scan for live guidance."
                else if (idle && !scene.voiceAvailable) "No offline dictation on this headset. Type a question or try Ideas during a walk."
                else if (idle) "Choose a question during a walk. Set up local dictation here before starting."
                else if (local) "Check the words, then tap Ask locally."
                else if (scene.canAsk && draft.text.isNotBlank()) "Check your question, then tap Send."
                else if (s.scanning && scene.viewer == null) "Pause and look around until tracking returns."
                else if (!hasTags && scene.canAsk) "No live tags yet. Try Ideas or tap Guide to check coverage."
                else if (!hasTags) "No live tags yet. Tap Guide to check coverage."
                else if (!scene.canAsk) "Use Count tag to find a match, or Guide to check coverage."
                else "Try Ideas for a suggested question. Count tag lets you inspect a match without sending."
            }
            val notice = dictationNotice
            val detail = when {
                local || guiding || localFind || !scene.canAsk || waiting || listening -> message
                s.models.loading -> "Checking AI models…"
                s.models.blocked -> "Model unavailable. Tap AI model and choose again."
                s.models.selected != null && response.isEmpty() -> "${s.models.selected}\n$message"
                else -> message
            }
            set(answer, if (notice == null || listening) detail else "$notice\n\n$detail")
        }
    }

    private fun nextLiveObject(): SceneItem? {
        val current = last?.takeIf { it.scanning && it.scene.syncStep == 0 }?.scene?.frames?.lastOrNull()?.objects ?: return null
        if (current.isEmpty()) return null
        val selected = if (planeSelected) -1 else current.indexOfFirst { it.id == sceneSelection }
        return current[(selected + 1) % current.size]
    }

    private fun selectSceneItem(frame: Int?, item: SceneItem) {
        sceneSelection = item.id
        planeSelected = frame == null
        // A previous frame is for inspection only. Never project a saved image box into the wearer's current view.
        if (frame == null || (last?.scanning == true && frame == last?.scene?.frames?.lastOrNull()?.index)) {
            actions.onSceneSelection(frame, item.id)
        } else {
            actions.onReviewBox()
            actions.onSceneSelection(null, null)
        }
    }

    private fun clearSceneSelection() {
        if (sceneSelection == null) return
        sceneSelection = null
        planeSelected = false
        actions.onSceneSelection(null, null)
    }

    /** Keep the name field and button hit targets stable while the live scene is refreshing. */
    private inner class EditPage(ui: Ui) {
        private var shown: Boxes? = null
        private var confirmDelete: Long? = null
        private val heading = ui.text("", Type.TITLE, Theme.TITLE, bold = true).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        private val hint = ui.text("", Type.BODY, Theme.BODY).apply {
            maxLines = 3
            ui.autoSize(this, Type.STATUS_MIN, Type.BODY)
        }
        private val note = ui.text("", Type.SMALL, Theme.NOTICE).apply { maxLines = 2 }
        private val name = ui.field("", "New object name").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            // The upload and editor limit names to 48 Unicode code points.
            // Android's LengthFilter would count supplementary characters twice.
            filters = arrayOf(android.text.InputFilter { src, start, end, dest, from, to ->
                val remaining = 48 - Character.codePointCount(dest, 0, from) -
                    Character.codePointCount(dest, to, dest.length)
                when {
                    remaining <= 0 -> ""
                    Character.codePointCount(src, start, end) <= remaining -> null
                    else -> src.subSequence(start, Character.offsetByCodePoints(src, start, remaining))
                }
            })
            contentDescription = "Object name"
        }
        private fun command(action: BoxAction) {
            val state = shown ?: return
            if (page != Page.EDIT || last?.scanning != true) return
            confirmDelete = null
            actions.onBoxAction(action, state.id, name.text.toString().trim())
        }
        private val saveName = ui.button("Rename", PanelIcon.CHECK) { command(BoxAction.RENAME) }
        private val add = ui.button("New box", PanelIcon.APP, ButtonFill.PRIMARY) { command(BoxAction.CREATE) }
        private val move = ui.button("Move", PanelIcon.SHOW) { command(BoxAction.MOVE) }
        private val fit = ui.button("Fit box", PanelIcon.APP) { command(BoxAction.FIT) }
        private val undo = ui.button("Undo", PanelIcon.RESET) { command(BoxAction.UNDO) }
        private val clear = ui.button("Deselect", PanelIcon.CLOSE) { command(BoxAction.CLEAR) }
        private val remove = ui.button("Delete", PanelIcon.CLOSE, ButtonFill.CAUTION) {
            val state = shown ?: return@button
            if (state.id == null || state.busy) return@button
            if (confirmDelete == state.id) command(BoxAction.DELETE)
            else {
                confirmDelete = state.id
                render(state)
            }
        }
        private val back = ui.button("Back", PanelIcon.BACK) {
            if (shown?.busy == true) command(BoxAction.CANCEL)
            else if (confirmDelete != null) {
                confirmDelete = null
                shown?.let { render(it) }
            } else show(Page.MAIN)
        }
        private val details = ui.button("Details", PanelIcon.DETAILS) { show(Page.DETAILS) }
        val root = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(heading, ui.rowParams(39f))
            addView(hint, ui.rowParams(65f))
            addView(ui.grid(name to GridRow.Cell(0, 2), saveName to GridRow.Cell(2)), ui.rowParams(Dimen.SMALL))
            addView(ui.grid(add to GridRow.Cell(0), move to GridRow.Cell(1), fit to GridRow.Cell(2)), ui.rowParams(Dimen.BUTTON, 12f))
            addView(ui.grid(undo to GridRow.Cell(0), clear to GridRow.Cell(1), remove to GridRow.Cell(2)), ui.rowParams(Dimen.BUTTON, 12f))
            addView(note, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(10f) })
            addView(ui.grid(
                back to GridRow.Cell(0), details to GridRow.Cell(1),
                ui.button("Stop & save", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
                    stopFromShortcut()
                } to GridRow.Cell(2),
            ), ui.rowParams(Dimen.BUTTON))
        }

        fun reset() {
            name.clearFocus()
            name.setText("")
            confirmDelete = null
            shown = null
        }

        fun render(state: Boxes) {
            if (shown?.id != state.id || shown?.label != state.label || shown == null) {
                confirmDelete = null
                name.setText(state.label)
                name.clearFocus()
            }
            shown = state
            val selected = state.id != null
            val confirming = confirmDelete != null
            val free = !state.busy && !confirming
            set(heading, when {
                confirming -> "Delete this box?"
                selected -> listOf(state.label, state.dimensions).filter { it.isNotEmpty() }.joinToString(" · ")
                else -> "Select or add a box"
            })
            set(hint, when {
                confirming -> "Remove the marker for ${state.label}. The original camera photos stay in the scan."
                state.prompt != null -> state.prompt
                selected -> "Move the box or fit two opposite corners. Pinch, use the trigger or press the pen button."
                else -> "Point at a tag and pinch or press the trigger. For a new object, enter a name and choose New box."
            })
            set(note, when {
                !state.savesWithRoom -> "Preview only. Start with a mapped room to save boxes."
                state.changeCount == 0 -> "Edited boxes will upload with the room when you save."
                state.changeCount == 1 -> "1 edited box ready to save with the room."
                else -> "${state.changeCount} edited boxes ready to save with the room."
            })
            add.isEnabled = free
            name.isEnabled = free
            saveName.isEnabled = free && selected
            move.isEnabled = free && selected
            fit.isEnabled = free && selected
            undo.isEnabled = free && state.canUndo
            clear.isEnabled = free && selected
            details.isEnabled = free
            remove.isEnabled = selected && !state.busy
            remove.set(if (confirming) "Confirm" else "Delete", PanelIcon.CLOSE, ButtonFill.CAUTION)
            back.set(if (free) "Back" else "Cancel", PanelIcon.BACK, ButtonFill.NORMAL)
        }
    }

    /** Freeze holds only the inspected frame. Capture, upload and the clock continue normally. */
    private inner class ScenePage(private val ui: Ui) {
        private val scene get() = last?.scene ?: Scene()
        private var held: SceneFrame? = null
        private val frame get() = held ?: scene.frames.lastOrNull()
        private var planes = planeSelected
        private var listed: List<Pair<String, String>> = emptyList()
        private var listedPlanes = false
        private val entries = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        private val list = ScrollView(ui.context).apply {
            isScrollbarFadingEnabled = false
            addView(entries)
        }
        private val image = SceneImage(ui.context) { choose(it, false) }
        private val map = RoomMapView(ui.context)
        private val mapLegend = ui.text("", Type.SMALL, Theme.ACCENT).apply {
            visibility = View.GONE
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 1
            includeFontPadding = false
            ui.autoSize(this, Type.STATUS_MIN, Type.SMALL)
        }
        private val status = ui.text("", Type.SMALL, Theme.BODY).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            ui.autoSize(this, Type.STATUS_MIN, Type.SMALL)
        }
        private val detail = ui.text("", Type.BODY, Theme.TITLE).apply {
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            ui.autoSize(this, Type.STATUS_MIN, Type.BODY)
        }
        private val previous = ui.button("Previous", PanelIcon.BACK) { move(-1) }
        private val next = ui.button("Next", PanelIcon.KEYFRAMES) { move(1) }
        private val freeze = ui.button("Freeze", PanelIcon.KEYFRAMES) {
            if (held == null) held = frame else {
                held = null
                if (!planeSelected) clearSceneSelection()
            }
            update()
        }
        private val edit = ui.button("Edit box", PanelIcon.SHOW) { show(Page.EDIT) }
        private val clear = ui.button("Clear", PanelIcon.CLOSE) {
            clearSceneSelection()
            update()
        }
        private val load = ui.button("Load room", PanelIcon.APP) {
            val s = last ?: return@button
            if (!s.scanning && !s.saving && !s.withdrawing && s.scene.roomAction != null) actions.onLoadRoom()
        }
        private val stop = ui.button("Stop & save", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
            stopFromShortcut()
        }
        private val objectsTab = ui.button("Objects", PanelIcon.KEYFRAMES) { tab(false) }
        private val planesTab = ui.button("Planes", PanelIcon.APP) { tab(true) }
        private var asking = false
        private var listening = false
        private var confirming = false
        private var confirmedPlanes = emptyList<String>()
        private var showingGuide = false
        private var voiceRevision = 0L
        private val target get() = if (planes) scene.planes else frame?.objects.orEmpty()
        private val chosen get() = target.firstOrNull { planes == planeSelected && it.id == sceneSelection }
        private val idle get() = last?.let { !it.scanning && !it.saving && !it.withdrawing } == true
        private val canExport get() = idle && scene.planes.isNotEmpty() && scene.roomAction != null
        private val history = ui.grid(previous to GridRow.Cell(0), freeze to GridRow.Cell(1), next to GridRow.Cell(2))
        private val content = LinearLayout(ui.context)
        private val question = ui.text("", Type.BODY, Theme.ACCENT, bold = true)
        private val reply = ui.text("", Type.BODY, Theme.BODY).apply {
            gravity = Gravity.CENTER_VERTICAL
            ui.autoSize(this, Type.STATUS_MIN, Type.BODY)
            maxLines = 6
        }
        private val tip = ui.text("", Type.SMALL, Theme.NOTICE).apply {
            gravity = Gravity.CENTER_VERTICAL
            ui.autoSize(this, Type.STATUS_MIN, Type.SMALL)
            maxLines = 3
        }
        private val ask = ui.button("Ask", PanelIcon.DETAILS, ButtonFill.PRIMARY) {
            if (!planes) held = frame
            asking = true
            respond(if (chosen == null) SceneQuestion.GUIDE else SceneQuestion.WHAT)
            update()
        }
        private val guide = ui.button("Next view", PanelIcon.SHOW) { respond(SceneQuestion.GUIDE) }
        private val voice = ui.button("Voice", PanelIcon.RECORD) { speak() }
        private val export = ui.button("Save map", PanelIcon.DOWNLOAD) {
            if (canExport) {
                cancelVoice()
                showingGuide = false
                if (confirming && confirmedPlanes == scene.planes.map { it.id }) {
                    actions.onExportRoom(confirmedPlanes)
                    show(Page.MAIN)
                } else {
                    confirming = true
                    confirmedPlanes = scene.planes.map { it.id }
                    set(question, "Save room geometry?")
                    set(reply, "The JSON file includes every mapped plane, its label and its corners in metres. Choose a private location. Deleting your scan leaves this copy intact.")
                    update()
                }
            }
        }
        private fun questionButton(kind: SceneQuestion, icon: PanelIcon) =
            ui.button(kind.prompt, icon) { respond(kind) }

        private val askView = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            addView(ui.grid(
                questionButton(SceneQuestion.WHAT, PanelIcon.DETAILS) to GridRow.Cell(0),
                questionButton(SceneQuestion.WHERE, PanelIcon.SHOW) to GridRow.Cell(1),
                questionButton(SceneQuestion.COUNT, PanelIcon.KEYFRAMES) to GridRow.Cell(2),
            ), ui.rowParams(Dimen.SMALL))
            addView(question, ui.rowParams(32f, top = 17f))
            addView(reply, LinearLayout.LayoutParams(MATCH, 0, 1f))
            addView(tip, ui.rowParams(58f))
        }

        private fun cancelVoice() {
            voiceRevision++
            if (listening) {
                listening = false
                actions.onCancelVoice()
            }
        }

        private fun respond(kind: SceneQuestion) {
            cancelVoice()
            confirming = false
            val item = chosen
            showingGuide = kind == SceneQuestion.GUIDE
            set(question, kind.prompt)
            set(reply, when {
                kind == SceneQuestion.GUIDE -> last?.scanGuide ?: if (last?.scanning == true) {
                    last?.warning ?: "Check camera and tracking in Details."
                } else "Start a scan, then pause at the floor and ceiling seams. Keep part of each view in the next."
                item == null -> "Go back and choose an object or a mapped plane first."
                else -> SceneFocus(
                    item.label, item.detail, target.count { it.kind == item.kind },
                    if (planes) null else frame?.index, item.bbox,
                    includesHeld = !planes && frame?.objects?.any { it.bbox == null } == true, detectedAs = item.detectedAs,
                ).answer(kind)
            })
            updateVoice()
        }

        private fun speak() {
            confirming = false
            showingGuide = false
            if (listening) {
                cancelVoice()
                set(question, "Voice stopped")
                set(reply, "Tap a question above.")
            } else if (!scene.voicePermitted) {
                if (idle) actions.onPrepareVoice()
            } else if (scene.voiceAvailable) {
                val revision = ++voiceRevision
                listening = true
                set(question, "Preparing offline dictation…")
                set(reply, "Wait for Listening before you speak.")
                actions.onAskVoice({
                    if (revision == voiceRevision && asking && listening) {
                        set(question, "Listening on this device…")
                        set(reply, "Say one of the questions above, or “Next view”.")
                    }
                }) { kind, issue ->
                    if (revision != voiceRevision || !asking) return@onAskVoice
                    listening = false
                    if (kind != null) respond(kind) else {
                        set(question, if (issue == null) "No matching question" else "Voice unavailable")
                        set(reply, issue?.let { "${it.message} Tap a question instead." }
                            ?: "Tap a question or say its exact words in English.")
                    }
                    updateVoice()
                }
            }
            updateVoice()
        }

        fun voicePermissionChanged(granted: Boolean) {
            if (!asking) return
            set(question, if (granted) "Microphone enabled" else "Microphone unavailable")
            set(reply, if (granted) "Tap Voice to ask once." else "Tap a question. To use voice later, allow the microphone in Quest settings.")
        }

        private fun updateVoice() {
            if (!asking) return
            voice.visibility = if (listening || scene.voiceAvailable) View.VISIBLE else View.GONE
            voice.isEnabled = listening || idle || scene.voicePermitted
            voice.set(when {
                listening -> "Cancel"
                scene.voicePermitted -> "Voice"
                else -> "Enable mic"
            }, if (listening) PanelIcon.CLOSE else PanelIcon.RECORD, if (listening) ButtonFill.CAUTION else ButtonFill.NORMAL)
            if (showingGuide) last?.scanGuide?.let { set(reply, it) }
            if (confirming && (!canExport || confirmedPlanes != scene.planes.map { it.id })) {
                confirming = false
                set(question, "Room changed")
                set(reply, "Check the current map and choose Save map again.")
            }
            export.visibility = if (canExport) View.VISIBLE else View.GONE
            export.set(if (confirming) "Confirm" else "Save map", PanelIcon.DOWNLOAD,
                if (confirming) ButtonFill.CAUTION else ButtonFill.NORMAL)
            set(tip, when {
                confirming -> "Confirm opens the file picker. Back cancels."
                listening -> "Tap Cancel to stop the microphone."
                !scene.voiceAvailable -> "On-device speech unavailable. Tap a question instead."
                !scene.voicePermitted && !idle -> "Enable microphone access after saving. Tap a question now."
                !scene.voicePermitted -> "Optional microphone for local questions. Enable access, then tap Voice to speak."
                else -> "Voice uses the microphone once on this device. Audio stays off the Scan server."
            })
        }

        private fun leaveQuestions() {
            cancelVoice()
            asking = false
            confirming = false
            showingGuide = false
            confirmedPlanes = emptyList()
            set(question, "")
            set(reply, "")
        }

        val root = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(status, ui.rowParams(32f))
            addView(history, ui.rowParams(Dimen.SMALL))
            addView(mapLegend, ui.rowParams(26f))
            val leftColumn = LinearLayout(ui.context).apply {
                orientation = LinearLayout.VERTICAL
                addView(image, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(map, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(detail, ui.rowParams(66f))
            }
            val rightColumn = LinearLayout(ui.context).apply {
                orientation = LinearLayout.VERTICAL
                addView(ui.grid(objectsTab to GridRow.Cell(0), planesTab to GridRow.Cell(1), columns = 2),
                    ui.rowParams(Dimen.SMALL))
                addView(list, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(12f) })
            }
            content.apply {
                orientation = LinearLayout.HORIZONTAL
                addView(leftColumn, LinearLayout.LayoutParams(0, MATCH, 1.2f))
                addView(rightColumn, LinearLayout.LayoutParams(0, MATCH, 1f).apply { marginStart = ui.px(Dimen.GAP) })
            }
            addView(content, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(Dimen.GAP) })
            addView(askView, LinearLayout.LayoutParams(MATCH, 0, 1f))
            addView(GridRow(ui.context, 4, ui.px(9f)).apply {
                addView(ui.button("Back", PanelIcon.BACK) {
                    if (asking) {
                        leaveQuestions()
                        update()
                    } else show(Page.MAIN)
                }, GridRow.Cell(0))
                addView(ask, GridRow.Cell(1))
                addView(guide, GridRow.Cell(1))
                addView(clear, GridRow.Cell(2))
                addView(edit, GridRow.Cell(2))
                addView(voice, GridRow.Cell(2))
                addView(stop, GridRow.Cell(3))
                addView(load, GridRow.Cell(3))
                addView(export, GridRow.Cell(3))
            }, ui.rowParams(Dimen.BUTTON, top = Dimen.GAP))
        }

        fun showMap() = tab(true)

        fun followSelection() {
            unfreeze()
            tab(planeSelected)
        }

        /** Drops the held frame and what was asked about it: both carry the names its objects had. */
        fun unfreeze() {
            leaveQuestions()
            held = null
        }

        fun reset() {
            leaveQuestions()
            held = null
            planes = false
            image.show(null, null)
            map.show(emptyList(), null, null)
            listed = emptyList()
            entries.removeAllViews()
            list.scrollTo(0, 0)
            detail.text = ""
        }

        private fun move(by: Int) {
            val current = scene.frames.indexOfFirst { it.index == frame?.index }
            val target = scene.frames.getOrNull(current + by) ?: return
            held = target
            if (!planeSelected) clearSceneSelection()
            tab(false)
        }

        private fun tab(showPlanes: Boolean) {
            planes = showPlanes
            list.scrollTo(0, 0)
            update()
        }

        private fun choose(id: String, plane: Boolean) {
            val current = frame
            val items = if (plane) scene.planes else current?.objects ?: return
            val item = items.firstOrNull { it.id == id } ?: return
            if (!plane) held = current
            planes = plane
            selectSceneItem(if (plane) null else (current?.index ?: return), item)
            update()
        }

        fun update() {
            if (asking && planes && chosen == null && planeSelected) leaveQuestions()
            history.visibility = if (asking || planes) View.GONE else View.VISIBLE
            content.visibility = if (asking) View.GONE else View.VISIBLE
            val box = scene.boxes
            val editable = !asking && !planes && last?.scanning == true && box != null &&
                (held == null || (box.id != null && box.id.toString() == sceneSelection))
            edit.visibility = if (editable) View.VISIBLE else View.GONE
            edit.set(if (box?.id == null) "Boxes" else "Edit box", PanelIcon.SHOW, ButtonFill.NORMAL)
            clear.visibility = if (editable) View.GONE else content.visibility
            ask.visibility = content.visibility
            askView.visibility = if (asking) View.VISIBLE else View.GONE
            guide.visibility = askView.visibility
            val selected = frame
            val current = scene.frames.indexOfFirst { it.index == selected?.index }
            val scanning = last?.scanning == true
            previous.isEnabled = current > 0
            next.isEnabled = current in 0 until scene.frames.lastIndex
            freeze.isEnabled = selected != null && (scanning || held != null)
            freeze.set(when {
                held == null -> "Freeze"
                scanning -> "Go live"
                else -> "Latest"
            }, if (held == null) PanelIcon.KEYFRAMES else PanelIcon.RESET, ButtonFill.NORMAL)
            val label = when {
                selected == null -> "Scene"
                held != null -> "Frozen · Frame ${selected.index}"
                scanning -> "Live · Frame ${selected.index}"
                else -> "Frame ${selected.index}"
            }
            set(status, if (asking) listOf("On this device", chosen?.label, if (planes) "Room map" else label)
                .filterNotNull().joinToString("  ·  ")
            else if (planes && scene.roomSurfaces.isNotEmpty()) scene.roomIssue ?: RoomSummary(scene.roomSurfaces).short
            else listOf(label, scene.status).filter { it.isNotBlank() }.joinToString("  ·  "))
            val objects = selected?.objects.orEmpty()
            val items = if (planes) scene.planes else objects
            val item = items.firstOrNull { planes == planeSelected && it.id == sceneSelection }
            val regular = ButtonFill.NORMAL
            val active = ButtonFill.PRIMARY
            objectsTab.set("Objects ${objects.size}", PanelIcon.KEYFRAMES, if (planes) regular else active)
            planesTab.set("Planes ${scene.planes.size}", PanelIcon.APP, if (planes) active else regular)
            // Room planes have no image projection. Keep the numbered preview paired with its own list.
            image.visibility = if (!planes && (selected?.preview != null || objects.any { it.bbox != null })) View.VISIBLE else View.GONE
            image.show(if (planes) null else selected, if (planeSelected) null else sceneSelection)
            val showMap = planes && scene.roomSurfaces.isNotEmpty()
            map.visibility = if (showMap) View.VISIBLE else View.GONE
            mapLegend.visibility = if (showMap && !asking) View.VISIBLE else View.GONE
            if (showMap) {
                map.show(scene.roomSurfaces, scene.viewer, item?.id,
                    if (scene.syncPlaced) scene.roomNorth else Vec3.Z, scene.syncMarks)
                set(mapLegend, when {
                    map.northDegrees == null -> "Local N unavailable   ·   F floor   ·   C ceiling"
                    scene.syncPlaced -> "Local N = sync arrow   ·   F floor   ·   C ceiling"
                    else -> "Local N = Quest forward   ·   F floor   ·   C ceiling"
                })
            } else map.show(emptyList(), null, null)
            val fullText = image.visibility == View.GONE && !showMap
            val detailHeight = if (fullText) MATCH else ui.px(66f)
            if (detail.layoutParams.height != detailHeight) detail.layoutParams = ui.rowParams(66f).apply {
                height = detailHeight
            }
            detail.maxLines = if (fullText) 8 else 3
            set(detail, when {
                item != null -> listOfNotNull(item.label, item.detail,
                    if (scanning && !planes && held != null) "Go live to select in the room." else null)
                    .filter { it.isNotBlank() }.joinToString("\n")
                showMap -> RoomSummary(scene.roomSurfaces).guidance + "\nSelect a plane to highlight it."
                planes -> if (items.isEmpty()) "No room planes available." else "Look at a box or plane and press A. Or choose a plane here."
                selected == null -> if (scanning) "Waiting for a camera frame…" else "Start a scan to see objects."
                scanning && held != null -> "Frozen frame for review. Go live to select objects in the room."
                objects.isEmpty() -> "No objects in this frame."
                scanning && held == null -> "Estimated 3D boxes. Look at a box and press A or select it here."
                else -> "Tap a box or choose an object from the list."
            })
            val ids = items.map { it.id to it.label }
            if (listed != ids || listedPlanes != planes) {
                listed = ids
                listedPlanes = planes
                entries.removeAllViews()
                val plane = planes
                ids.forEachIndexed { index, (id, name) ->
                    entries.addView(ui.button("${index + 1} · $name", PanelIcon.SHOW) { choose(id, plane) },
                        ui.rowParams(Dimen.SMALL, top = if (index == 0) 0f else 14f))
                }
            }
            items.forEachIndexed { index, row ->
                val chosen = row == item
                (entries.getChildAt(index) as PanelButton).set("${index + 1} · ${row.label}",
                    if (chosen) PanelIcon.CHECK else PanelIcon.SHOW, if (chosen) active else regular)
            }
            clear.isEnabled = sceneSelection != null
            stop.visibility = if (scanning) View.VISIBLE else View.GONE
            load.visibility = if (!asking && !scanning && scene.roomAction != null) View.VISIBLE else View.GONE
            if (asking) updateVoice() else {
                voice.visibility = View.GONE
                export.visibility = View.GONE
            }
            load.isEnabled = last?.saving != true && last?.withdrawing != true
            scene.roomAction?.let { load.set(it, PanelIcon.APP, ButtonFill.NORMAL) }
        }
    }

    // ── Withdraw ────────────────────────────────────────────────────────────────────────────────────────────

    /** The first press arms Withdraw; a second within [ARM_MS] withdraws. */
    private fun onWithdrawPressed() {
        val now = clockMs()
        if (armedAtMs != NOT_ARMED && now - armedAtMs <= ARM_MS) {
            armedAtMs = NOT_ARMED
            renderWithdraw()
            actions.onWithdraw()
        } else {
            armedAtMs = now
            renderWithdraw()
        }
    }

    private fun disarm() {
        if (mapsArmedAtMs != NOT_ARMED) {
            mapsArmedAtMs = NOT_ARMED
            renderMaps()
        }
        if (armedAtMs == NOT_ARMED) return
        armedAtMs = NOT_ARMED
        renderWithdraw()
    }

    /** Withdraw in Unity's caution tone, or, armed, in the danger colour asking to be pressed again. */
    private fun renderWithdraw() {
        val button = withdrawButton ?: return
        if (armedAtMs != NOT_ARMED) {
            button.set(CONFIRM_WITHDRAW, PanelIcon.WITHDRAW, ButtonFill.DANGER)
        } else {
            button.set(WITHDRAW, PanelIcon.WITHDRAW, ButtonFill.CAUTION)
        }
        button.isEnabled = last?.canWithdraw == true
    }

    /** A local map exists nowhere else, so its delete is pressed twice within [ARM_MS] as well. */
    private fun onDeleteMapsPressed() {
        val confirmed = mapsArmedAtMs != NOT_ARMED && clockMs() - mapsArmedAtMs <= ARM_MS
        mapsArmedAtMs = if (confirmed) NOT_ARMED else clockMs()
        renderMaps()
        if (confirmed) actions.onDeleteLocalMaps()
    }

    private fun renderMaps() {
        val maps = last?.localMaps ?: 0
        if (mapsArmedAtMs != NOT_ARMED && (maps == 0 || clockMs() - mapsArmedAtMs > ARM_MS)) mapsArmedAtMs = NOT_ARMED
        set(mapsLine, if (maps == 0) "None on this headset" else "$maps on this headset")
        val button = mapsButton ?: return
        if (mapsArmedAtMs != NOT_ARMED) button.set(CONFIRM_DELETE_MAPS, PanelIcon.CLOSE, ButtonFill.DANGER)
        else button.set(DELETE_MAPS, PanelIcon.CLOSE, ButtonFill.NORMAL)
        button.isEnabled = maps > 0
    }

    internal fun releaseAnchor() {
        if (anchored) setAnchor(false)
    }

    private fun setAnchor(lock: Boolean) {
        anchored = lock
        anchorButton?.apply {
            set(if (lock) "Return menu to wrist" else "Lock menu here", PanelIcon.ANCHOR,
                if (lock) ButtonFill.PRIMARY else ButtonFill.NORMAL)
            isSelected = lock
        }
        renderWrist(shownWrist, last?.stylusHand)
        last?.let(::renderNotice)
    }

    private fun moveMenu(choice: Hand) {
        releaseAnchor()
        if (shownWrist == choice) return
        renderWrist(choice, last?.stylusHand)
        actions.onPanelWristChanged(choice)
    }

    private fun renderWrist(choice: Hand, stylusHand: Hand?) {
        shownWrist = choice
        quickHand?.apply {
            val to = PanelHands.holding(stylusHand, choice).panel.opposite
            set(to.of("Left hand", "Right hand"), PanelIcon.SWAP, ButtonFill.NORMAL)
            val action = "Move menu to ${to.word} hand"
            if (contentDescription != action) contentDescription = action
            isEnabled = stylusHand == null
        }
        for ((option, button) in wristButtons) {
            val chosen = option == choice
            button.set(
                wristLabel(option), if (chosen) PanelIcon.CHECK else PanelIcon.SETTINGS,
                if (chosen) ButtonFill.PRIMARY else ButtonFill.NORMAL,
            )
            button.isSelected = chosen
        }
        val hands = PanelHands.holding(stylusHand, choice)
        set(wristHint, if (anchored) {
            "Menu locked here. Tap the anchor to return it to your ${hands.panel.word} wrist."
        } else if (stylusHand != null) {
            "While using MX Ink, the panel follows your ${hands.panel.word} wrist."
        } else {
            "Raise your ${choice.word} wrist. Use your ${hands.pressing.word} hand to tap or point and pinch."
        })
    }

    private fun wristLabel(hand: Hand) = hand.of("Left wrist", "Right wrist")

    // ── The Stylus row ──────────────────────────────────────────────────────────────────────────────────────

    /** A press on the Stylus row: another choice is shown at once and handed on; the one shown already does nothing. */
    private fun chooseStylus(choice: Stylus) {
        if (choice == shownStylus) return
        renderStylus(choice)
        actions.onStylusChanged(choice)
    }

    /**
     * The Stylus row showing [choice]: its button in the accent fill with a tick, and selected for accessibility; the
     * others plain with their own icons. The state does not rest on colour alone.
     */
    private fun renderStylus(choice: Stylus) {
        shownStylus = choice
        for ((option, button) in stylusButtons) {
            val chosen = option == choice
            button.set(
                STYLUS_LABELS.getValue(option),
                if (chosen) PanelIcon.CHECK else stylusIcon(option),
                if (chosen) ButtonFill.PRIMARY else ButtonFill.NORMAL,
            )
            button.isSelected = chosen
        }
    }

    private fun stylusIcon(option: Stylus) = if (option == Stylus.OFF) PanelIcon.CLOSE else PanelIcon.STYLUS

    /** The line under the Stylus row ([mxInkLine]): shown only while the MX Ink layer has found the stylus in a hand. */
    private fun renderMxInk(s: Snapshot) {
        val view = mxInkFoundLine ?: return
        val line = mxInkLine(s.stylus, s.mxInkFound, s.panelWrist)
        set(view, line ?: "")
        view.visibility = if (line == null) View.GONE else View.VISIBLE
    }

    // ── The account page ────────────────────────────────────────────────────────────────────────────────────

    private fun renderAccount(a: Account) {
        val v = accountViews ?: return
        val l = v.layout
        val code = a.code != null
        l.showingCode = code
        for (view in listOf(l.code, l.codeBeside, l.address, l.uri, l.countdown, l.qr)) view.visibility = if (code) View.VISIBLE else View.GONE
        l.headline.visibility = if (code) View.GONE else View.VISIBLE
        set(l.code, a.code ?: "")
        set(l.codeBeside, a.code ?: "")
        set(l.uri, a.uri ?: "")
        set(l.countdown, a.countdown ?: "")
        set(l.headline, a.headline)
        l.headline.setTextColor(if (a.problem) Theme.CAUTION_TEXT else Theme.TITLE)
        set(l.status, a.status)
        l.qr.payload = a.qr
        if (a.underWay) v.cancel.set("Cancel", PanelIcon.CLOSE, ButtonFill.NORMAL) else v.cancel.set("Back", PanelIcon.BACK, ButtonFill.NORMAL)
        v.newCode.visibility = if (a.offerCode) View.VISIBLE else View.GONE
        v.newCode.isEnabled = a.canAskForCode && a.canChange
        // Four columns while Use browser is offered, three otherwise; a button not offered leaves its column empty.
        v.row.columns = if (a.offerBrowser) 4 else 3
        v.browser.visibility = if (a.offerBrowser) View.VISIBLE else View.GONE
        v.row.place(v.signOut, if (a.offerBrowser) 3 else 2)
        v.signOut.visibility = if (a.offerSignOut) View.VISIBLE else View.GONE
        v.signOut.isEnabled = a.canChange
        v.row.place(v.pair, if (a.offerBrowser) 3 else 2)
        v.pair.visibility = if (!a.offerSignOut) View.VISIBLE else View.GONE
        v.pair.isEnabled = a.canChange && last?.canOpenPairing == true
    }

    // ── Pages ───────────────────────────────────────────────────────────────────────────────────────────────

    /** The title band: the page's icon and name, and the badge at the right, as Unity's `ScanStatusView` puts it. */
    private fun header(ui: Ui): View {
        val context = ui.context
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val icon = IconDrawable(PanelIcon.APP, Theme.ACCENT).also { titleIcon = it }
        header.addView(View(context).apply { background = icon }.also { titleMark = it },
            LinearLayout.LayoutParams(ui.px(Dimen.TITLE_ICON), ui.px(Dimen.TITLE_ICON)).apply {
                marginEnd = ui.px(Dimen.TITLE_ICON_GAP)
            })
        val name = ui.text("", Type.TITLE, Theme.TITLE, bold = true).apply {
            maxLines = 2
            includeFontPadding = false
            gravity = Gravity.CENTER_VERTICAL
            // A long title gets smaller, down to 65 % as Unity's, rather than run under the badge.
            ui.autoSize(this, Type.TITLE * 0.65f, Type.TITLE)
        }.also { title = it }
        header.addView(
            name,
            LinearLayout.LayoutParams(0, MATCH, 1f).apply {
                marginEnd = ui.px(8f)
            },
        )
        val help = ui.button("Help", PanelIcon.DETAILS) { show(Page.CONTROLS) }.apply { textOnly = true }
        quickHelp = help
        header.addView(help, LinearLayout.LayoutParams(ui.px(58f), MATCH))
        val swap = ui.button("Right hand", PanelIcon.SWAP) {
            if (last?.stylusHand == null) moveMenu(shownWrist.opposite)
        }
        quickHand = swap
        val ai = ui.button("AI model", PanelIcon.COMPANION) { openModels() }.also { askModels = it }
        header.addView(ai, LinearLayout.LayoutParams(ui.px(118f), MATCH))
        header.addView(swap, LinearLayout.LayoutParams(ui.px(122f), MATCH).apply { marginStart = ui.px(Dimen.GAP) })
        val pill = GlassKey(ui.pxF(1f), ui.pxF(Dimen.BADGE_H / 2)).apply {
            setColor(Theme.IDLE)
        }.also { badgeFill = it }
        val state = ui.text("READY", Type.BODY, Theme.PRIMARY_TEXT, bold = true).apply {
            gravity = Gravity.CENTER
            maxLines = 1
            includeFontPadding = false
            background = pill
            // Unity's longest, NOT FINALIZED, fits at full size; anything longer gets smaller rather than wraps.
            ui.autoSize(this, Type.STATUS_MIN, Type.BODY)
        }.also { badge = it }
        header.addView(state, LinearLayout.LayoutParams(ui.px(Dimen.BADGE_W), ui.px(Dimen.BADGE_H)).apply {
            marginStart = ui.px(14f)
        })
        val lock = ui.button("Lock menu here", PanelIcon.ANCHOR) { setAnchor(!anchored) }
        anchorButton = lock
        header.addView(lock, LinearLayout.LayoutParams(ui.px(54f), MATCH).apply { marginStart = ui.px(14f) })
        setAnchor(anchored)
        return header
    }

    /** Keep Start and Stop in the same left square, independent of map and sync availability. */
    private fun mainPage(ui: Ui): View {
        val context = ui.context
        val page = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        val overview = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutDirection = View.LAYOUT_DIRECTION_LTR
        }
        val counts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        overview.addView(RoomMapView(context).apply {
            contentDescription = "Live room map"
            visibility = View.GONE
            setOnClickListener {
                show(Page.SCENE)
                scenePage?.showMap()
            }
            walkMap = this
        }, ui.mapColumn())
        overview.addView(counts, LinearLayout.LayoutParams(0, MATCH, 1f))
        fun statusRow(label: String, icon: PanelIcon, bold: Boolean = false, lines: Int = 1): Row {
            val light = IconDrawable(icon, Theme.IDLE)
            val row = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            row.addView(View(context).apply { background = light }, LinearLayout.LayoutParams(ui.px(Dimen.ROW_ICON), ui.px(Dimen.ROW_ICON)))
            val heading = ui.text(label, Type.SMALL, Theme.TITLE, bold = true).apply {
                maxLines = 1
                includeFontPadding = false
            }
            row.addView(
                heading,
                LinearLayout.LayoutParams(ui.px(84f), WRAP).apply { marginStart = ui.px(Dimen.TITLE_GAP) },
            )
            val value = ui.text("", Type.BODY, Theme.BODY, bold = bold).apply {
                maxLines = lines
                includeFontPadding = false
                ellipsize = TextUtils.TruncateAt.END
                gravity = Gravity.CENTER_VERTICAL
                // A long value gets smaller, as Unity's, but not below the status text's least size; then it loses its end.
                ui.autoSize(this, Type.STATUS_MIN, Type.BODY)
            }
            row.addView(value, LinearLayout.LayoutParams(0, MATCH, 1f).apply { marginStart = ui.px(Dimen.VALUE_GAP) })
            counts.addView(row, ui.rowParams(if (lines == 1) 40f else 52f))
            return Row(row, light, heading, value)
        }
        headline = ui.text("", Type.CODE_BESIDE, Theme.TITLE, bold = true).apply {
            maxLines = 3
            includeFontPadding = false
            gravity = Gravity.CENTER_VERTICAL
            ui.autoSize(this, Type.BODY, Type.CODE_BESIDE)
            counts.addView(this, ui.rowParams(80f))
        }
        page.addView(overview, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(Dimen.NOTICE_GAP) })
        progressRow = statusRow("Frames", PanelIcon.KEYFRAMES, lines = 2)
        roomRow = statusRow("Local map", PanelIcon.APP, lines = 2).also { it.view.visibility = View.GONE }
        tagRow = statusRow("Tags", PanelIcon.SHOW, bold = true).also { row ->
            row.view.visibility = View.GONE
            row.view.setOnClickListener {
                disarm()
                val item = nextLiveObject() ?: return@setOnClickListener
                val frame = last?.scene?.frames?.lastOrNull() ?: return@setOnClickListener
                selectSceneItem(frame.index, item)
            }
        }
        val lines = ui.text("", Type.NOTICE, Theme.BODY).apply {
            maxLines = NOTICE_LINES
            ellipsize = TextUtils.TruncateAt.END
            ui.autoSize(this, Type.STATUS_MIN, Type.NOTICE)
        }.also { notice = it }
        counts.addView(lines, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(Dimen.NOTICE_GAP) })
        val start = ui.button("Start scan", PanelIcon.RECORD, ButtonFill.PRIMARY) {
            when {
                last?.scanning == true -> stopFromShortcut()
                last?.startIssue == StartIssue.SERVER -> {
                    if (last?.canOpenPairing == true && last?.canClearAddress == false) actions.onOpenPairing()
                    else show(Page.SETTINGS)
                }
                last?.startIssue == StartIssue.CALIBRATION -> show(Page.DETAILS)
                last?.canEnableCamera == true -> actions.onEnableCamera()
                last?.canStart == true -> actions.onStartCapture()
            }
        }.also { startStop = it }
        // Same square and same absolute hit area in every capture state. Size in pixels once
        // so fractional display densities cannot leave the lower row outside its parent.
        val gap = ui.px(16f)
        val rowHeight = ui.px(Dimen.BUTTON)
        val side = rowHeight * 2 + gap
        val controls = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutDirection = View.LAYOUT_DIRECTION_LTR
            addView(start, LinearLayout.LayoutParams(side, side))
        }
        val tools = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        controls.addView(tools, LinearLayout.LayoutParams(0, MATCH, 1f).apply { leftMargin = gap })
        tools.addView(
            ui.grid(
                ui.button("Scene", PanelIcon.APP) {
                    if (last?.savedWalk == true && planeSelected) clearSceneSelection()
                    show(Page.SCENE)
                }.also { sceneButton = it } to GridRow.Cell(0),
                ui.button("Load room", PanelIcon.APP) {
                    val s = last ?: return@button
                    if (s.scene.roomLoaded) {
                        show(Page.SCENE)
                        scenePage?.showMap()
                    } else if (!s.scanning && !s.saving && !s.withdrawing && s.scene.roomAction != null) {
                        actions.onLoadRoom()
                    }
                }.also { roomButton = it } to GridRow.Cell(1),
                ui.button("Ask", PanelIcon.COMPANION, onClick = ::openAskShortcut).also { companionButton = it } to GridRow.Cell(2),
            ), LinearLayout.LayoutParams(MATCH, rowHeight),
        )
        tools.addView(
            ui.grid(
                ui.button("Details", PanelIcon.DETAILS) {
                    val scene = last?.takeIf { it.scanning }?.scene
                    when {
                        scene == null -> show(Page.DETAILS)
                        scene.syncStep > 0 && scene.syncPlaced -> actions.onResetSync(remove = true)
                        scene.syncStep == 2 -> actions.onResetSync(remove = false)
                        scene.syncStep > 0 || scene.boxes == null -> show(Page.DETAILS)
                        else -> show(Page.EDIT)
                    }
                }.also { toolsButton = it } to GridRow.Cell(0),
                ui.button("Settings", PanelIcon.SETTINGS) { show(Page.SETTINGS) }
                    .also { settingsButton = it } to GridRow.Cell(1),
                ui.button("Sync point", PanelIcon.SHOW) { actions.onSyncPoint() }.apply {
                    visibility = View.GONE
                    syncButton = this
                } to GridRow.Cell(1),
                ui.text("Press B to save", Type.SMALL, Theme.BODY, bold = true).apply {
                    gravity = Gravity.CENTER
                    visibility = View.GONE
                    stopHint = this
                } to GridRow.Cell(1),
                columns = 2,
            ), LinearLayout.LayoutParams(MATCH, rowHeight).apply { topMargin = gap },
        )
        page.addView(controls, LinearLayout.LayoutParams(MATCH, side).apply { topMargin = gap })
        return page
    }

    /** A reference on the headset, so a first-time user can check the mappings before opening the camera. */
    private fun controlsPage(ui: Ui): View {
        val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        fun row(action: String, controller: String, hand: String, heading: Boolean = false) {
            val line = LinearLayout(ui.context).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutDirection = View.LAYOUT_DIRECTION_LTR
            }
            fun cell(value: String, weight: Float, bold: Boolean = false) {
                val color = if (heading) Theme.ACCENT else if (bold) Theme.TITLE else Theme.BODY
                line.addView(ui.text(value, Type.SMALL, color, heading || bold).apply {
                    gravity = Gravity.CENTER_VERTICAL
                }, LinearLayout.LayoutParams(0, MATCH, weight))
            }
            cell(action, .29f, bold = true)
            cell(controller, .30f)
            cell(hand, .41f)
            column.addView(line, ui.rowParams(32f))
        }
        row("Action", "Controller", "Hand", heading = true)
        row("Select", "Trigger", "Tap or point and pinch")
        row("Start scan", "Left X", "Swipe forward twice")
        row("Stop & save", "Right B", "Swipe back twice")
        row("Open Ask", "Left Y", "Tap thumb twice")
        row("Start + room", "Hold right A", "Tap or pinch on review")
        row("Floor mark", "A or trigger", "Pinch at the ready ring")
        column.addView(ui.text(
            "Tap the anchor to lock the menu here. Tap again to follow your wrist. " +
                "Left hand or Right hand moves it to that side.\n" +
                "Raise a controller to see its labels. Pinch thumb to index to select.\n" +
                "Make a loose fist away from the menu. Swipe or tap your thumb twice on your curled index finger within 0.9 seconds.",
            Type.SMALL, Theme.BODY,
        ), LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.NOTICE_GAP) })
        column.addView(ui.text(
            "Try a shortcut here. No action will run.", Type.SMALL, Theme.ACCENT, bold = true,
        ).also { practiceLine = it }, ui.rowParams(32f, top = Dimen.NOTICE_GAP))
        return ui.subPage(column) { show(controlsReturn) }
    }

    /** On Main the prompt expires with the first gesture. Controls only reports
     * what the recognizer saw. No callbacks into the capture or voice actions. */
    internal fun thumbFeedback(recognizer: HandShortcuts, hand: Hand, blocked: String?) {
        shortcutPrompt = if (page == Page.MAIN && blocked == null) recognizer.pending?.prompt else null
        if (page != Page.CONTROLS) return
        val text = blocked ?: when (recognizer.result) {
            HandShortcuts.Result.FIRST -> "1 of 2 · " + recognizer.detected?.title + " · Repeat now"
            HandShortcuts.Result.RECOGNIZED -> "2 of 2 · " + recognizer.detected?.title + " recognized"
            HandShortcuts.Result.TOO_FAST -> "Slow down. Release between gestures."
            HandShortcuts.Result.TIMEOUT -> "Try twice within 0.9 seconds."
            HandShortcuts.Result.WRONG_HAND -> "Use your " + hand.word + " hand."
            HandShortcuts.Result.UNSUPPORTED -> "Try a forward or back swipe, or a thumb tap."
            else -> return
        }
        set(practiceLine, text)
    }

    /**
     * Settings: the server and the Companion Account (Unity's Settings has its "Companion Account" entry), the local
     * dataset, the stylus, and the splat viewer, each control a hand's target apart. Under the address, the Scan server in
     * use and where its address came from (the account's, or the typed one, and why), with Clear for the typed address.
     * The Stylus row is three buttons side by side, Off, Right hand and Left hand, under a line that says what it is for:
     * the chosen one filled in the accent with a tick in place of its icon, so the choice reads by its icon as well as its
     * colour ([renderStylus]). Under the buttons, while the MX Ink layer has found the stylus in a hand, a line says which
     * ([mxInkLine]).
     */
    private fun settingsPage(ui: Ui, settings: AppSettings): View {
        val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        fun label(text: String) = ui.text(text, Type.SMALL, Theme.BODY)
        fun note(text: String) = ui.text(text, Type.SMALL, Theme.NOTICE)
        fun heading(title: String) = ui.text(title, Type.STATUS_MIN, Theme.ACCENT, bold = true).apply {
            isAccessibilityHeading = true
            letterSpacing = .08f
            includeFontPadding = false
            gravity = Gravity.CENTER_VERTICAL
        }
        column.addView(ui.grid(
            heading("SETTING") to GridRow.Cell(0),
            heading("CURRENT") to GridRow.Cell(1),
            heading("ACTION").apply { gravity = Gravity.CENTER } to GridRow.Cell(2),
        ), ui.rowParams(24f))
        val who = label("").also { signInLine = it }
        val account = ui.button("Manage", PanelIcon.ACCOUNT) {
            openAccount(Page.SETTINGS)
            if (last?.account?.offerSignOut == false) actions.onOpenAccount()
        }.also { settingsAccount = it }
        val pair = ui.button("Scan QR", PanelIcon.CAMERA, ButtonFill.PRIMARY) {
            if (last?.canOpenPairing == true) actions.onOpenPairing()
        }.also { settingsPair = it }
        val join = ui.button("Join room", PanelIcon.APP) {
            if (last?.account?.offerSignOut == true && settingsJoin?.isEnabled == true) show(Page.JOIN)
        }.also { settingsJoin = it }
        column.addView(ui.setting("Account", PanelIcon.ACCOUNT, who, account))
        column.addView(ui.setting("AI model", PanelIcon.COMPANION, label("").also { modelValue = it },
            ui.button("Choose", PanelIcon.COMPANION) { openModels() }.also { modelButton = it }))
        settingsPairRow = ui.setting("Portal", PanelIcon.CAMERA, label("Scan a sign-in QR"), pair).also { column.addView(it) }
        val room = label("").also { settingsRoom = it }
        settingsJoinRow = ui.setting("Room", PanelIcon.APP, room, join).also { column.addView(it) }
        lateinit var serverRow: View
        fun revealServer() { settingsScroll?.scrollTo(0, serverRow.top) }
        // A rejected edit leaves the saved destination in use. Keep that line visible alongside the reason.
        val error = ui.text("", Type.SMALL, Theme.CAUTION_TEXT).apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val recover = ui.button("Recover guest scan", PanelIcon.KEYFRAMES) {
            if (page != Page.SETTINGS) return@button
            if (ServerAddress.parse(settings.serverAddress) !is ServerAddress.Parsed.Ok) {
                error.text = "Save the original server address before recovering a guest scan."
                error.visibility = View.VISIBLE
                revealServer()
            } else {
                actions.onOpenGuestRecovery()
            }
        }.also { recoverGuest = it }
        settingsRecoveryRow = ui.setting("Recovery", PanelIcon.KEYFRAMES, label("Guest scans on this headset"), recover)
            .also { column.addView(it) }
        wristButtons = Hand.entries.map { choice ->
            choice to ui.button(wristLabel(choice), PanelIcon.SETTINGS) {
                moveMenu(choice)
            }
        }
        fun wrist(hand: Hand) = wristButtons.single { it.first == hand }.second
        column.addView(ui.setting("Menu wrist", PanelIcon.SETTINGS, wrist(Hand.LEFT), wrist(Hand.RIGHT),
            note("").also { wristHint = it }))
        renderWrist(settings.panelWrist, settings.stylus.hand)
        val names = com.companionintelligence.local.LocalNames.get(ui.context)
        val modeLabel = label(settings.walkMode.title)
        val modeHint = note(settings.walkMode.hint)
        val change = ui.button("Change", PanelIcon.SETTINGS) {
            val next = WalkMode.entries[(settings.walkMode.ordinal + 1) % WalkMode.entries.size]
            actions.onWalkMode(next)
            refreshWalkMode?.invoke()
        }
        column.addView(ui.setting("Scan mode", PanelIcon.RECORD, modeLabel, change, modeHint))
        column.addView(ui.setting("Local maps", PanelIcon.KEYFRAMES, label("").also { mapsLine = it },
            ui.button(DELETE_MAPS, PanelIcon.CLOSE) { onDeleteMapsPressed() }.also { mapsButton = it }, note(MAPS_HINT)))
        renderMaps()
        val downloadLabel = label(names.status())
        fun modelAction() = if (names.action() == "Download") "Get Gemma" else "${names.action()} Gemma"
        val download = ui.button(modelAction(), PanelIcon.CAMERA) { names.manage() }
        column.addView(ui.setting("Gemma 4", PanelIcon.CAMERA, downloadLabel, download,
            note("Optional local names. Downloads from Hugging Face, best on Wi-Fi. Detection works without it.")))
        refreshWalkMode = {
            modeLabel.text = settings.walkMode.title
            modeHint.text = settings.walkMode.hint
            change.isEnabled = last?.scanning != true && last?.saving != true
            downloadLabel.text = names.status()
            download.set(modelAction(), PanelIcon.CAMERA, ButtonFill.NORMAL)
            download.isEnabled = last?.scanning != true
        }
        val address = ui.field(settings.serverAddress, "https://scan.example.org").apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, Type.SMALL)
            contentDescription = "Typed Scan server address"
        }
        address.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) { error.visibility = View.GONE }
        })
        val save = ui.button("Save", PanelIcon.CHECK) {
            val text = address.text.toString()
            val parsed = ServerAddress.parse(text)
            if (text.isNotBlank() && parsed is ServerAddress.Parsed.Refused) {
                error.text = "Not saved. ${parsed.reason}"
                error.visibility = View.VISIBLE
            } else {
                actions.onSaveAddress(text)
            }
            // The address can sit at the lower edge. Show the result and the active destination together.
            revealServer()
        }
        serverRow = ui.setting("Scan server", PanelIcon.SERVER, address, hint = error)
        column.addView(serverRow)
        val inUse = note("").also { serverInUseLine = it }
        val clear = ui.button("Clear", PanelIcon.CLOSE) {
            address.setText("")
            actions.onSaveAddress("")
        }.also { clearButton = it }
        column.addView(ui.setting("Typed address", PanelIcon.UPLOAD, clear, save, inUse))
        column.addView(ui.setting("Capture", PanelIcon.RECORD,
            ui.check("Keep raw photos locally (YUV, about 5\u00a0MB/s)", settings.recordLocalDataset) {
                actions.onRecordDatasetChanged(it)
            },
        ))
        column.addView(ui.setting("Recognition", PanelIcon.CAMERA,
            ui.check(IDENTIFY_SETTING, settings.identifyOnPinch) { actions.onIdentifyOnPinchChanged(it) },
            hint = note(IDENTIFY_HINT),
        ))
        column.addView(ui.setting(STYLUS_TITLE, PanelIcon.STYLUS, label("Logitech MX Ink"), hint = note(STYLUS_ROW)))
        stylusButtons = Stylus.entries.map { option ->
            option to ui.button(STYLUS_LABELS.getValue(option), stylusIcon(option)) { chooseStylus(option) }
        }
        column.addView(
            ui.grid(*stylusButtons.mapIndexed { i, (_, button) -> button to GridRow.Cell(i) }.toTypedArray()),
            ui.rowParams(Dimen.SMALL, top = Dimen.GAP / 2),
        )
        renderStylus(settings.stylus)
        mxInkFoundLine = ui.text("", Type.SMALL, Theme.BODY).apply { visibility = View.GONE }.also {
            column.addView(it, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.GAP) })
        }
        val splatInput = ui.field(settings.splatInput, "File or HTTPS URL").apply {
            contentDescription = "Splat file name or HTTPS URL"
        }
        column.addView(ui.setting("Splat", PanelIcon.KEYFRAMES, splatInput,
            ui.button("Download", PanelIcon.DOWNLOAD) { actions.onLoadSplat(splatInput.text.toString()) },
        ))
        column.addView(ui.setting("Visibility", PanelIcon.SHOW,
            ui.button("Show splat", PanelIcon.SHOW) { actions.onShowLocalSplat() },
            ui.button("Hide splat", PanelIcon.HIDE) { actions.onHideSplat() },
            note("").also { splatNote = it },
        ))
        column.addView(ui.setting("Orientation", PanelIcon.RESET,
            ui.check("Mirror Z for right-handed splats", settings.mirrorSplat) { actions.onMirrorChanged(it) },
        ))
        settings.diagnostics?.let { reports ->
            column.addView(ui.setting("Diagnostics", PanelIcon.DETAILS,
                ui.check("Share error codes with Sentry on this headset", reports.enabled) { reports.enabled = it },
                hint = note(
                    "Optional. Sentry receives the error type, app build, time and network IP. " +
                        "Scan photos, room data and account details stay out of reports. Turn off here at any time.",
                ),
            ))
        }
        column.addView(ui.setting("Privacy policy", PanelIcon.DETAILS, label("https://ci.computer/privacy/companion-scan")))
        column.addView(ui.setting("Your account", PanelIcon.ACCOUNT, label("Manage or delete your account\nhttps://hub.ci.computer/user-settings")))
        column.addView(ui.setting("Delete data", PanelIcon.CLOSE, label("Request data deletion\nsupport@companionintelligence.com")))
        column.addView(ui.setting("Licences", PanelIcon.DETAILS, label("Third-party notices"),
            ui.button("Read licences", PanelIcon.DETAILS) { show(Page.LICENCES) },
        ))
        val shortcuts = ui.grid(
            ui.button("Back", PanelIcon.BACK) { show(Page.MAIN) } to GridRow.Cell(0),
            ui.button("Controls", PanelIcon.SETTINGS) { show(Page.CONTROLS) } to GridRow.Cell(1),
            ui.button("Server", PanelIcon.SERVER, onClick = ::revealServer) to GridRow.Cell(2),
        )
        return ui.scrollPage(column, shortcuts).also { settingsScroll = column.parent as ScrollView }
    }

    /** Read only the packaged notices, including Meta's original HTML. Never open a browser or an external link. */
    private fun licencesPage(ui: Ui): View {
        val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        val heading = ui.section("Select a document")
        val body = ui.text(
            "Scan for Quest uses the Meta Spatial SDK, Project Nayuki’s QR generator and ZXing’s QR reader.",
            Type.SMALL,
            Theme.BODY,
        )
        fun document(label: String, title: String, file: String) = ui.button(label, PanelIcon.DETAILS) {
            heading.text = title
            body.text = "Opening…"
            // Parsing the SDK's long HTML notice should not stall hand tracking or replace a newer selection.
            val request = Any()
            body.tag = request
            java.util.concurrent.ForkJoinPool.commonPool().execute {
                val text = try {
                    val raw = ui.context.assets.open(file).bufferedReader().use { it.readText() }
                    if (file.endsWith(".html")) {
                        Html.fromHtml(raw.substringAfter("<body>"), Html.FROM_HTML_MODE_COMPACT).toString()
                    } else raw
                } catch (_: java.io.IOException) {
                    "This build lacks the document. Request a copy from support@companionintelligence.com."
                }
                body.post { if (body.tag === request) body.text = text }
            }
        }
        column.addView(
            ui.grid(
                document("App", "Companion Scan", "LICENSE.txt") to GridRow.Cell(0),
                document("Libraries", "Third-party notices", "THIRD-PARTY-NOTICES.txt") to GridRow.Cell(1),
                document("Meta SDK", "Meta Spatial SDK notices", "META-SPATIAL-SDK-NOTICES.html") to GridRow.Cell(2),
            ),
            ui.rowParams(Dimen.SMALL),
        )
        column.addView(heading)
        column.addView(body)
        return ui.subPage(column) { show(Page.SETTINGS) }
    }

    /** Details: every status line, label and value, for when the main page's short values are not enough. */
    private fun detailsPage(ui: Ui): View {
        val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        detailRows = DETAILS.mapIndexed { i, label ->
            val row = LinearLayout(ui.context).apply { orientation = LinearLayout.HORIZONTAL }
            row.addView(ui.text(label, Type.SMALL, Theme.TITLE, bold = true), LinearLayout.LayoutParams(ui.px(Dimen.LABEL_WIDTH), WRAP))
            val value = ui.text("", Type.SMALL, if (label == WARNINGS) Theme.CAUTION_TEXT else Theme.BODY)
            row.addView(value, LinearLayout.LayoutParams(0, WRAP, 1f).apply { marginStart = ui.px(Dimen.VALUE_GAP) })
            column.addView(row, LinearLayout.LayoutParams(MATCH, WRAP).apply { if (i > 0) topMargin = ui.px(Dimen.DETAIL_GAP) })
            row to value
        }
        val withdraw = ui.button(WITHDRAW, PanelIcon.WITHDRAW, ButtonFill.CAUTION) { onWithdrawPressed() }
            .also { withdrawButton = it }
        val stop = ui.button("Stop & save", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
            stopFromShortcut()
        }.also { detailsStop = it }
        return ui.scrollPage(column, ui.grid(
            ui.button("Back", PanelIcon.BACK) { show(Page.MAIN) } to GridRow.Cell(0),
            withdraw to GridRow.Cell(1),
            stop to GridRow.Cell(2),
        ))
    }

    /**
     * The Companion Account page, Unity's AccountPage on a hand panel: the code in large letters, the QR code of the address
     * with the code in it, the code again with what to do, the address and the time left beside it, and the status; or,
     * without a code, a headline and the details. Its buttons along the bottom: Cancel (Back when nothing is under way),
     * New code, Sign out; and Use browser, for a server the Portal's sign-in does not reach, where one of those is not.
     */
    private fun accountPage(ui: Ui): View {
        val context = ui.context
        fun label(size: Float, color: Int, gravity: Int, bold: Boolean, least: Float, oneLine: Boolean) =
            ui.text("", size, color, bold).apply {
                this.gravity = gravity
                includeFontPadding = false
                if (oneLine) maxLines = 1
                ui.autoSize(this, least, size)
            }
        val top = Gravity.TOP or Gravity.START
        val layout = AccountLayout(
            context,
            // Unity's least sizes for each (a half, three fifths, three quarters, seven tenths), but nothing that says
            // what is happening below the status text's least size.
            code = label(Type.CODE, Theme.ACCENT, Gravity.CENTER, bold = true, least = Type.CODE * 0.5f, oneLine = true),
            headline = label(Type.TITLE, Theme.TITLE, top, bold = true, least = Type.TITLE * 0.75f, oneLine = false),
            codeBeside = label(Type.CODE_BESIDE, Theme.TITLE, top, bold = true, least = Type.CODE_BESIDE * 0.6f, oneLine = true),
            address = label(Type.BODY, Theme.BODY, top, bold = false, least = Type.STATUS_MIN, oneLine = false).apply { text = ADDRESS_LINE },
            uri = label(Type.BODY, Theme.TITLE, top, bold = false, least = Type.BODY * 0.5f, oneLine = true),
            countdown = label(Type.BODY, Theme.TITLE, Gravity.BOTTOM or Gravity.START, bold = true, least = Type.STATUS_MIN, oneLine = true),
            status = label(Type.BODY, Theme.BODY, top, bold = false, least = Type.STATUS_MIN, oneLine = false),
            qr = QrView(context).apply { contentDescription = "QR code of the sign-in address" },
            buttons = View(context),
        )
        val cancel = ui.button("Back", PanelIcon.BACK) {
            if (last?.account?.underWay == true) actions.onCancelSignIn()
            show(accountReturn)
        }
        val newCode = ui.button("New code", PanelIcon.RESET) { actions.onNewCode() }
        val browser = ui.button(USE_BROWSER, PanelIcon.ACCOUNT) { actions.onBrowserSignIn() }.also { browserButtons += it }
        val webPair = ui.button("Scan QR", PanelIcon.CAMERA, ButtonFill.PRIMARY) { actions.onOpenPairing() }
        val signOut = ui.button("Sign out", PanelIcon.SIGN_OUT, ButtonFill.CAUTION) { actions.onSignOut() }
        val row = ui.grid(
            cancel to GridRow.Cell(0),
            newCode to GridRow.Cell(1),
            browser to GridRow.Cell(2),
            signOut to GridRow.Cell(2),
            webPair to GridRow.Cell(2),
        )
        layout.setButtons(row)
        accountViews = AccountViews(layout, row, cancel, newCode, browser, signOut, webPair)
        return layout
    }

    /**
     * The consent page, as Unity's: what the scan sends and where, a size smaller than the body text, with Allow and Not now
     * side by side along the bottom. Either goes back to the main page; Allow continues to room review.
     */
    private fun consentPage(ui: Ui): View {
        val body = ui.text("", Type.SMALL, Theme.BODY).also { consentBody = it }
        val row = ui.grid(
            ui.button(ScanConsent.ALLOW, PanelIcon.CHECK, ButtonFill.PRIMARY) {
                show(Page.MAIN)
                actions.onConsent(true)
            } to GridRow.Cell(0),
            ui.button(ScanConsent.DECLINE, PanelIcon.CLOSE) {
                show(Page.MAIN)
                actions.onConsent(false)
            } to GridRow.Cell(1),
            columns = 2,
        )
        return ui.scrollPage(body, row)
    }

    /** Separate from account pairing. The number is never copied into a snapshot or saved by Android. */
    internal fun openGuest(server: String, recover: Boolean) {
        guestPage?.open(server, recover)
        show(Page.GUEST)
    }

    internal fun guestError(reason: String) {
        if (page == Page.GUEST) guestPage?.error(reason)
    }

    /** No saved instance state, auto-fill, scan history, or automatic recovery from Settings. */
    private inner class GuestPage(ui: Ui, private val settings: AppSettings) {
        private var address = ""
        private var recovery = false
        private var generated: String? = null
        private val heading = ui.section("Protect this upload", first = true)
        private val explanation = ui.text("", Type.BODY, Theme.TITLE)
        private val digits = ui.text("", Type.CODE_BESIDE, Theme.TITLE, bold = true).apply {
            gravity = Gravity.CENTER
            typeface = Typeface.MONOSPACE
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        private val field = ui.field("", "12-digit recovery code").apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            filters = arrayOf(android.text.InputFilter.LengthFilter(GuestKey.LENGTH))
        }
        private val server = ui.text("", Type.SMALL, Theme.BODY)
        private val notice = ui.text("", Type.SMALL, Theme.BODY)
        private val back = ui.button("Back", PanelIcon.BACK) {
            if (page == Page.GUEST) show(if (recovery) Page.SETTINGS else Page.MAIN)
        }
        private val live = ui.button("Live only", PanelIcon.CAMERA) {
            if (page == Page.GUEST && !recovery) actions.onGuestChoice(address, null, false)
        }
        private val submit = ui.button("Get code", PanelIcon.CHECK, ButtonFill.PRIMARY) {
            if (page == Page.GUEST) choose()
        }
        private val buttons = ui.grid(back to GridRow.Cell(0), live to GridRow.Cell(1), submit to GridRow.Cell(2))
        val root = ui.scrollPage(LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(heading)
            addView(explanation)
            addView(digits, ui.rowParams(Dimen.SMALL, top = Dimen.GAP))
            addView(field, ui.rowParams(Dimen.SMALL, top = Dimen.GAP))
            addView(notice, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.GAP) })
            addView(ui.section("Scan server"))
            addView(server)
        }, buttons)

        fun erase() {
            generated = null
            address = ""
            field.text.clear()
            field.clearFocus()
            set(digits, "")
            set(server, "")
            set(notice, "")
        }

        fun error(reason: String) {
            set(notice, reason)
            live.isEnabled = true
            submit.isEnabled = true
        }

        fun open(url: String, recover: Boolean) {
            erase()
            recovery = recover
            address = url
            set(heading, if (recover) "Recover your upload" else "Protect this upload")
            set(server, address)
            buttons.columns = if (recover) 2 else 3
            buttons.place(submit, if (recover) 1 else 2)
            field.visibility = if (recover) View.VISIBLE else View.GONE
            digits.visibility = View.GONE
            live.visibility = if (recover) View.GONE else View.VISIBLE
            submit.set(if (recover) "Recover" else "Get code", PanelIcon.CHECK, ButtonFill.PRIMARY)
            val raw = !recover && settings.recordLocalDataset
            live.set(if (raw) "Raw + live" else "Live only", PanelIcon.CAMERA, ButtonFill.NORMAL)
            set(explanation, when {
                recover -> "Enter the private code from this headset. Use the original server and stay signed out."
                raw -> "Raw + live saves a separate unencrypted dataset. Get code skips that copy and encrypts pending photos for recovery."
                else -> "Use a server that accepts guest scans. Get a code to keep pending photos encrypted here until saved or withdrawn."
            })
            error(when {
                recover -> "Choose Retry save after recovery. Pending withdrawals will resume."
                raw -> "Raw + live skips recovery. Stop casting before showing a code."
                else -> "Live only skips recovery. Stop casting before showing a code."
            })
        }

        private fun choose() {
            if (!recovery && generated == null) {
                val code = GuestKey.newCode()
                generated = code
                digits.visibility = View.VISIBLE
                set(heading, "Keep this code private")
                set(digits, code.chunked(4).joinToString("  "))
                set(explanation, "Write down this code privately before you start. Anyone with it on this headset can retry or withdraw this walk.")
                set(notice, "If interrupted, use Settings → Recover guest scan on this server.")
                submit.set("I saved it", PanelIcon.CHECK, ButtonFill.PRIMARY)
                return
            }
            val code = generated ?: field.text.toString()
            if (code.length != GuestKey.LENGTH || !code.all { it in '0'..'9' }) {
                set(notice, "Enter all 12 digits.")
                return
            }
            field.text.clear()
            field.clearFocus()
            live.isEnabled = false
            submit.isEnabled = false
            set(notice, "Checking headset storage…")
            actions.onGuestChoice(address, code, recovery)
        }
    }

    private inner class JoinPage(ui: Ui) {
        private val explanation = ui.text("", Type.BODY, Theme.TITLE)
        private val code = ui.field("", "8-digit room code").apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            filters = arrayOf(android.text.InputFilter.LengthFilter(8))
        }
        private val status = ui.text("", Type.SMALL, Theme.BODY).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        private val server = ui.text("", Type.SMALL, Theme.BODY)
        private val back = ui.button("Back", PanelIcon.BACK) {
            if (page != Page.JOIN) return@button
            if (last?.join?.place != null) actions.onLeaveRoom() else show(Page.SETTINGS)
        }
        private val submit = ui.button("Join", PanelIcon.CHECK, ButtonFill.PRIMARY) {
            if (page != Page.JOIN || last?.join?.busy == true) return@button
            if (last?.join?.place != null) {
                show(Page.MAIN)
            } else if (last?.join?.server != null) {
                val entered = code.text.toString()
                erase()
                actions.onJoinRoom(entered)
            }
        }
        val root = ui.scrollPage(LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(explanation)
            addView(code, ui.rowParams(Dimen.SMALL, top = Dimen.GAP))
            addView(status, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.GAP) })
            addView(server, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = ui.px(Dimen.GAP) })
        }, ui.grid(back to GridRow.Cell(0), submit to GridRow.Cell(1), columns = 2))

        fun erase() {
            code.text.clear()
            code.clearFocus()
        }

        fun render(state: Join) {
            val joined = state.place != null
            code.visibility = if (joined) View.GONE else View.VISIBLE
            code.isEnabled = state.server != null && !state.busy
            submit.isEnabled = code.isEnabled || joined
            if (joined) back.set("Leave room", PanelIcon.CLOSE, ButtonFill.NORMAL)
            else back.set("Back", PanelIcon.BACK, ButtonFill.NORMAL)
            val action = if (joined) "Done" else if (state.busy) "Joining…" else "Join"
            submit.set(action, PanelIcon.CHECK, ButtonFill.PRIMARY)
            set(explanation, if (joined) "Next walk · ${state.place}\n${state.session}" else
                "Enter the room code from your phone. Both devices must use the same server and account.")
            set(server, state.server?.let { "Server: $it" }.orEmpty())
            set(status, when {
                state.error != null -> state.error
                state.server == null -> "Sign in to the phone’s Scan server first."
                state.busy -> "Checking the code…"
                joined -> "Load room, check the floor and choose Start + room. Use Sync point on the same two floor spots as your phone, in the same order."
                else -> "Joining sets the destination for one walk. You choose what to share before capture."
            })
            status.setTextColor(if (state.error != null) Theme.CAUTION_TEXT else Theme.BODY)
        }
    }

    internal fun askAboutRoom(
        map: RoomSnapshot?, server: String, unavailable: String = "", recovery: RoomRecovery = RoomRecovery.LOAD,
        destination: String? = null,
    ) {
        resetRoomHold()
        reviewNoticeUntil = 0L
        mappedReview = map != null
        roomReadyAt = clockMs() + START_TAP_GUARD_MS
        meshAvailable = map?.hasMesh == true
        addMesh?.visibility = if (meshAvailable) View.VISIBLE else View.GONE
        checkingRoom = map == null && recovery == RoomRecovery.CHECK
        roomAction = if (map == null) recovery.title else "Start + room"
        roomOutlines = map?.preview().orEmpty()
        addRoom?.apply {
            shortcut = Shortcut.ROOM.takeIf { mappedReview }
            set(if (mappedReview) "Start + room   ·   Tap, pinch or hold" else roomAction, PanelIcon.UPLOAD, ButtonFill.PRIMARY)
            contentDescription = roomAction
        }
        roomQuestion = if (checkingRoom) {
            "Check room returns to the map. Press Start scan again to review it.\n" +
                "Photos only starts without a floor plan or sync point.\nServer: $server"
        } else if (map == null) {
            "$unavailable\nLoad a room for a floor plan and sync point. Photos only starts without them.\nServer: $server"
        } else {
            val surfaces = if (map.count == 1) "one mapped surface" else "${map.count} mapped surfaces"
            val mesh = if (meshAvailable) "\n+ 3D mesh will send the mesh to the server to fit live tags. It may reveal belongings." else ""
            val align = when {
                roomOutlines.none { it.label == "Floor" } -> ""
                destination != null -> "\nMatch your phone’s two floor marks in order, at least 60 cm apart."
                else -> "\nUse Sync point to mark two spots on the same floor at least 60 cm apart."
            }
            "$surfaces · ${map.summary.review}\n\n" +
                "Start + room sends outlines, edited boxes and any sync point and heading on Stop or pause. Tracking resets stop the walk. " +
                "Scan viewers can see the layout.$mesh$align\n\n" +
                "Server: $server"
        }
        if (destination != null) {
            roomQuestion = "Next walk · $destination\n$roomQuestion"
        }
        roomPreview?.show(roomOutlines, null, null)
        roomPreview?.let { view ->
            (view.parent as? View)?.visibility = if (map == null) View.GONE else View.VISIBLE
            view.visibility = if (map == null) View.GONE else View.VISIBLE
        }
        roomBody?.let { body ->
            (body.parent as? ScrollView)?.scrollTo(0, 0)
            body.text = when {
                checkingRoom -> "$unavailable\n$roomQuestion"
                map == null -> roomQuestion
                else -> SpannableStringBuilder(roomQuestion).apply {
                    // Colour the room details separately from the sharing choices.
                    val end = roomQuestion.indexOf("\n\n")
                    if (end > 0) setSpan(ForegroundColorSpan(Theme.ACCENT), 0, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
        }
        show(Page.ROOM)
    }

    private fun resetRoomHold() {
        heldSince = null
        lastHoldTick = null
        releasedA = false
        holdPercent = 0
    }

    /** Only the clearly labelled outline action has a physical fallback. A held button,
     * a stalled frame, a lost controller or a simultaneous poke cannot grant it. */
    internal fun updateRoomHold(active: Boolean, down: Boolean): Boolean {
        if (page != Page.ROOM || !mappedReview) return false
        val now = clockMs()
        if (!active || touchingPanel || fingerOnPanel || pressingCaptureControl || now < roomReadyAt ||
            addRoom?.isShown != true || addRoom?.isEnabled != true) {
            resetRoomHold()
            return false
        }
        if (!down) {
            resetRoomHold()
            releasedA = true
            return false
        }
        if (!releasedA) return false
        val start = heldSince ?: now
        if (now - (lastHoldTick ?: now) !in 0L..150L) {
            resetRoomHold()
            return false
        }
        lastHoldTick = now
        heldSince = start
        holdPercent = ((now - start) * 100 / ROOM_HOLD_MS).toInt()
        if (now - start < ROOM_HOLD_MS) return false
        resetRoomHold()
        actions.onReviewInput("controller hold")
        return addRoom?.performClick() == true
    }

    private fun roomPage(ui: Ui): View {
        fun choose(add: Boolean, mesh: Boolean = false) {
            // A second press from Start or Allow cannot authorize any upload.
            if (page != Page.ROOM || (mesh && !meshAvailable) || clockMs() < roomReadyAt) return
            show(Page.MAIN)
            actions.onRoomDecision(add, mesh)
        }
        // Only the copy scrolls. A long destination or server address must never
        // move a sharing control or push the floor plan off the review panel.
        val preview = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = if (roomOutlines.isEmpty()) View.GONE else View.VISIBLE
            addView(RoomMapView(ui.context).also {
                roomPreview = it
                it.show(roomOutlines, null, null)
            }, LinearLayout.LayoutParams(MATCH, 0, 1f))
            addView(ui.button("Start + room + 3D mesh", PanelIcon.UPLOAD) { choose(true, mesh = true) }.also {
                addMesh = it
                it.visibility = if (meshAvailable) View.VISIBLE else View.GONE
            }, ui.rowParams(Dimen.BUTTON, top = 10f))
        }
        val body = ui.text(roomQuestion, Type.STATUS_MIN, Theme.BODY).also { roomBody = it }
        val overview = LinearLayout(ui.context).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutDirection = View.LAYOUT_DIRECTION_LTR
            clipChildren = false
            addView(preview, ui.mapColumn())
            addView(ui.scroll(body), LinearLayout.LayoutParams(0, MATCH, 1f).apply {
                marginEnd = -ui.px(Dimen.SCROLL_GUTTER)
            })
        }
        // Keep the primary target outside the scroll view and above the two
        // alternatives. A finger can reach its centre without hitting an edge.
        val primaryHeight = 84f
        val controls = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(ui.button(roomAction, PanelIcon.UPLOAD, ButtonFill.PRIMARY) { choose(true) }
                .also { addRoom = it }, ui.rowParams(primaryHeight))
            addView(ui.grid(
                ui.button("Back", PanelIcon.BACK) {
                    show(Page.MAIN)
                    actions.onCancelRoom()
                } to GridRow.Cell(0),
                ui.button("Photos only", PanelIcon.CAMERA) { choose(false) }
                    .also { photosOnly = it } to GridRow.Cell(1),
                columns = 2,
            ), ui.rowParams(Dimen.SMALL, top = 10f))
        }
        return LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            clipChildren = false
            addView(overview, LinearLayout.LayoutParams(MATCH, 0, 1f).apply { topMargin = ui.px(Dimen.TITLE_GAP) })
            addView(controls, ui.rowParams(primaryHeight + 10f + Dimen.SMALL, top = 10f))
        }
    }

    private fun renderSyncReview(scene: Scene) {
        val canMark = scene.syncAction != null
        val progress = when {
            !canMark -> "Check floor tracking to place marks."
            scene.syncStep == 2 -> "You placed one of two floor marks."
            else -> "You haven’t placed both floor marks."
        }
        // Tracking can recover the original pair during review. Keep capture paused
        // and show what Save will include until the wearer explicitly chooses.
        set(syncExplanation, if (scene.syncPlaced) "Both floor marks are back. Save with sync or resume scanning."
            else "$progress Save now to keep this walk separate, or resume to match another scan. " +
            "Use the same two spots in order, at least 60 cm apart.")
        val armed = clockMs() >= confirmStopAt
        resumeScan?.isEnabled = armed
        resumeSync?.apply {
            visibility = if (scene.syncPlaced) View.INVISIBLE else View.VISIBLE
            isEnabled = canMark && !scene.syncPlaced && armed
            set(if (scene.syncStep == 2) "Resume to mark 2" else "Resume to mark floor", PanelIcon.SHOW, ButtonFill.PRIMARY)
        }
        saveWithoutSync?.apply {
            set(if (scene.syncPlaced) "Save with sync" else "Save without sync", PanelIcon.STOP, ButtonFill.DANGER)
            isEnabled = armed
        }
    }

    private fun saveSyncPage(ui: Ui): View {
        val column = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(ui.text("Photos paused", Type.CODE_BESIDE, Theme.BUSY, bold = true), ui.rowParams(54f))
            addView(ui.text("", Type.BODY, Theme.BODY).also { syncExplanation = it })
        }
        val options = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            addView(ui.button("Resume to mark floor", PanelIcon.SHOW, ButtonFill.PRIMARY) {
                val state = last?.scene ?: return@button
                if (page != Page.SAVE_SYNC || clockMs() < confirmStopAt || state.syncPlaced || state.syncAction == null) return@button
                actions.onPauseForReview(false)
                show(Page.MAIN)
                // Returning to a half-placed pair must not toggle the tool off or clear mark 1.
                if (state.syncStep == 0) actions.onSyncPoint()
            }.also { resumeSync = it }, ui.rowParams(Dimen.BUTTON))
            addView(ui.grid(
                ui.button("Resume scan", PanelIcon.BACK) {
                    if (page != Page.SAVE_SYNC || clockMs() < confirmStopAt) return@button
                    actions.onPauseForReview(false)
                    show(Page.MAIN)
                }.also { resumeScan = it } to GridRow.Cell(0),
                ui.button("Save without sync", PanelIcon.STOP, ButtonFill.DANGER, Shortcut.STOP) {
                    if (page == Page.SAVE_SYNC) stopFromShortcut()
                }.also { saveWithoutSync = it } to GridRow.Cell(1),
                columns = 2,
            ), ui.rowParams(Dimen.BUTTON, top = 16f))
        }
        return ui.scrollPage(column, options, rowHeight = 2 * Dimen.BUTTON + 16f)
    }

    private class PairViews(
        val page: View,
        val reader: View,
        val readerDigits: TextView,
        val readerHint: TextView,
        val welcome: View,
        val back: PanelButton,
        val manual: PanelButton,
        val message: TextView,
        val match: TextView,
        val approval: QrView,
        val fields: LinearLayout,
        val server: EditText,
        val code: EditText,
        val scan: PanelButton,
        val phone: View,
        val phoneChoice: View,
        val next: PanelButton,
    )

    private fun pairingPage(ui: Ui, settings: AppSettings): View {
        val column = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        val message = ui.text("", Type.BODY, Theme.BODY).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val match = ui.text("", Type.CODE, Theme.ACCENT, bold = true).apply { gravity = Gravity.CENTER_HORIZONTAL }
        val welcome = ui.text("Use the QR on your computer", Type.CODE_BESIDE, Theme.TITLE, bold = true).apply {
            gravity = Gravity.CENTER_VERTICAL
        }
        column.addView(welcome, ui.rowParams(56f, top = 12f))
        column.addView(message)
        column.addView(match)
        val approval = QrView(ui.context).apply { contentDescription = "Scan this code with your phone to approve" }
        val size = ui.px(166f)
        column.addView(approval, LinearLayout.LayoutParams(size, size).apply { gravity = Gravity.CENTER_HORIZONTAL })
        val fields = LinearLayout(ui.context).apply { orientation = LinearLayout.VERTICAL }
        val server = ui.field(pairServer ?: settings.serverAddress, "https:// address of your Scan server")
        val code = ui.field("", "XXXX-XXXX").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            isSaveEnabled = false
            isSingleLine = true
            filters = arrayOf(android.text.InputFilter.LengthFilter(9), android.text.InputFilter.AllCaps())
        }
        fields.addView(ui.section("Scan server"))
        fields.addView(server, ui.rowParams(Dimen.SMALL))
        fields.addView(ui.section("Eight letters below the QR"))
        fields.addView(code, ui.rowParams(Dimen.SMALL))
        column.addView(fields)
        fun cancel() {
            actions.onCancelPair()
            closePairing()
        }
        val back = ui.button("Not now", PanelIcon.CLOSE) {
            val state = pairState
            if (manualEntry && state?.step == WebPairing.Step.ENTRY) {
                code.setText("")
                manualEntry = false
                renderPairing(state)
            } else cancel()
        }
        val scan = ui.button("Scan QR", PanelIcon.CAMERA, ButtonFill.PRIMARY) { actions.onScanPairQr() }
        column.addView(scan, ui.rowParams(Dimen.BUTTON, top = Dimen.GAP))
        val phoneChoice = LinearLayout(ui.context).apply {
            orientation = LinearLayout.VERTICAL
            // A Hub's own login turns a QR and a code away (WebPairing.LOGIN_IN_FRONT), so this says who should skip them.
            addView(ui.section("Scan server on a Companion Hub, or no computer?"))
            addView(ui.text("Show a Companion Account code here and approve it on your phone.", Type.SMALL, Theme.BODY))
        }
        val phone = ui.button("Use phone", PanelIcon.ACCOUNT) {
            val s = last ?: return@button
            if (page != Page.PAIR || pairState?.step != WebPairing.Step.ENTRY || manualEntry ||
                !s.canOpenPairing || !s.account.canChange || s.account.underWay) return@button
            // ENTRY has no QR reader or active invite. Cancel pairing would unnecessarily open the camera.
            closePairing()
            openAccount(Page.MAIN)
            actions.onOpenAccount()
        }.apply { isEnabled = false }
        phoneChoice.addView(phone, ui.rowParams(Dimen.BUTTON, top = Dimen.NOTICE_GAP))
        column.addView(phoneChoice)
        val manual = ui.button("Enter code", PanelIcon.KEYFRAMES) {
            manualEntry = true
            pairState?.let { renderPairing(it) }
        }
        val next = ui.button("Use code", PanelIcon.CHECK) {
            when (pairState?.step) {
                WebPairing.Step.ENTRY -> if (manualEntry) actions.onEnterPairCode(server.text.toString(), code.text.toString())
                WebPairing.Step.CONFIRM -> actions.onConfirmPair()
                else -> Unit
            }
        }
        val page = ui.scrollPage(column, ui.grid(
            back to GridRow.Cell(0), manual to GridRow.Cell(1), next to GridRow.Cell(1), columns = 2,
        ))
        val readerDigits = ui.text("", Type.CODE, Theme.ACCENT, bold = true).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val readerHint = ui.text("", Type.SMALL, Theme.TITLE)
        val reader = LinearLayout(ui.context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply {
                setColor(Theme.PANEL)
                cornerRadius = ui.pxF(Dimen.CORNER)
            }
            val pad = ui.px(Dimen.PAD)
            setPadding(pad, 0, pad, 0)
            addView(LinearLayout(ui.context).apply {
                orientation = LinearLayout.VERTICAL
                addView(readerDigits)
                addView(readerHint)
            }, LinearLayout.LayoutParams(0, WRAP, 1f).apply { marginEnd = pad })
            addView(ui.button("Cancel", PanelIcon.CLOSE, onClick = ::cancel),
                LinearLayout.LayoutParams(ui.px(164f), ui.px(Dimen.BUTTON)))
            visibility = View.GONE
        }
        pairViews = PairViews(page, reader, readerDigits, readerHint, welcome, back, manual, message, match, approval,
            fields, server, code, scan, phone, phoneChoice, next)
        pairState?.let { renderPairing(it) }
        return FrameLayout(ui.context).apply {
            addView(page, FrameLayout.LayoutParams(MATCH, MATCH))
            addView(reader, FrameLayout.LayoutParams(MATCH, ui.px(128f), Gravity.BOTTOM))
        }
    }

    /** Keep the computer in sight both while reading its QR and comparing the six digits. */
    internal val readingQr: Boolean
        get() {
            val state = pairState ?: return false
            return page == Page.PAIR && (state.step == WebPairing.Step.READING ||
                (state.step == WebPairing.Step.MATCH && state.approvalUrl == null && state.match != null))
        }

    private fun renderReader() {
        val reading = readingQr
        val chrome = if (reading) View.INVISIBLE else View.VISIBLE
        panelHeader?.visibility = chrome
        divider?.visibility = chrome
        panelRoot?.background = if (reading) null else panelFill
        pairViews?.page?.visibility = if (reading) View.GONE else View.VISIBLE
        pairViews?.apply {
            reader.visibility = if (reading) View.VISIBLE else View.GONE
            val digits = pairState?.match?.takeIf { reading }
            readerDigits.visibility = if (digits != null) View.VISIBLE else View.GONE
            set(readerDigits, digits.orEmpty())
            set(readerHint, if (digits == null) "Look at the QR on your computer. Images stay on this headset."
                else "Approve on your computer only if all six digits match.")
        }
    }

    internal fun openPairing(server: String) {
        manualEntry = false
        pairServer = server
        pairViews?.server?.setText(server)
        pairViews?.code?.setText("")
        show(Page.PAIR)
    }

    internal fun closePairing() {
        if (page != Page.PAIR) return
        pairState = null
        pairServer = null
        pairViews?.apply {
            code.setText("")
            match.text = ""
            approval.payload = null
        }
        show(Page.MAIN)
    }

    internal fun renderPairing(state: WebPairing.View) {
        // DONE is emitted only after the account has been verified and saved. Do not route
        // through Cancel, which would enable the camera even after a manual sign-in.
        if (state.step == WebPairing.Step.DONE) return closePairing()
        pairState = state
        val v = pairViews ?: return
        set(v.message, state.message)
        set(v.match, state.match ?: "")
        v.match.visibility = if (state.match != null) View.VISIBLE else View.GONE
        v.approval.payload = state.approvalUrl
        v.approval.visibility = if (v.approval.code != null) View.VISIBLE else View.GONE
        val entry = state.step == WebPairing.Step.ENTRY
        val confirm = state.step == WebPairing.Step.CONFIRM
        if (!entry) {
            v.code.setText("")
            manualEntry = false
        }
        val welcome = entry && !manualEntry
        v.welcome.visibility = if (welcome) View.VISIBLE else View.GONE
        v.fields.visibility = if (entry && manualEntry) View.VISIBLE else View.GONE
        v.scan.visibility = if (welcome) View.VISIBLE else View.GONE
        v.phoneChoice.visibility = if (welcome) View.VISIBLE else View.GONE
        v.manual.visibility = if (welcome) View.VISIBLE else View.GONE
        v.next.visibility = if ((entry && manualEntry) || confirm) View.VISIBLE else View.GONE
        if (entry && manualEntry) v.back.set("Back", PanelIcon.BACK, ButtonFill.NORMAL)
        else v.back.set(if (welcome) "Not now" else "Cancel", PanelIcon.CLOSE, ButtonFill.NORMAL)
        v.next.set(if (confirm) "Connect" else "Use code", PanelIcon.CHECK, ButtonFill.PRIMARY)
        renderReader()
        renderTitle()
    }

    private fun renderBadge(status: Status) {
        if (status == shownBadge) return
        shownBadge = status
        badgeFill?.setColor(Theme.tone(status.tone))
        // Unity's REC badge starts with a dot; it is drawn (DotSpan), so no font needs the glyph.
        badge?.text = if (status.value.startsWith(DOT)) {
            SpannableStringBuilder(status.value).apply { setSpan(DotSpan(), 0, DOT.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
        } else {
            status.value
        }
    }

    private fun renderNotice(s: Snapshot) {
        val placing = s.scanning && s.scene.syncStep > 0
        val hint = when {
            s.savedWalk && s.scene.frames.isNotEmpty() ->
                "Choose Review for recent tags. Open the saved scan in the web editor for the full view."
            s.savedWalk -> "Open the saved scan in the web editor to review it."
            s.scene.setup == RoomSetup.ACCESS ->
                "Choose Allow room to read your saved Quest map. You decide what to share before recording. Or start with photos only."
            s.scene.setup == RoomSetup.REFUSED ->
                "Quest did not allow room access. If Allow room asks nothing, allow spatial data in Settings → Apps. Or start with photos only."
            s.scene.setup == RoomSetup.WAIT || s.scene.setup == RoomSetup.TRACK ->
                "Look around the room. The map stays on your headset until you choose Start + room."
            s.scene.setup == RoomSetup.SETUP || s.scene.setup == RoomSetup.RETRY ->
                "Use the room button for floor marks, or choose Start scan for photos only."
            !s.scanning && s.canEnableCamera && s.startIssue == null ->
                "Choose Enable camera and allow access on Quest. Recording only begins after you choose Start scan."
            !s.scanning && anchored -> "Menu locked here. Tap the anchor again to follow your wrist."
            !s.scanning -> help(s.stylus, s.stylusHand, s.panelWrist)
            s.scene.roomIssue == RoomWalk.OUTSIDE ->
                "If the outline is wrong, redo Quest Space Setup and reload the room before scanning again."
            placing && s.stylusHand != null -> "Point the pen at the floor. When the ring says Ready, press the middle button."
            placing -> {
                val hand = PanelHands.holding(null, s.panelWrist).pressing.word
                val aim = if (s.scene.syncStep == 1) "Point at the floor with your $hand hand." else "Mark 2 sets the direction from mark 1."
                "$aim When the ring says Ready, pinch thumb to index finger and release. Or pull the trigger or press A."
            }
            s.scene.syncPlaced -> "The arrow runs from mark 1 to mark 2. Choose Edit sync to change it."
            s.scene.syncAction != null -> "Set a sync point to align scans. Use the same two floor spots in the same order on each device."
            else -> null
        }
        val key = "$hint\u0000${s.message}\u0000${s.warning}\u0000${s.join.place}\u0000${s.roomReceipt}"
        if (key == shownNotice) return
        shownNotice = key
        val text = SpannableStringBuilder()
        fun line(value: String, color: Int) {
            if (text.isNotEmpty()) text.append('\n')
            val start = text.length
            text.append(value)
            text.setSpan(ForegroundColorSpan(color), start, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        s.warning?.let { line(it, Theme.CAUTION_TEXT) }
        if (s.join.place == null) s.roomReceipt?.let {
            line(it, if (s.upload.tone == Tone.OK) Theme.ACCENT else Theme.CAUTION_TEXT)
        }
        if (!s.scanning && !s.saving) s.join.place?.let { line("Next walk · $it", Theme.ACCENT) }
        if (!placing) s.message?.let { line(it, Theme.BODY) }
        hint?.let { line(it, Theme.NOTICE) }
        notice?.text = text
        // A fixed-height TextView may reflow without laying out its parent.
        // Refresh the backing once per changed notice, never per tracking frame.
        if (page == Page.MAIN) panelRoot?.requestLayout()
    }

    private fun set(view: TextView?, value: String) {
        if (view != null && view.text.toString() != value) view.text = value
    }

    private fun Details.lines() = listOf(server, camera, signIn, headPose, capture, upload, dataset, warnings.joinToString("\n"), vision, splat)

    internal companion object {
        /** The line under the latest message without a stylus: how this panel is used. */
        const val HELP = "Tap, or point and pinch your thumb and index finger. Use the trigger on a controller.\nTap the anchor to lock the menu. Open Help for shortcuts."

        /**
         * The line under the latest message with [stylus] as Settings has it and the stylus in [held] (Stylus.heldHand),
         * which without the MX Ink layer is the setting's hand. With a stylus, [HELP] would be wrong twice: the stylus
         * presses with its middle button rather than a pinch, and a stylus in the left hand moves the panel over the right
         * one (PanelHands). It also says where the panel goes while that hand is not tracked, in front of the eyes
         * (HandPanelFollower), which a stylus makes likely: Meta's Hands page lists hands and controllers at once as not
         * supported in Spatial SDK. With the setting off, or the layer finding no stylus in a hand (none held, or docked),
         * the panel has the hands it has without one, and [HELP] is right.
         */
        fun help(stylus: Stylus, held: Hand? = stylus.hand, wrist: Hand = Hand.LEFT): String = if (stylus == Stylus.OFF || held == null) {
            "Raise your ${wrist.word} wrist. $HELP"
        } else {
            "$STYLUS_PRESS The panel follows your ${PanelHands.holding(held).panel.word} wrist, or waits in front of you."
        }

        /**
         * The line under the Stylus row while the MX Ink layer has found the stylus in a hand ([found], from
         * MxInkFinding.found), else null: only the layer can know it, so the line is there only when it is true. With the
         * setting off, the panel keeps the hands it has without a stylus (PanelHands.holding(null)), and the ray and the
         * middle button reach Spatial SDK either way, as the Stylus row says ([STYLUS_ROW]): a stylus in the hand that
         * presses already works, so the line only says where it is; one in the hand the panel follows is in its way, so
         * the line says that turning Stylus on moves the panel to the other hand. It says nothing of the tip's pressure,
         * which the layer reads and no feature uses yet.
         */
        fun mxInkLine(stylus: Stylus, found: Hand?, wrist: Hand = Hand.LEFT): String? {
            if (found == null) return null
            val line = "MX Ink found in your ${found.word} hand"
            return when {
                stylus != Stylus.OFF -> line
                found == wrist ->
                    "$line. Turn Stylus on to move the panel to your ${PanelHands.holding(found).panel.word} wrist."
                else -> "$line."
            }
        }

        /** Settings' Capture row for pinch-identify. */
        const val IDENTIFY_SETTING = "Identify pinched objects"
        const val IDENTIFY_HINT = "Local and Hybrid identify the crop here. Server asks before sending the object and its " +
            "surroundings to your server’s vision model, which may be on another computer. The person filter can miss people."

        /**
         * Settings' Stylus row: its heading, what it is for, and its buttons. Its words hold with the MX Ink layer and
         * without it. It names the hand setting in the Quest's own MX Ink settings because this app cannot read that
         * setting: without the layer, a stylus set here for the wrong hand puts the panel over the stylus; with the layer
         * active, the hand it finds the stylus in comes first, and [mxInkLine] says which. It promises the ray and the
         * middle button only, which reach Spatial SDK either way (as the trigger): the app turns on direct touch for the
         * stylus (DirectTouchKeeper), but whether a touch of the tip presses a button, and where on the stylus that touch
         * sits, are not known until they are tried on a headset. Nothing here speaks of pressure or of writing on a
         * surface: this build uses neither.
         */
        const val STYLUS_TITLE = "Stylus"
        const val STYLUS_PRESS = "Point the stylus at a button and press the middle button."
        const val STYLUS_ROW =
            "For a Logitech MX Ink. Choose the same hand as in the Quest's own MX Ink settings. $STYLUS_PRESS " +
                "The panel follows your other wrist, or waits in front of you."
        val STYLUS_LABELS = mapOf(Stylus.OFF to "Off", Stylus.RIGHT_HAND to "Right hand", Stylus.LEFT_HAND to "Left hand")

        private const val WARNINGS = "Warnings"

        /** The Details page's labels, in the order of [Details.lines]. */
        private val DETAILS = listOf("Server", "Camera", "Sign-in", "Head pose", "Capture", "Upload", "Dataset", WARNINGS, "Vision", "Splat")

        /** The notice's most lines: what the space between the rows and the buttons holds at its least size. */
        private const val NOTICE_LINES = 6
        private const val START_TAP_GUARD_MS = 500L
        private const val ROOM_HOLD_MS = 800L

        /** The badge's leading dot while a scan records, as Unity writes it. */
        const val DOT = "●"

        const val WITHDRAW = "Withdraw"
        const val CONFIRM_WITHDRAW = "Confirm withdraw"
        const val DELETE_MAPS = "Delete maps"
        const val CONFIRM_DELETE_MAPS = "Confirm delete"
        const val MAPS_HINT = "Local and Hybrid walks save their maps on this headset. They stay until you delete them here. " +
            "Withdraw leaves them."
        const val USE_BROWSER = "Use browser"

        /** Start's words while it waits for a sign-in being finished, or for the account's Scan server (StartWait). */
        const val FINISHING_SIGN_IN = "Finishing the sign-in…"
        const val FINDING_SERVER = "Finding your Scan server…"

        /** How long an armed Withdraw waits for its second press: a few seconds. */
        const val ARM_MS = 4_000L
        private const val NOT_ARMED = Long.MIN_VALUE

        /** What to do with the code, as Unity's AccountPage says it on a headset. */
        const val ADDRESS_LINE = "On your phone, open this address and enter the code, or scan the QR code:"

        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
    }

    // ── Measures and colours ────────────────────────────────────────────────────────────────────────────────

    /**
     * Unity's measures in dp: its `PanelStyle.Handheld` (2 mm frame, 10 mm padding, 8 mm corners, a 31 mm title band, 13 mm
     * icons) and the hand layout of its buttons (30 mm high, 12 mm apart, the
     * least gap Meta asks for between hand targets), at 2 dp a millimetre.
     */
    private object Dimen {
        const val MM = 2f
        const val FRAME = 2 * MM
        const val CORNER = 8 * MM
        const val PAD = 10 * MM
        const val TITLE_INSET = 2 * MM
        const val TITLE_GAP = 4 * MM
        const val TITLE_BAND = 31 * MM
        const val CONTENT_BOTTOM = 10 * MM
        const val TITLE_ICON = 13 * MM
        const val TITLE_ICON_GAP = TITLE_ICON * 0.45f
        const val DIVIDER = 1 * MM

        /** The body text's size in Unity (9 mm), which its status rows and badge are measured in. */
        const val BODY = 9 * MM
        const val ROW_ICON = BODY * 1.15f
        const val LABEL_WIDTH = BODY * 5.6f
        const val VALUE_GAP = BODY * 0.4f
        const val NOTICE_GAP = BODY * 0.5f
        const val BADGE_W = BODY * 7.5f
        const val BADGE_H = BODY * 2f

        const val BUTTON = 30 * MM
        const val SMALL = 26 * MM
        const val GAP = 12 * MM
        const val BUTTON_ICON = 13 * MM
        const val BUTTON_CORNER = 6 * MM
        const val BUTTON_PAD = BODY * 0.45f
        const val ICON_GAP = BUTTON_ICON * 0.35f

        const val FIELD_PAD = 6 * MM
        const val STROKE = 1 * MM
        const val CHECK = 11 * MM
        const val CHECK_GAP = 5 * MM
        const val SECTION_TOP = 9 * MM
        const val SECTION_BOTTOM = 3 * MM
        const val DETAIL_GAP = 4 * MM
        const val SCROLL_GUTTER = 6 * MM
        const val SCROLLBAR = 2 * MM
    }

    /**
     * Text sizes in sp: Unity's 12 mm titles and 9 mm body text, its notice a size smaller, at 2 dp a millimetre. Nothing
     * that reports status gets smaller than [STATUS_MIN] to fit, the least size Meta's guidance gives for it.
     */
    private object Type {
        const val TITLE = 24f
        /** The account page's code: twice the title, as Unity's AccountPage.Metrics.For. */
        const val CODE = TITLE * 2
        /** The code again beside the QR code: Unity's body size times 1.6, rounded (14 mm). */
        const val CODE_BESIDE = 28f
        const val BODY = 18f
        const val NOTICE = 16f
        const val SMALL = 16f
        const val STATUS_MIN = 15f
    }

    /** Match the mobile camera dock while retaining high-contrast recording and caution states. */
    internal object Theme {
        val FRAME = Color.rgb(0x23, 0x4e, 0x56)
        val PANEL = Color.rgb(0x04, 0x17, 0x20)
        val DIVIDER = FRAME
        val TITLE = Color.rgb(0xc5, 0xe8, 0xdc)
        val BODY = Color.rgb(0xe8, 0xf4, 0xef)
        /** The notice's help line: body text at 85 %, as Unity's notice. */
        val NOTICE = blend(PANEL, BODY, 0.85f)
        val ACCENT = Color.rgb(0x4f, 0xd1, 0xb5)
        val BUTTON = Color.rgb(0x10, 0x36, 0x40)
        val BUTTON_TEXT = Color.rgb(0xf2, 0xfb, 0xf7)
        val PRIMARY_TEXT = Color.rgb(0x06, 0x20, 0x1c)
        val DANGER = Color.rgb(0xc4, 0x41, 0x3c)
        val DANGER_TEXT = Color.rgb(0xff, 0xf4, 0xf3)
        val CAUTION_TEXT = Color.rgb(0xff, 0xc4, 0xc0)

        /** A text field's fill, darker than the panel (not in UiTheme: Unity's panel has no fields). */
        val FIELD = Color.rgb(0x08, 0x24, 0x2e)

        val IDLE = Color.rgb(0x7d, 0x96, 0x90)
        val OK = Color.rgb(0x4f, 0xd1, 0xb5)
        val BUSY = Color.rgb(0xf2, 0xc1, 0x4e)
        val BAD = Color.rgb(0xef, 0x6f, 0x6c)

        fun tone(t: Tone) = when (t) {
            Tone.IDLE -> IDLE
            Tone.OK -> OK
            Tone.BUSY -> BUSY
            Tone.BAD -> BAD
        }

        fun withAlpha(color: Int, alpha: Float) = (color and 0x00ffffff) or ((alpha * 255).roundToInt() shl 24)

        /** [over] at [alpha] on [under], blended in linear light as Unity blends (Android blends sRGB values). */
        fun blend(under: Int, over: Int, alpha: Float): Int {
            fun linear(c: Int): Float {
                val v = c / 255f
                return if (v <= 0.04045f) v / 12.92f else ((v + 0.055f) / 1.055f).pow(2.4f)
            }
            fun srgb(l: Float): Int {
                val v = if (l <= 0.0031308f) l * 12.92f else 1.055f * l.pow(1 / 2.4f) - 0.055f
                return (v * 255).roundToInt().coerceIn(0, 255)
            }
            fun mixed(a: Int, b: Int) = srgb(linear(a) + (linear(b) - linear(a)) * alpha)
            return Color.rgb(mixed(Color.red(under), Color.red(over)), mixed(Color.green(under), Color.green(over)), mixed(Color.blue(under), Color.blue(over)))
        }

        fun mix(a: Int, b: Int, t: Float) = Color.rgb(
            (Color.red(a) + (Color.red(b) - Color.red(a)) * t).roundToInt(),
            (Color.green(a) + (Color.green(b) - Color.green(a)) * t).roundToInt(),
            (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t).roundToInt(),
        )
    }

    /** A button's colours, as Unity's `ButtonTone`: the fill and the ink of its icon and label. */
    internal enum class ButtonFill(val fill: Int, val ink: Int) {
        NORMAL(Theme.BUTTON, Theme.BUTTON_TEXT),
        PRIMARY(Theme.TITLE, Theme.PRIMARY_TEXT),
        DANGER(Theme.DANGER, Theme.DANGER_TEXT),
        /** Unity's ButtonTone.Caution, Withdraw's and Sign out's: the normal fill with the caution colour's ink. */
        CAUTION(Theme.BUTTON, Theme.CAUTION_TEXT),
        ;

        /** Dark ink on a light fill: only PRIMARY. */
        val darkInk: Boolean get() = this == PRIMARY
    }

    /**
     * A button's colours in each state, apart from the view so a test can check every pair (ButtonPaintTest). Pressed
     * darkens the fill a quarter. Hover keeps the label at 4.5:1 or more: a fill with light ink darkens 12 % and gets a ring
     * in the accent colour, and PRIMARY, with dark ink, lightens a fifth toward white as Unity's highlight does (Unity
     * lightens every fill, which takes light ink under 4.5:1: 2.5:1 for Withdraw). A button that cannot be pressed fades
     * as a whole to [PanelButton.DISABLED_ALPHA], its fill on the panel and its ink on that.
     */
    internal object ButtonPaint {
        fun fill(f: ButtonFill, enabled: Boolean, pressed: Boolean, hovered: Boolean): Int = when {
            !enabled -> Theme.blend(Theme.PANEL, f.fill, PanelButton.DISABLED_ALPHA)
            pressed -> Theme.mix(f.fill, Color.BLACK, 0.25f)
            hovered && f.darkInk -> Theme.mix(f.fill, Color.WHITE, 0.2f)
            hovered -> Theme.mix(f.fill, Color.BLACK, 0.12f)
            else -> f.fill
        }

        fun ink(f: ButtonFill, enabled: Boolean): Int =
            if (enabled) f.ink else Theme.blend(fill(f, enabled = false, pressed = false, hovered = false), f.ink, PanelButton.DISABLED_ALPHA)

        /** The hover ring's colour, or null for none: only a hovered fill with light ink, which is not pressed, has one. */
        fun ring(f: ButtonFill, enabled: Boolean, pressed: Boolean, hovered: Boolean): Int? =
            if (enabled && hovered && !pressed && !f.darkInk) Theme.ACCENT else null

        /** The ring's width, in dp. */
        const val RING_DP = 2f
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────────────────────────

    /** View builders in the panel's measures and colours. [onPress] hears every button and check box before its action. */
    private class Ui(val context: Context, private val onPress: (View) -> Unit = {}) {
        private val metrics = context.resources.displayMetrics

        fun px(dp: Float) = (dp * metrics.density).roundToInt()

        fun pxF(dp: Float) = dp * metrics.density

        private fun spPx(sp: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics)

        fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(context).apply {
            text = value
            setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
            setTextColor(color)
            typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        }

        /** Text that gets smaller, from [max] down to [min] sp, before it is cut, as Unity's best fit does. */
        fun autoSize(view: TextView, min: Float, max: Float) =
            view.setAutoSizeTextTypeUniformWithConfiguration(spPx(min).roundToInt(), spPx(max).roundToInt(), 1, TypedValue.COMPLEX_UNIT_PX)

        fun section(title: String, first: Boolean = false) = text(title, Type.BODY, Theme.TITLE, bold = true).apply {
            setPadding(0, if (first) 0 else px(Dimen.SECTION_TOP), 0, px(Dimen.SECTION_BOTTOM))
        }

        fun button(label: String, icon: PanelIcon, fill: ButtonFill = ButtonFill.NORMAL, key: Shortcut? = null, onClick: () -> Unit) =
            PanelButton(context, label, icon, fill).apply {
                shortcut = key
                setOnClickListener {
                    onPress(it)
                    onClick()
                }
            }

        fun grid(vararg cells: Pair<View, GridRow.Cell>, columns: Int = 3) = GridRow(context, columns = columns, gap = px(Dimen.GAP)).apply {
            cells.forEach { (view, cell) -> addView(view, cell) }
        }

        fun rowParams(height: Float, top: Float = 0f) = LinearLayout.LayoutParams(MATCH, px(height)).apply { topMargin = px(top) }

        /** The same three tracks as the fixed navigation row. Let descriptions and server names wrap
         * without shrinking the controls or moving their centres away from the setting label. */
        fun setting(title: String, icon: PanelIcon, value: View, action: PanelButton? = null, hint: View? = null): View {
            val gap = px(Dimen.GAP)
            val track = ((px(ImmersiveActivity.PANEL_WIDTH_DP) - 2 * px(Dimen.FRAME + Dimen.PAD) - 2 * gap) / 3f).roundToInt()
            val heading = text(title, Type.BODY, Theme.TITLE, bold = true).apply {
                val size = px(Dimen.ROW_ICON)
                val mark = IconDrawable(icon, Theme.ACCENT).apply { setBounds(0, 0, size, size) }
                setCompoundDrawablesRelative(mark, null, null, null)
                compoundDrawablePadding = px(Dimen.VALUE_GAP)
            }
            val row = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = px(Dimen.SMALL)
                addView(heading, LinearLayout.LayoutParams(track, WRAP))
                val height = if (value is PanelButton || value is EditText) px(Dimen.SMALL) else WRAP
                addView(value, LinearLayout.LayoutParams(0, height, 1f).apply { marginStart = gap })
                if (action != null) addView(action, LinearLayout.LayoutParams(track, px(Dimen.SMALL)).apply { marginStart = gap })
            }
            return LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(row, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = gap / 2 })
                if (hint != null) addView(hint, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = px(Dimen.NOTICE_GAP) })
                addView(View(context).apply { setBackgroundColor(Theme.DIVIDER) }, rowParams(1f, top = Dimen.GAP / 2))
            }
        }

        fun mapColumn() = LinearLayout.LayoutParams(px(236f), MATCH).apply { marginEnd = px(16f) }

        /** A one-line field: dark, framed, the frame in the accent colour while it has the keyboard. */
        fun field(value: String, hintText: String) = EditText(context).apply {
            setText(value)
            hint = hintText
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_DONE
            isSingleLine = true
            setTextColor(Theme.BODY)
            setHintTextColor(Theme.withAlpha(Theme.BODY, 0.5f))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, Type.BODY)
            gravity = Gravity.CENTER_VERTICAL
            setPadding(px(Dimen.FIELD_PAD), 0, px(Dimen.FIELD_PAD), 0)
            background = GradientDrawable().apply {
                setColor(Theme.FIELD)
                cornerRadius = pxF(Dimen.BUTTON_CORNER)
                setStroke(
                    px(Dimen.STROKE),
                    ColorStateList(arrayOf(intArrayOf(android.R.attr.state_focused), intArrayOf()), intArrayOf(Theme.ACCENT, Theme.FRAME)),
                )
            }
            textCursorDrawable = GradientDrawable().apply {
                setColor(Theme.ACCENT)
                setSize(px(Dimen.STROKE), 0)
            }
            highlightColor = Theme.withAlpha(Theme.ACCENT, 0.4f)
        }

        /** A check box a hand's target high (the whole line can be pressed), drawn in the panel's colours. */
        fun check(label: String, on: Boolean, onChange: (Boolean) -> Unit) = CheckBox(context).apply {
            text = label
            isChecked = on
            setTextColor(Theme.BODY)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, Type.SMALL)
            buttonTintList = null
            buttonDrawable = CheckDrawable(px(Dimen.CHECK), pxF(Dimen.STROKE))
            background = null
            minHeight = px(Dimen.SMALL)
            setPadding(px(Dimen.CHECK_GAP), 0, 0, 0)
            setOnCheckedChangeListener { view, checked ->
                onPress(view)
                onChange(checked)
            }
        }

        /** A sub-page: its content scrolls above a bottom row with Back where Start is on the main page. */
        fun subPage(content: View, back: () -> Unit) =
            scrollPage(content, grid(button("Back", PanelIcon.BACK, onClick = back) to GridRow.Cell(0)))

        /** Keep the scroll bar visible in the panel's padding, outside the content. */
        fun scroll(content: View) = ScrollView(context).apply {
            isVerticalScrollBarEnabled = true
            isScrollbarFadingEnabled = false
            scrollBarStyle = View.SCROLLBARS_OUTSIDE_OVERLAY
            scrollBarSize = px(Dimen.SCROLLBAR)
            verticalScrollbarThumbDrawable = GradientDrawable().apply {
                setColor(Theme.FRAME)
                cornerRadius = pxF(Dimen.SCROLLBAR / 2)
            }
            setEdgeEffectColor(Theme.ACCENT)
            setPadding(0, 0, px(Dimen.SCROLL_GUTTER), 0)
            addView(content)
        }

        fun scrollPage(content: View, row: View, rowHeight: Float = Dimen.BUTTON, gap: Float = Dimen.GAP) = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            clipChildren = false
            addView(scroll(content), LinearLayout.LayoutParams(MATCH, 0, 1f).apply {
                topMargin = px(Dimen.TITLE_GAP)
                marginEnd = -px(Dimen.SCROLL_GUTTER)
            })
            addView(row, rowParams(rowHeight, top = gap))
        }
    }

    /** A row of Unity's button grid: [columns] equal columns with [gap] pixels between them, each child in its [Cell]. */
    private class GridRow(context: Context, columns: Int, private val gap: Int) : ViewGroup(context) {
        /** The column a child starts in, and how many it spans. */
        class Cell(var column: Int, val span: Int = 1) : ViewGroup.LayoutParams(MATCH, MATCH)

        var columns: Int = columns
            set(value) {
                if (field == value) return
                field = value
                requestLayout()
            }

        /** Moves [child] to [column]. */
        fun place(child: View, column: Int) {
            val cell = child.layoutParams as Cell
            if (cell.column == column) return
            cell.column = column
            requestLayout()
        }

        private fun columnWidth(width: Int) = (width - gap * (columns - 1)).toFloat() / columns

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val height = MeasureSpec.getSize(heightMeasureSpec)
            val column = columnWidth(width)
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                val cell = child.layoutParams as Cell
                val w = (column * cell.span + gap * (cell.span - 1)).roundToInt()
                child.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
            }
            setMeasuredDimension(width, height)
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            val column = columnWidth(r - l)
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                val left = ((column + gap) * (child.layoutParams as Cell).column).roundToInt()
                child.layout(left, 0, left + child.measuredWidth, b - t)
            }
        }

        override fun shouldDelayChildPressedState() = false
    }

    private enum class Shortcut(val key: String, val side: String) {
        START("X", "Left"), ASK("Y", "Left"), STOP("B", "Right"), ROOM("A", "Right"),
    }

    /**
     * A button as Unity's `IconButton`: an icon and a bold label side by side, centred together, on a rounded fill. Each
     * state shows, as Meta asks of every control ([ButtonPaint]): under a ray a fill with light ink darkens 12 % and gets a
     * ring in the accent colour, so its label stays readable, and the primary fill, with dark ink, lightens a fifth; every
     * fill darkens a quarter while pressed, when the whole button also sinks a little (hands have no haptics); and a button
     * that cannot be pressed now fades as a whole, fill, icon and label, to Unity's [DISABLED_ALPHA], each blended opaque
     * over what is under it as the panel's other alphas are. A label too long for its button gets smaller, down to three
     * quarters; past that it takes two lines, broken at a space, and only past that loses its end.
     */
    private class PanelButton(context: Context, label: String, icon: PanelIcon, fill: ButtonFill) : View(context) {
        private val density = resources.displayMetrics.density
        private val textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, Type.BODY, resources.displayMetrics)
        private val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.DEFAULT_BOLD }
        private val iconDrawable = IconDrawable(icon, fill.ink)
        private val shape = GlassKey(density, Dimen.BUTTON_CORNER * density)
        private var label = ""
        private var fill = fill
        var textOnly = false
        var shortcut: Shortcut? = null
            set(value) {
                if (field == value) return
                field = value
                stateDescription = value?.let {
                    val action = if (it == Shortcut.ROOM) "hold" else "press"
                    "${it.side} controller, $action ${it.key}"
                }
                invalidate()
            }

        /** False until the fields above exist: View's constructor may report a state change before they do. */
        private var ready = false

        init {
            isClickable = true
            isFocusable = true
            background = shape
            ready = true
            set(label, icon, fill, force = true)
        }

        fun set(label: String, icon: PanelIcon, fill: ButtonFill, force: Boolean = false) {
            if (!force && label == this.label && icon == iconDrawable.icon && fill == this.fill) return
            this.label = label
            this.fill = fill
            contentDescription = label
            iconDrawable.icon = icon
            iconDrawable.color = fill.ink
            paintFill()
            invalidate()
        }

        /**
         * The fill (and the hover ring) for the state the view is in now, read from the view itself ([ButtonPaint]). Until
         * 2026-12-05 it was a ColorStateList on the shape, which the shape resolved against its own drawable state; that
         * state was not the view's, so every button drew its faded fill whether it could be pressed or not (Start dimmed
         * whether it could start or not).
         */
        private fun paintFill() {
            if (!ready) return
            val targeted = isHovered || isFocused
            shape.lit = isEnabled && targeted && !isPressed
            shape.darkInk = fill.darkInk
            shape.down = isPressed && isEnabled
            shape.dimmed = !isEnabled
            shape.setColor(ButtonPaint.fill(fill, isEnabled, isPressed, targeted))
            val ring = ButtonPaint.ring(fill, isEnabled, isPressed, targeted)
            shape.setStroke(if (ring == null) 0 else (ButtonPaint.RING_DP * density).roundToInt(), ring ?: Color.TRANSPARENT)
        }

        /** The icon and the label: faded on the faded fill when the button cannot be pressed. */
        private fun ink() = ButtonPaint.ink(fill, isEnabled)

        override fun drawableStateChanged() {
            super.drawableStateChanged()
            if (!ready) return
            val scale = if (isPressed) PRESSED_SCALE else 1f
            scaleX = scale
            scaleY = scale
            paintFill()
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            val w = width.toFloat()
            val h = height.toFloat()
            val pad = Dimen.BUTTON_PAD * density
            val gap = Dimen.ICON_GAP * density
            if (iconDrawable.icon == PanelIcon.ANCHOR) {
                val inset = (min(w, h) * .13f).roundToInt()
                iconDrawable.color = ink()
                iconDrawable.setBounds(inset, inset, width - inset, height - inset)
                iconDrawable.draw(canvas)
                return
            }
            if (textOnly) {
                paint.textSize = textSize * .9f
                paint.color = ink()
                canvas.drawText(label, (w - paint.measureText(label)) / 2, (h - paint.descent() - paint.ascent()) / 2, paint)
                return
            }
            val stacked = width == height && width > 0
            val icon = if (stacked) h * .4f else min(Dimen.BUTTON_ICON * density, h - pad)
            val keySize = 22f * density
            val keySpace = if (stacked || shortcut == null) 0f else keySize + gap
            val room = max(0f, w - 2 * pad - (if (stacked) 0f else icon + gap) - keySpace)
            val lines = labelLines(room, if (stacked) h - icon - gap - 2 * pad else h - pad)
            val widths = lines.map { paint.measureText(it) }
            val textWidth = widths.maxOrNull() ?: 0f
            val left = if (stacked) (w - icon) / 2 else (w - (icon + gap + textWidth + keySpace)) / 2
            val cy = if (stacked) (h - gap - paint.fontSpacing * lines.size) / 2 else h / 2
            val textCentre = if (stacked) (h + icon + gap) / 2 else cy
            val textLeft = if (stacked) (w - textWidth) / 2 else left + icon + gap
            val ink = ink()
            if (stacked) shape.drawSocket(canvas, w / 2, cy, icon)
            iconDrawable.color = if (iconDrawable.icon == PanelIcon.COMPANION && isEnabled) Theme.ACCENT else ink
            iconDrawable.setBounds(left.roundToInt(), (cy - icon / 2).roundToInt(), (left + icon).roundToInt(), (cy + icon / 2).roundToInt())
            iconDrawable.draw(canvas)
            paint.color = ink
            val metrics = paint.fontMetrics
            val spacing = paint.fontSpacing
            var baseline = textCentre - (spacing * (lines.size - 1) + metrics.descent - metrics.ascent) / 2 - metrics.ascent
            lines.forEachIndexed { k, line ->
                // Two lines are centred on each other.
                canvas.drawText(line, textLeft + (textWidth - widths[k]) / 2, baseline, paint)
                baseline += spacing
            }
            // A face-button label is part of the existing target. It never changes hit bounds.
            shortcut?.let { key ->
                val r = keySize / 2
                val x = if (stacked) w - pad - r else textLeft + textWidth + gap + r
                val y = if (stacked) pad + r else cy
                canvas.drawCircle(x, y, r, paint)
                paint.color = ButtonPaint.fill(fill, isEnabled, isPressed, isHovered || isFocused)
                paint.textSize = keySize * .74f
                canvas.drawText(key.key, x - paint.measureText(key.key) / 2, y - (paint.ascent() + paint.descent()) / 2, paint)
            }
        }

        /**
         * The label as drawn, sizing [paint]: one line, smaller down to three quarters as Unity's best fit; past that two
         * lines broken at the space nearest the middle, when they fit [room] and [tall] at three quarters or more; past that
         * one line at three quarters that loses its end.
         */
        private fun labelLines(room: Float, tall: Float): List<String> {
            paint.textSize = textSize
            val full = paint.measureText(label)
            if (full <= room) return listOf(label)
            val least = textSize * LEAST_LABEL
            if (textSize * room / full >= least) {
                paint.textSize = textSize * room / full
                return listOf(label)
            }
            val split = label.indices.filter { label[it] == ' ' }.minByOrNull { kotlin.math.abs(it - label.length / 2) }
            if (split != null) {
                val first = label.substring(0, split)
                val second = label.substring(split + 1)
                val widest = max(paint.measureText(first), paint.measureText(second))
                var size = textSize * min(1f, room / widest)
                paint.textSize = size
                size *= min(1f, tall / (2 * paint.fontSpacing))
                if (size >= least) {
                    paint.textSize = size
                    return listOf(first, second)
                }
            }
            paint.textSize = least
            return listOf(TextUtils.ellipsize(label, paint, room, TextUtils.TruncateAt.END).toString())
        }

        companion object {
            /** Unity's `IconButton.PressedScale`: a press you can see. */
            const val PRESSED_SCALE = 0.96f

            /** Unity's `IconButton.DisabledAlpha`: how far a button that cannot be pressed now fades. */
            const val DISABLED_ALPHA = 0.45f

            /** The least a label gets, as a share of its size, before it takes two lines. */
            const val LEAST_LABEL = 0.75f
        }
    }

    /**
     * The account page's texts, QR code and buttons, placed as Unity's AccountPage.Layout places them where the space is
     * wide, as on a hand panel. Unity measures up from the bottom, so [place] takes its numbers as they are and turns them
     * the right way up. With a code: the code across the top, the status above the buttons, and between them the QR code on
     * the left, at most 45 % of the width, with the code again, what to do, the address and the time left beside it.
     * Without a code: the headline at the top and the details under it. The sizes are the panel's (its button row and gap,
     * its body, title and code sizes), in dp, as Unity's are in its canvas units.
     */
    private class AccountLayout(
        context: Context,
        val code: TextView,
        val headline: TextView,
        val codeBeside: TextView,
        val address: TextView,
        val uri: TextView,
        val countdown: TextView,
        val status: TextView,
        val qr: QrView,
        buttons: View,
    ) : ViewGroup(context) {
        var buttons: View = buttons
            private set

        var showingCode = false
            set(value) {
                if (field != value) {
                    field = value
                    requestLayout()
                }
            }

        private val frames = LinkedHashMap<View, Rect>()

        init {
            for (view in listOf(code, headline, codeBeside, address, uri, countdown, status, qr, buttons)) addView(view)
        }

        /** The row of buttons along the bottom, in place of the one it was made with. */
        fun setButtons(row: View) {
            removeView(buttons)
            buttons = row
            addView(row)
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val height = MeasureSpec.getSize(heightMeasureSpec)
            frame(width, height)
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                val f = frames[child] ?: Rect()
                child.measure(MeasureSpec.makeMeasureSpec(f.width(), MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(f.height(), MeasureSpec.EXACTLY))
            }
            setMeasuredDimension(width, height)
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                val f = frames[child] ?: Rect()
                child.layout(f.left, f.top, f.right, f.bottom)
            }
        }

        private fun frame(widthPx: Int, heightPx: Int) {
            frames.clear()
            val d = resources.displayMetrics.density
            val w = widthPx / d
            val h = heightPx / d
            fun place(view: View, x: Float, y: Float, width: Float, height: Float) {
                frames[view] = Rect((x * d).roundToInt(), ((h - y - height) * d).roundToInt(), ((x + width) * d).roundToInt(), ((h - y) * d).roundToInt())
            }
            val bottom = Dimen.BUTTON + Dimen.GAP
            val gap = Dimen.GAP * 0.5f
            place(buttons, 0f, 0f, w, Dimen.BUTTON)
            if (!showingCode) {
                val headlineHeight = Type.TITLE * 2.6f
                place(headline, 0f, h - headlineHeight, w, headlineHeight)
                place(status, 0f, bottom, w, max(1f, h - headlineHeight - gap - bottom))
                return
            }
            val codeHeight = Type.CODE * 1.3f
            val line = Type.BODY * 1.3f
            val besideHeight = Type.BODY * 1.6f * 1.3f
            place(code, 0f, h - codeHeight, w, codeHeight)
            val midTop = h - codeHeight - gap
            val statusHeight = Type.BODY * 1.25f * 3f
            place(status, 0f, bottom, w, statusHeight)
            val midBottom = bottom + statusHeight + gap
            val midHeight = max(1f, midTop - midBottom)
            val side = max(1f, min(midHeight, w * 0.45f))
            val qrY = midBottom + (midHeight - side) * 0.5f
            place(qr, 0f, qrY, side, side)
            val sideX = side + Dimen.GAP
            val sideWidth = max(1f, w - sideX)
            val sideTop = qrY + side
            place(codeBeside, sideX, sideTop - besideHeight, sideWidth, besideHeight)
            place(countdown, sideX, qrY, sideWidth, line)
            val addressTop = sideTop - besideHeight - gap * 0.5f
            val countdownTop = qrY + line
            val addressHeight = (addressTop - countdownTop - line).coerceIn(line, line * 3f)
            place(address, sideX, addressTop - addressHeight, sideWidth, addressHeight)
            place(uri, sideX, max(countdownTop, addressTop - addressHeight - line), sideWidth, line)
        }
    }

    /** Settings' check box in the panel's colours: an accent square with a dark tick when on, an accent outline when off. */
    private class CheckDrawable(private val size: Int, private val stroke: Float) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val box = RectF()
        private val matrix = Matrix()
        private val tick = Path()
        private var checked = false

        override fun isStateful() = true

        override fun onStateChange(state: IntArray): Boolean {
            val now = android.R.attr.state_checked in state
            if (now == checked) return false
            checked = now
            invalidateSelf()
            return true
        }

        override fun getIntrinsicWidth() = size

        override fun getIntrinsicHeight() = size

        override fun draw(canvas: Canvas) {
            box.set(bounds)
            box.inset(stroke / 2, stroke / 2)
            val radius = bounds.width() * 0.22f
            paint.style = Paint.Style.FILL
            if (checked) {
                paint.color = Theme.ACCENT
                canvas.drawRoundRect(box, radius, radius, paint)
                matrix.setScale(bounds.width() / PanelIcons.GRID, bounds.height() / PanelIcons.GRID)
                matrix.postTranslate(bounds.left.toFloat(), bounds.top.toFloat())
                PanelIcons.path(PanelIcon.CHECK).transform(matrix, tick)
                paint.color = Theme.PRIMARY_TEXT
                canvas.drawPath(tick, paint)
            } else {
                paint.color = Theme.FIELD
                canvas.drawRoundRect(box, radius, radius, paint)
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = stroke
                paint.color = Theme.ACCENT
                canvas.drawRoundRect(box, radius, radius, paint)
            }
        }

        override fun setAlpha(alpha: Int) {
            paint.alpha = alpha
        }

        override fun setColorFilter(colorFilter: ColorFilter?) {
            paint.colorFilter = colorFilter
        }

        @Deprecated("Deprecated in Java")
        override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
    }

    /** The REC badge's dot: a round dot in the text's colour, as wide as a letter, centred on the capitals. */
    private class DotSpan : ReplacementSpan() {
        override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
            if (fm != null) paint.getFontMetricsInt(fm)
            return (paint.textSize * 0.42f).roundToInt()
        }

        override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
            val r = paint.textSize * 0.2f
            canvas.drawCircle(x + r, y - paint.textSize * 0.355f, r, paint)
        }
    }
}
