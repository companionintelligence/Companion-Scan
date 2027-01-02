package com.companionintelligence.scan.quest

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.GradientDrawable
import android.view.ContextThemeWrapper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ScrollView
import com.companionintelligence.scan.quest.auth.AesGcmBox
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.auth.WebPairing
import com.companionintelligence.scan.quest.capture.CaptureAngles
import com.companionintelligence.scan.quest.capture.CaptureSweep
import com.companionintelligence.scan.quest.qr.QrView
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.RoomCapture
import com.companionintelligence.scan.quest.scene.RoomMesh
import com.companionintelligence.scan.quest.scene.RoomPlane
import com.companionintelligence.scan.quest.scene.RoomRecovery
import com.companionintelligence.scan.quest.scene.SceneQuestion
import com.companionintelligence.scan.quest.scene.PinnedRescan
import com.companionintelligence.scan.quest.scene.SceneAnchor
import com.companionintelligence.scan.quest.scene.rescanCommand
import com.companionintelligence.scan.quest.scene.SpeechIssue
import com.companionintelligence.scan.quest.scene.SyncMarks
import com.companionintelligence.scan.quest.upload.CompanionReply
import com.companionintelligence.scan.quest.upload.ModelOptions
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import com.companionintelligence.scan.quest.upload.RoomResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import javax.crypto.KeyGenerator
import kotlin.math.roundToInt

/**
 * Draws the panel as the headset lays it out, at its size in dp and the Spatial SDK's 288 dpi (DpDisplayOptions'
 * default), into PNGs for the UI audit, to set beside the Unity app's; and checks that every control reaches its action.
 * Robolectric's native graphics draw with Android's own text and shapes. The PNGs go to the folder Gradle passes as
 * uiScreensDir:
 *   ./gradlew --offline :app:testDebugUnitTest -PuiScreensDir=<folder>
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class ControlPanelScreensTest {
    private val dir = File(System.getProperty("uiScreensDir") ?: "build/outputs/ui-screens")
    private var now = 1_000_000L

    /** Draws each page for the audit, and checks each shows what it is for, drawn: a text of its own and more than a fill. */
    @Test
    fun drawsEveryPage() {
        shows("01-main-ready", PanelFixtures.ready(), "Start scan")
        shows("01a-main-no-server", PanelFixtures.noServer(), "none saved: add one in Settings")
        shows("01b-main-sign-in-needed", PanelFixtures.signInNeeded(), "Open Settings to sign in")
        shows("01c-main-camera-error", PanelFixtures.cameraError(), "permission missing")
        shows("01d-main-message", PanelFixtures.withMessage(), "Saved ${PanelFixtures.SERVER}/")
        shows("01e-main-found-not-answering", PanelFixtures.signedInFoundSilent(), "scan.example.org:5173 · not answering")
        shows(
            "01f-main-typed-account-lists-none",
            PanelFixtures.signedInTyped(),
            "Prepare your scan",
            typed = PanelFixtures.TYPED,
        )
        shows("01g-main-stylus-left", PanelFixtures.stylus(Stylus.LEFT_HAND), "The panel follows your right wrist, or waits in front of you.")
        shows("02-main-recording", PanelFixtures.recording(), "${ControlPanel.DOT} REC 01:23")
        shows("03-main-saving", PanelFixtures.saving(), "Saving…")
        val completed = PanelFixtures.saving().let { it.copy(upload = it.upload.copy(
            state = com.companionintelligence.scan.quest.upload.KeyframeUploader.State.FINISHED,
            finalized = true, queued = 0, sent = 44,
        )) }
        shows("03c-main-saved", completed, "44 frames saved")
        shows("03d-main-save-as-new", PanelFixtures.lostWalk(queued = 3), "Save as new")
        shows("03e-main-lost-walk-without-photos", PanelFixtures.lostWalk(queued = 0), "No longer on the server")
        shows("03a-main-finishing-sign-in", PanelFixtures.finishingSignIn(), ControlPanel.FINISHING_SIGN_IN)
        shows("03b-main-finding-server", PanelFixtures.findingServer(), ControlPanel.FINDING_SERVER)
        shows("04-details", PanelFixtures.recording(), "session ${PanelFixtures.SESSION_ID}", ControlPanel.Page.DETAILS)
        shows("04a-details-bottom", PanelFixtures.recording(), PanelFixtures.VISION, ControlPanel.Page.DETAILS, scrolled = true)
        shows("06-settings", PanelFixtures.ready(), "Manage", ControlPanel.Page.SETTINGS)
        shows("06g-controller-guide", PanelFixtures.ready(), "Swipe forward twice", ControlPanel.Page.CONTROLS)
        shows("06h-settings-sign-in", PanelFixtures.noServer(), "Scan QR", ControlPanel.Page.SETTINGS, typed = "")
        shows("06f-settings-invalid-address", PanelFixtures.ready(), "Not saved", ControlPanel.Page.SETTINGS) { root ->
            shown<EditText>(root).first().setText("http://scan.example.org:5173")
            press(root, "Save")
            lay(root)
        }
        shows("06a-settings-bottom", PanelFixtures.ready(), "kitchen.splat.ply", ControlPanel.Page.SETTINGS, scrolled = true)
        shows(
            "06b-settings-account-server",
            PanelFixtures.signedInFoundAndTyped(),
            "In use: scan.example.org:5173, from your Companion Account",
            ControlPanel.Page.SETTINGS,
            typed = PanelFixtures.TYPED,
        )
        shows("06c-settings-stylus", PanelFixtures.stylus(Stylus.LEFT_HAND), ControlPanel.STYLUS_ROW, ControlPanel.Page.SETTINGS) {
            scrollTo(it, ControlPanel.STYLUS_TITLE)
        }
        shows(
            "06d-settings-mx-ink-found",
            PanelFixtures.mxInkFound(Stylus.OFF, Hand.RIGHT),
            "MX Ink found in your right hand.",
            ControlPanel.Page.SETTINGS,
        ) { scrollTo(it, ControlPanel.STYLUS_TITLE) }
        shows(
            "06e-settings-mx-ink-found-left",
            PanelFixtures.mxInkFound(Stylus.OFF, Hand.LEFT),
            "MX Ink found in your left hand. Turn Stylus on to move the panel to your right wrist.",
            ControlPanel.Page.SETTINGS,
        ) { scrollTo(it, ControlPanel.STYLUS_TITLE) }
        shows("06i-settings-identify", PanelFixtures.ready(), ControlPanel.IDENTIFY_HINT, ControlPanel.Page.SETTINGS) {
            scrollTo(it, "Capture")
        }
        shows("06l-settings-local-maps", PanelFixtures.ready(), ControlPanel.MAPS_HINT, ControlPanel.Page.SETTINGS) {
            scrollTo(it, "Scan mode")
        }
        shows("07-sign-in-code", PanelFixtures.signInCode(), "WDJB-MJHT", ControlPanel.Page.ACCOUNT)
        shows("07a-sign-in-expired", PanelFixtures.signInExpired(), "The code expired", ControlPanel.Page.ACCOUNT)
        shows("07b-sign-in-denied", PanelFixtures.signInDenied(), "Sign-in declined", ControlPanel.Page.ACCOUNT)
        shows("07c-signed-in-found-server", PanelFixtures.signedInFound(), "Your Scan server: scan.example.org:5173", ControlPanel.Page.ACCOUNT)
        shows("07d-sign-in-code-and-browser", PanelFixtures.signInCodeWithBrowser(), ControlPanel.USE_BROWSER, ControlPanel.Page.ACCOUNT)
        shows("07e-account-while-scanning", PanelFixtures.accountWhileScanning(), PanelStatus.WAIT_FOR_SCAN, ControlPanel.Page.ACCOUNT)
        shows("08-consent", PanelFixtures.ready(), ScanConsent.WORDS.details.first(), ControlPanel.Page.CONSENT)
        shows(
            "08a-consent-identify",
            PanelFixtures.recording().copy(identifyServer = PanelFixtures.SERVER),
            ScanConsent.IDENTIFY_WORDS.line,
            ControlPanel.Page.CONSENT,
        )
        shows("09-withdraw-armed", PanelFixtures.recording(), ControlPanel.CONFIRM_WITHDRAW, ControlPanel.Page.DETAILS) { root -> press(root, ControlPanel.WITHDRAW) }
        shows("09a-withdrawing", PanelFixtures.withdrawing(), "WITHDRAWING")
    }

    @Test
    fun optionalReportsAreSeparateFromRoomConsentAndDisabledUntilChecked() {
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val context = context()
        val prefs = settings(context)
        val root = panel.build(context, prefs)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        val toggle = shown<CheckBox>(root).singleOrNull { it.text.contains("Sentry") }
        assertEquals(BuildConfig.SENTRY_DSN.isNotBlank(), toggle != null)
        if (toggle != null) {
            assertFalse(toggle.isChecked)
            toggle.performClick()
            assertTrue(prefs.diagnostics!!.enabled)
            assertTrue(settings(context).diagnostics!!.enabled)
            toggle.performClick()
            assertFalse(settings(context).diagnostics!!.enabled)
        }
        assertTrue(calls.isEmpty())
    }

    @Test
    fun licenceReaderOpensFromSettingsAndReturnsWithoutSigningInOrCapturing() {
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val context = context()
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("hub.ci.computer/user-settings") })
        press(root, "Read licences")
        lay(root)
        assertEquals(ControlPanel.Page.LICENCES, panel.shownPage)
        for (label in listOf("App", "Libraries", "Meta SDK")) {
            assertTrue(button(root, label).isEnabled)
        }
        press(root, "Back")
        assertEquals(ControlPanel.Page.SETTINGS, panel.shownPage)
        assertTrue(calls.isEmpty())
    }

    @Test
    fun theSignInPageShowsTheCodeItsQrAndTheTimeLeft() {
        val panel = ControlPanel(Recorder(mutableListOf()))
        val context = context()
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCode()))
        panel.openAccount(ControlPanel.Page.MAIN)
        lay(root)
        val texts = shown<android.widget.TextView>(root).map { it.text.toString() }
        assertTrue(texts.toString(), "WDJB-MJHT" in texts)
        assertTrue(texts.toString(), PanelFixtures.DEVICE_URI in texts)
        assertTrue(texts.toString(), "Expires in 4:37" in texts)
        assertTrue(texts.toString(), "Sign in to Companion" in texts)
        val qr = shown<QrView>(root).single()
        assertEquals(PanelFixtures.DEVICE_URI_COMPLETE, qr.payload)
        assertNotNull("the address fits a QR code", qr.code)
        // The code across the top is the largest text on the page.
        val code = shown<android.widget.TextView>(root).filter { it.text.toString() == "WDJB-MJHT" }.maxByOrNull { it.width }!!
        val largest = shown<android.widget.TextView>(root).filter { it.text.isNotEmpty() }.maxOf { it.textSize }
        assertEquals(largest, code.textSize, 0.01f)
        assertTrue("the QR code is square", qr.height > 0 && kotlin.math.abs(qr.width - qr.height) <= 1)
    }

    @Test
    fun accountAndDestructiveActionsStayOffTheCapturePage() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        for (inputs in listOf(PanelFixtures.noServer(), PanelFixtures.ready(), PanelFixtures.recording(), PanelFixtures.saving())) {
            panel.render(PanelStatus.snapshot(inputs))
            lay(root)
            val hidden = listOf("Scan QR", "Sign out", ControlPanel.WITHDRAW, "Show splat", "Hide splat")
            assertTrue(shown<View>(root).none { it.contentDescription in hidden })
            assertTrue(shown<android.widget.TextView>(root).none { it.text.contains(PanelFixtures.EMAIL) })
        }
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        press(root, "Settings")
        assertTrue(shown<View>(root).none { it.contentDescription == "Scan QR" })
        press(root, "Manage")
        press(root, "Sign out")
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        press(root, "Back")
        press(root, "Scan QR")
        assertEquals(listOf("sign out", "open pairing"), calls)
    }

    @Test
    fun captureSquareStaysOnTheLeftAndXCannotApproveRoomSharingOrStartWithACameraError() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        fun bounds(view: View): List<Int> {
            // The test renders a detached hierarchy. Window coordinates would all be zero.
            val box = android.graphics.Rect(0, 0, view.width, view.height)
            (root as android.view.ViewGroup).offsetDescendantRectToMyCoords(view, box)
            return listOf(box.left, box.top, box.width(), box.height())
        }
        panel.render(PanelStatus.snapshot(PanelFixtures.cameraError()))
        lay(root)
        panel.startFromController()
        assertTrue(calls.isEmpty())
        press(root, "Retry camera")
        assertEquals(listOf("enable camera"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        press(root, "Sign in")
        assertEquals("open pairing", calls.removeAt(calls.lastIndex))
        press(root, "Settings")
        assertEquals(ControlPanel.Page.SETTINGS, panel.shownPage)
        panel.show(ControlPanel.Page.MAIN)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        val square = bounds(button(root, "Start scan"))
        assertTrue(square[2] > 0 && square[2] == square[3])
        for (label in listOf("Scene", "Details", "Settings")) {
            assertTrue(square[0] + square[2] < bounds(button(root, label))[0])
        }
        panel.startFromController()
        panel.askAboutRoom(null, PanelFixtures.SERVER)
        panel.startFromController()
        assertEquals(listOf("enable camera", "start"), calls)
        panel.show(ControlPanel.Page.MAIN)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        lay(root)
        assertEquals(square, bounds(button(root, "Stop & save")))
        panel.startFromController()
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        lay(root)
        assertEquals(square, bounds(button(root, "Saving…")))
        panel.startFromController()
        assertEquals(listOf("enable camera", "start"), calls)
    }

    @Test
    fun aLostWalkIsSentAsANewScanByItsButtonOnly() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.lostWalk(queued = 3)))
        lay(root)
        // It may have been deleted on the server on purpose, so X and a thumb swipe, which show no words, do nothing here.
        panel.startFromController()
        assertFalse(panel.shortcutStartAvailable)
        assertNull(button(root, "Save as new").stateDescription)
        assertTrue(calls.isEmpty())
        press(root, "Save as new")
        assertTrue(panel.offersNewScan)
        assertEquals(listOf("start"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.lostWalk(queued = 0)))
        assertTrue(!panel.offersNewScan && panel.shortcutStartAvailable)
        assertTrue(button(root, "Retry save").isEnabled)
    }

    @Test
    fun permissionAndRoomReadNeverStartAWalkAndReviewNeedsFreshApproval() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        fun state(setup: RoomSetup, action: String?) {
            panel.render(ready.copy(scene = ControlPanel.Scene(setup = setup, roomAction = action)))
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "01-setup-${setup.name.lowercase()}.png").outputStream().use {
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        state(RoomSetup.ACCESS, "Allow room")
        press(root, "Allow room")
        state(RoomSetup.WAIT, null)
        assertFalse(button(root, "Loading…").isEnabled)
        assertTrue(button(root, "Start scan").isEnabled)
        assertEquals(listOf("load room"), calls)
        panel.askAboutRoom(null, PanelFixtures.SERVER, "Reading", RoomRecovery.CHECK)
        now += 1000
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
        button(root, "Start + room").performClick()
        assertEquals(listOf("load room"), calls)
        now += 501
        panel.render(ready)
        press(root, "Start + room")
        assertEquals(listOf("load room", "room true"), calls)
        state(RoomSetup.REFUSED, "Allow room")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("allow spatial data in Settings → Apps") })
        assertTrue(button(root, "Allow room").isEnabled)
        state(RoomSetup.SETUP, "Space Setup")
        state(RoomSetup.RETRY, "Retry room")
        assertTrue(button(root, "Start scan").isEnabled)
    }

    @Test
    fun editingAnObjectPreservesTypingRequiresConfirmationAndKeepsStopAvailable() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val live = PanelStatus.snapshot(PanelFixtures.recording())
        val selected = ControlPanel.Boxes(7, "Cup", "0.12 × 0.18 × 0.10 m", canUndo = true,
            changeCount = 2, savesWithRoom = true)
        fun render(state: ControlPanel.Boxes) {
            panel.render(live.copy(scene = live.scene.copy(boxes = state)))
            lay(root)
        }
        fun shot(file: String) {
            val (w, h) = lay(root)
            val image = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(image))
            dir.mkdirs()
            File(dir, "$file.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
            image.recycle()
        }
        render(selected)
        press(root, "Edit box")
        shot("14-box-edit")
        val field = shown<android.widget.EditText>(root).single()
        val extended = "🪑".repeat(48)
        field.setText(extended + "X")
        assertEquals(extended, field.text.toString())
        field.text.replace(2, 4, "A🪑")
        assertEquals("🪑A" + "🪑".repeat(46), field.text.toString())
        field.setText("Mug")
        render(selected)
        assertEquals("Mug", field.text.toString())
        press(root, "Rename")
        assertEquals("RENAME 7 Mug", calls.single())
        press(root, "Delete")
        assertEquals(1, calls.size)
        press(root, "Cancel")
        press(root, "Delete")
        press(root, "Confirm")
        assertEquals("DELETE 7 Mug", calls.last())
        render(selected.copy(id = null, label = ""))
        assertEquals("", field.text.toString())
        assertFalse(button(root, "Fit box").isEnabled)
        press(root, "Undo")
        render(selected)
        press(root, "Fit box")
        render(selected.copy(busy = true, prompt = "Mark the opposite corner."))
        assertFalse(button(root, "Delete").isEnabled)
        shot("14a-box-fit")
        press(root, "Cancel")
        assertEquals("CANCEL 7 Cup", calls.last())
        press(root, "Stop & save")
        assertEquals("stop", calls.last())
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
    }

    @Test
    fun stopIsLargeAndAvailableFromDetailsAndTheCapturePage() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        val recording = PanelStatus.snapshot(PanelFixtures.recording())
        panel.render(recording)
        lay(root)
        val stop = button(root, "Stop & save")
        assertEquals(stop.width, stop.height)
        assertEquals(0, stop.left)
        assertTrue(stop.height > button(root, "Details").height * 2)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("42 frames captured") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Press B") })
        press(root, "Details")
        press(root, "Stop & save")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertEquals(listOf("stop"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        assertFalse(button(root, "Saving…").isEnabled)
    }

    @Test
    fun controllerLabelsAndHandShortcutsFollowTheActionAndItsGuards() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        val live = PanelStatus.snapshot(PanelFixtures.recording())
        panel.render(PanelStatus.snapshot(PanelFixtures.cameraError()))
        assertNull(button(root, "Retry camera").stateDescription)
        panel.render(ready)
        lay(root)
        assertEquals("Left controller, press X", button(root, "Start scan").stateDescription)
        assertEquals("Left controller, press Y", button(root, "Ask").stateDescription)
        press(root, "Settings")
        lay(root)
        press(root, "Server")
        lay(root)
        assertTrue(shown<ScrollView>(root).single().scrollY > 0)
        press(root, "Controls")
        lay(root)
        val guide = shown<ScrollView>(root).single()
        assertTrue("All mappings fit", guide.getChildAt(0).height <= guide.height)
        assertFalse(panel.askAvailable)
        panel.openAskShortcut()
        assertEquals(ControlPanel.Page.CONTROLS, panel.shownPage)
        val thumb = HandShortcuts()
        val forward = com.meta.spatial.runtime.MicrogestureBits.RightMicrogestureSwipeForward
        fun rehearse(at: Long, bits: Int) {
            assertNull(thumb.update(at, Hand.RIGHT, bits, bits, false, false, false, practice = true))
            panel.thumbFeedback(thumb, Hand.RIGHT, null)
            lay(root)
        }
        val before = calls.toList()
        rehearse(0, 0)
        rehearse(40, forward)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.startsWith("1 of 2 · Start scan") })
        rehearse(120, 0)
        rehearse(240, forward)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.startsWith("2 of 2 · Start scan") })
        assertEquals(before, calls)
        assertEquals(ControlPanel.Page.CONTROLS, panel.shownPage)
        assertTrue("Practice fits", guide.getChildAt(0).height <= guide.height)
        press(root, "Back")
        press(root, "Back")
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
        now += 500
        panel.render(ready)
        assertEquals("Right controller, hold A", button(root, "Start + room").stateDescription)
        panel.openAskShortcut()
        assertEquals(ControlPanel.Page.ROOM, panel.shownPage)
        press(root, "Back")
        panel.render(live.copy(scene = ControlPanel.Scene(syncStep = 1, syncAction = "Cancel")))
        assertEquals("Right controller, press B", button(root, "Stop & save").stateDescription)
        assertNull(button(root, "Ask").stateDescription)
        panel.openAskShortcut()
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        panel.render(live)
        assertTrue(panel.askAvailable)
        panel.openAskShortcut()
        assertEquals(ControlPanel.Page.COMPANION, panel.shownPage)
        assertTrue("Opening Ask cannot start capture, listen or send", calls.isEmpty())
        press(root, "Back")
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        assertNull(button(root, "Saving…").stateDescription)
    }

    @Test
    fun unmarkedWalkPausesBeforePlacementOrExplicitSaveFromEveryStopPath() {
        val calls = mutableListOf<String>()
        val context = context()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder) { now }
        val root = panel.build(context, settings(context))
        val live = PanelStatus.snapshot(PanelFixtures.recording())
        val unmarked = live.copy(scene = ControlPanel.Scene(syncAction = "Sync point", sessionId = "walk"))
        val half = live.copy(scene = unmarked.scene.copy(syncAction = "Cancel", syncStep = 2))
        panel.render(unmarked)
        press(root, "Stop & save")
        assertEquals(ControlPanel.Page.SAVE_SYNC, panel.shownPage)
        assertTrue(recorder.paused)
        assertFalse(button(root, "Resume scan").isEnabled)
        assertFalse(button(root, "Save without sync").isEnabled)
        panel.stopFromShortcut()
        button(root, "Save without sync").performClick()
        assertTrue(calls.isEmpty())
        now += 500
        panel.render(unmarked)
        press(root, "Resume to mark floor")
        assertFalse(recorder.paused)
        assertEquals(listOf("sync"), calls)
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        panel.render(half)
        panel.stopFromShortcut()
        now += 500
        panel.render(half)
        val (width, height) = lay(root)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "02h3-confirm-save.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue(shown<android.widget.TextView>(root).any { "Photos paused" in it.text.toString() })
        assertTrue(shown<android.widget.TextView>(root).any { "one of two" in it.text.toString() })
        assertEquals("Right controller, press B", button(root, "Save without sync").stateDescription)
        press(root, "Resume to mark 2")
        assertFalse(recorder.paused)
        assertEquals("Do not toggle away the first mark", listOf("sync"), calls)
        for (page in listOf(ControlPanel.Page.DETAILS, ControlPanel.Page.SCENE, ControlPanel.Page.COMPANION)) {
            panel.show(page)
            press(root, "Stop & save")
            assertEquals(ControlPanel.Page.SAVE_SYNC, panel.shownPage)
            now += 500
            panel.render(half)
            assertTrue(recorder.paused)
            press(root, "Resume scan")
            assertFalse(recorder.paused)
            assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        }
        assertFalse("No stop from a cancelled review", calls.contains("stop"))
        panel.stopFromShortcut()
        now += 500
        panel.render(half)
        press(root, "Save without sync")
        assertTrue("Saving never resumes capture", recorder.paused)
        assertEquals(1, calls.count { it == "stop" })
        panel.render(unmarked)
        panel.stopFromShortcut()
        now += 500
        panel.stopFromShortcut()
        assertEquals(2, calls.count { it == "stop" })
        panel.render(half)
        panel.stopFromShortcut()
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        panel.stopFromShortcut()
        assertEquals(2, calls.count { it == "stop" })
        panel.render(half.copy(scene = half.scene.copy(syncPlaced = true, syncAction = "Keep sync")))
        panel.stopFromShortcut()
        assertEquals("A redo preserves the last pair", 3, calls.count { it == "stop" })
    }

    @Test
    fun recoveredMarksKeepPhotosPausedUntilTheUserFinishes() {
        val calls = mutableListOf<String>()
        val c = context()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder) { now }
        val root = panel.build(c, settings(c))
        val live = PanelStatus.snapshot(PanelFixtures.recording())
        val missing = ControlPanel.Scene(reviewedRoom = true, sessionId = "same")
        panel.render(live.copy(scene = missing))
        panel.stopFromShortcut()
        now += 501
        panel.render(live.copy(scene = missing.copy(syncPlaced = true)))
        assertTrue(recorder.paused)
        assertEquals(ControlPanel.Page.SAVE_SYNC, panel.shownPage)
        press(root, "Save with sync")
        assertTrue(recorder.paused)
        assertEquals(listOf("stop"), calls)
    }

    @Test
    fun losingFloorTrackingDoesNotBypassReviewOrDiscardAnExistingPair() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        val live = PanelStatus.snapshot(PanelFixtures.recording())
        val missing = ControlPanel.Scene(reviewedRoom = true, roomIssue = "Waiting for tracking. Look around.")
        panel.render(live.copy(scene = missing))
        panel.stopFromShortcut()
        assertEquals(ControlPanel.Page.SAVE_SYNC, panel.shownPage)
        assertFalse(button(root, "Resume to mark floor").isEnabled)
        assertTrue(calls.isEmpty())
        now += 501
        panel.render(live.copy(scene = missing.copy(syncAction = "Cancel", syncStep = 2)))
        press(root, "Resume to mark 2")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertTrue(calls.isEmpty())
        panel.render(live.copy(scene = missing.copy(syncPlaced = true)))
        panel.stopFromShortcut()
        assertEquals(listOf("stop"), calls)
        panel.render(live.copy(scene = ControlPanel.Scene()))
        panel.stopFromShortcut()
        assertEquals("Photos only never needs floor marks", listOf("stop", "stop"), calls)
    }

    @Test
    fun welcomeCanSwitchFromManualEntryToPhoneApprovalWithoutOpeningTheCamera() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context, ""))
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        panel.openPairing("")
        panel.renderPairing(WebPairing.View(WebPairing.Step.ENTRY, "Open Companion Scan on your computer."))
        lay(root)
        press(root, "Enter code")
        val code = shown<EditText>(root).last()
        code.setText("ABCD-EFJK")
        assertTrue(shown<View>(root).none { it.contentDescription == "Use phone" })
        press(root, "Back")
        assertTrue(code.text.isEmpty())
        assertEquals(ControlPanel.Page.PAIR, panel.shownPage)
        press(root, "Use phone")
        assertEquals(ControlPanel.Page.ACCOUNT, panel.shownPage)
        assertEquals(listOf("open account"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCode()))
        press(root, "Cancel")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertEquals(listOf("open account", "cancel sign-in"), calls)
    }

    /** A Companion Hub's login turns a QR and a code away. The page says who Use phone is for, before a try and after one. */
    @Test
    fun pairingPointsToUsePhoneForAScanServerOnACompanionHub() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context, ""))
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        panel.openPairing("")
        panel.renderPairing(WebPairing.View(WebPairing.Step.ENTRY, "Open Companion Scan on your computer."))
        lay(root)
        val heading = shown<android.widget.TextView>(root).single { it.text.contains("Companion Hub") }
        assertTrue("The heading over Use phone", heading.parent === button(root, "Use phone").parent)
        assertEquals("One line, so the page keeps its layout", 1, heading.lineCount)
        panel.renderPairing(WebPairing.View(WebPairing.Step.ENTRY, WebPairing.LOGIN_IN_FRONT))
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == WebPairing.LOGIN_IN_FRONT })
        val page = shown<ScrollView>(root).single()
        assertTrue("Use phone stays in view", page.getChildAt(0).height <= page.height)
        press(root, "Use phone")
        assertEquals(ControlPanel.Page.ACCOUNT, panel.shownPage)
        assertEquals(listOf("open account"), calls)
    }

    @Test
    fun webPairingBeforePanelCreationKeepsTheEntryAndAllowsManualSignInWithoutScanning() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val settings = settings(context).apply { serverAddress = "https://old.example.org" }
        panel.openPairing(PanelFixtures.SERVER)
        panel.renderPairing(WebPairing.View(WebPairing.Step.ENTRY, "Enter the code"))
        val root = panel.build(context, settings)
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCode()))
        lay(root)
        assertEquals(ControlPanel.Page.PAIR, panel.shownPage)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == "Enter the code" })
        assertTrue(shown<EditText>(root).isEmpty())
        assertTrue(button(root, "Scan QR").isEnabled)
        press(root, "Enter code")
        lay(root)
        val fields = shown<EditText>(root)
        assertEquals(PanelFixtures.SERVER, fields.first().text.toString())
        assertEquals("https://old.example.org", settings.serverAddress)
        assertTrue(shown<View>(root).none { it.contentDescription == "Scan QR" })
        fields.last().setText("abcd-efjk")
        assertEquals("ABCD-EFJK", fields.last().text.toString())
        press(root, "Use code")
        assertEquals(listOf("manual code"), calls)
    }

    @Test
    fun verifiedPairingReturnsToStartAndWaitsForAnExplicitPress() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        panel.openPairing(PanelFixtures.SERVER)
        panel.renderPairing(WebPairing.View(WebPairing.Step.MATCH, "Compare the digits", "014523"))
        assertEquals(ControlPanel.Page.PAIR, panel.shownPage)
        panel.renderPairing(WebPairing.View(WebPairing.Step.DONE, "Signed in"))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready().copy(message = PanelStatus.signedInPrompt(false))))
        lay(root)
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Select Start scan") })
        assertTrue(shown<android.widget.TextView>(root).none { it.text.contains("014523") })
        assertTrue(calls.isEmpty())
        press(root, "Start scan")
        assertEquals(listOf("start"), calls)
    }

    @Test
    fun coldManualPairingWaitsForCameraAccessThenAnExplicitStart() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        panel.openPairing(PanelFixtures.SERVER)
        panel.renderPairing(WebPairing.View(WebPairing.Step.DONE, "Signed in"))
        val root = panel.build(context, settings(context))
        val ready = PanelFixtures.ready()
        val cold = PanelStatus.snapshot(ready.copy(cameraNeedsAction = true, message = PanelStatus.signedInPrompt(true)))
        assertFalse(cold.canStart)
        panel.render(cold)
        lay(root)
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertTrue(calls.isEmpty())
        press(root, "Enable camera")
        assertEquals(listOf("enable camera"), calls)
        panel.render(PanelStatus.snapshot(ready.copy(cameraSize = null, startRefusal = "Camera opening")))
        lay(root)
        assertFalse(button(root, "Opening camera…").isEnabled)
        panel.render(PanelStatus.snapshot(ready))
        lay(root)
        assertEquals(listOf("enable camera"), calls)
        press(root, "Start scan")
        assertEquals(listOf("enable camera", "start"), calls)
    }

    @Test
    fun webPairingShowsTheServerBeforeConnectingAndTheMatchBeforeApproval() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCode()))
        panel.openAccount(ControlPanel.Page.MAIN)
        lay(root)
        press(root, "Scan QR")
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        panel.openPairing(PanelFixtures.SERVER)
        fun screen(name: String, state: WebPairing.View) {
            panel.renderPairing(state)
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            val reading = state.step == WebPairing.Step.READING || name == "10c-match"
            assertEquals(reading, panel.readingQr)
            if (reading) {
                val clear = IntArray(width * (height * 2 / 3))
                bitmap.getPixels(clear, 0, width, 0, 0, width, height * 2 / 3)
                assertTrue("Clear central view for the QR", clear.all { (it ushr 24) == 0 })
                assertTrue(button(root, "Cancel").isEnabled)
            } else {
                assertTrue("Normal panel returns", (bitmap.getPixel(width / 2, height / 2) ushr 24) > 0)
            }
        }
        screen("10-web-qr", WebPairing.View(WebPairing.Step.ENTRY, "On your computer, open Companion Scan and choose “Sign in another device”. Keep the QR code on screen."))
        assertTrue(button(root, "Use phone").isEnabled)
        val welcome = shown<ScrollView>(root).single()
        assertTrue("Both choices fit", welcome.getChildAt(0).height <= welcome.height)
        assertTrue(shown<EditText>(root).isEmpty())
        screen("10e-login-in-front", WebPairing.View(WebPairing.Step.ENTRY, WebPairing.LOGIN_IN_FRONT))
        press(root, "Scan QR")
        screen("10a-reading", WebPairing.View(WebPairing.Step.READING, "Look at the QR on your computer. Keep the code in view above this panel. Images stay on this headset and are never saved."))
        assertTrue(shown<EditText>(root).isEmpty())
        screen("10b-confirm", WebPairing.View(WebPairing.Step.CONFIRM, "Sign in to this Scan server?\n\nhttps://scan.example.ts.net:18443\n\nContinue only if this is the address on your computer. Approval saves it on this headset."))
        assertTrue(shown<View>(root).none { it.contentDescription == "Use phone" })
        press(root, "Connect")
        screen("10c-match", WebPairing.View(WebPairing.Step.MATCH, "Compare all six digits with your computer. Approve there only if they match.", "014523"))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == "014523" })
        val approval = "https://portal.example.org/device?user_code=ABCDEFJK"
        screen("10d-device-grant", WebPairing.View(WebPairing.Step.MATCH,
            "Open CI-Portal on the computer and choose this Scan server. Compare the code before approving. Or scan this QR with your phone.",
            "ABCD-EFJK", approval))
        assertEquals(approval, shown<QrView>(root).single().payload)
        assertNotNull(shown<QrView>(root).single().code)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == "ABCD-EFJK" })
        press(root, "Cancel")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertEquals(listOf("open pairing", "scan qr", "confirm pairing", "cancel pairing"), calls)
    }

    @Test
    fun theWristLensOpensOnlyBelowCopyAndStaysSmokedWhenScrolling() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf())) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        val (width, height) = lay(root)
        val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        fun redraw() {
            lay(root)
            image.eraseColor(0)
            root.draw(Canvas(image))
        }
        fun alphaAt(x: Int, y: Int) = image.getPixel(x, y) ushr 24
        val x = width / 3
        val gap = height * 55 / 100
        redraw()
        assertEquals("passthrough corner", 0, alphaAt(0, 0))
        assertTrue("guidance backing", alphaAt(x, height / 5) >= 240)
        assertTrue("clear space under the short prompt", alphaAt(x, gap) in 150..215)
        assertEquals("key stays opaque", 255, alphaAt(width / 6, height * 4 / 5))
        panel.show(ControlPanel.Page.SETTINGS)
        redraw()
        assertTrue("scrolling controls have no clear band", alphaAt(x, gap) >= 240)
        panel.show(ControlPanel.Page.MAIN)
        redraw()
        assertTrue("the same pane reopens", alphaAt(x, gap) in 150..215)
    }

    @Test
    fun aRayLightsTheKeyAndPressingItRecessesTheFaceWithoutMovingTheTarget() {
        val (root, idle) = draw("16-key-rest", PanelFixtures.ready())
        val (pointed, hover) = draw("16a-key-aim", PanelFixtures.ready()) {
            button(it, "Start scan").isHovered = true
        }
        val (pressed, down) = draw("16b-key-down", PanelFixtures.ready()) {
            button(it, "Start scan").apply { isHovered = true; isPressed = true }
        }
        val start = button(root, "Start scan")
        for (other in listOf(pointed, pressed)) {
            val key = button(other, "Start scan")
            assertEquals(start.width, key.width)
            assertEquals(start.height, key.height)
            assertEquals(start.left, key.left)
            assertEquals(start.top, key.top)
        }
        assertFalse(idle.sameAs(hover))
        assertFalse(hover.sameAs(down))
    }

    @Test
    fun aButtonShowsEachStateInItsFill() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        val start = button(root, "Start scan")
        fun fill() = (start.background as GradientDrawable).color!!.defaultColor
        assertEquals("the camera primary, #c5e8dc", 0xffc5e8dc.toInt(), fill())
        start.isHovered = true
        assertEquals("hovered: lifted a fifth toward white", 0xffd1ede3.toInt(), fill())
        start.isPressed = true
        assertEquals("pressed: darkened a quarter", ControlPanel.ButtonPaint.fill(ControlPanel.ButtonFill.PRIMARY, true, true, true), fill())
        start.isPressed = false
        start.isHovered = false
        panel.render(PanelStatus.snapshot(PanelFixtures.ready().copy(cameraSize = null, startRefusal = "Camera opening")))
        assertFalse(start.isEnabled)
        assertEquals("Unity's fade: 45 % over the panel, in linear light", 0xff89a39b.toInt(), fill())
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertEquals("and back when it can be pressed again", 0xffc5e8dc.toInt(), fill())

        // A button with light ink darkens under the ray instead, so its label keeps 4.5:1 (ButtonPaintTest).
        val details = button(root, "Details")
        details.isHovered = true
        assertEquals(0xff0e3038.toInt(), (details.background as GradientDrawable).color!!.defaultColor)
    }

    @Test
    fun anArmedWithdrawGoesBackOnItsOwn() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        press(root, "Details")
        lay(root)

        // (a) Pressed again too late, with no render between: it arms again, it does not withdraw.
        press(root, ControlPanel.WITHDRAW)
        now += ControlPanel.ARM_MS + 1
        press(root, ControlPanel.CONFIRM_WITHDRAW)
        assertEquals(emptyList<String>(), calls)
        button(root, ControlPanel.CONFIRM_WITHDRAW)
        now += ControlPanel.ARM_MS + 1
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))

        // (b) Nothing left to withdraw: it goes back, and the next press only arms it.
        press(root, ControlPanel.WITHDRAW)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        press(root, ControlPanel.WITHDRAW)
        assertEquals(emptyList<String>(), calls)
        button(root, ControlPanel.CONFIRM_WITHDRAW)

        // (c) Another page: it goes back.
        panel.show(ControlPanel.Page.CONSENT)
        panel.show(ControlPanel.Page.DETAILS)
        button(root, ControlPanel.WITHDRAW)
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun eachAccountButtonKeepsItsOwnColumn() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        val checking = PanelFixtures.signInCodeWithBrowser().let { it.copy(portal = PanelFixtures.portal(PortalSignIn.State.CHECKING, "Getting a code…")) }
        panel.render(PanelStatus.snapshot(checking))
        panel.openAccount(ControlPanel.Page.MAIN)
        lay(root)
        val browserWhileChecking = button(root, ControlPanel.USE_BROWSER).left

        // The code arrives: New code appears in its own column, and Use browser stays where it was, beside Sign out.
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCodeWithBrowser()))
        lay(root)
        val row = listOf("Cancel", "New code", ControlPanel.USE_BROWSER, "Sign out").map { button(root, it).left }
        assertEquals(row.sorted(), row)
        assertEquals(4, row.toSet().size)
        assertEquals(browserWhileChecking, row[2])

        // Nothing for the browser: three columns, and Sign out in the last.
        panel.render(PanelStatus.snapshot(PanelFixtures.signedInFound()))
        lay(root)
        assertTrue(shown<View>(root).none { it.contentDescription == ControlPanel.USE_BROWSER })
        assertTrue(button(root, "Sign out").left > button(root, "Back").left)
    }

    @Test
    fun theAccountCannotChangeWhileAScanRuns() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.accountWhileScanning()))
        panel.openAccount(ControlPanel.Page.MAIN)
        lay(root)
        assertFalse(button(root, "Sign out").isEnabled)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording().copy(session = null)))
        assertFalse(button(root, "New code").isEnabled)
        panel.render(PanelStatus.snapshot(PanelFixtures.signInExpired()))
        assertTrue(button(root, "New code").isEnabled)
    }

    @Test
    fun withdrawAsksToBePressedAgain() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        press(root, "Details")
        lay(root)

        press(root, ControlPanel.WITHDRAW)
        assertEquals("the first press only arms it", emptyList<String>(), calls)
        button(root, ControlPanel.CONFIRM_WITHDRAW)
        // Not pressed again within the time: it goes back.
        now += ControlPanel.ARM_MS + 1
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        button(root, ControlPanel.WITHDRAW)

        // Another button puts it back.
        press(root, ControlPanel.WITHDRAW)
        press(root, "Back")
        press(root, "Details")
        button(root, ControlPanel.WITHDRAW)

        // Pressed again in time: withdrawn.
        press(root, ControlPanel.WITHDRAW)
        now += ControlPanel.ARM_MS - 1
        press(root, ControlPanel.CONFIRM_WITHDRAW)
        assertEquals(listOf("withdraw"), calls)

        // Nothing sent, nothing to withdraw.
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertFalse(button(root, ControlPanel.WITHDRAW).isEnabled)
    }

    @Test
    fun deletingLocalMapsAsksToBePressedAgain() {
        val calls = mutableListOf<String>()
        val context = context()
        val actions = object : ControlPanel.Actions by Recorder(calls) {
            override fun onDeleteLocalMaps() { calls += "delete maps" }
        }
        val panel = ControlPanel(actions) { now }
        val root = panel.build(context, settings(context))
        val state = PanelStatus.snapshot(PanelFixtures.ready())
        panel.render(state)
        press(root, "Settings")
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == "None on this headset" })
        assertFalse(button(root, ControlPanel.DELETE_MAPS).isEnabled)

        panel.render(state.copy(localMaps = 3))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == "3 on this headset" })
        press(root, ControlPanel.DELETE_MAPS)
        assertEquals("the first press only arms it", emptyList<String>(), calls)
        button(root, ControlPanel.CONFIRM_DELETE_MAPS)
        // Not pressed again within the time, or another button in between: it goes back.
        now += ControlPanel.ARM_MS + 1
        panel.render(state.copy(localMaps = 3))
        press(root, ControlPanel.DELETE_MAPS)
        press(root, "Back")
        press(root, "Settings")
        press(root, ControlPanel.DELETE_MAPS)
        now += ControlPanel.ARM_MS - 1
        press(root, ControlPanel.CONFIRM_DELETE_MAPS)
        assertEquals(listOf("delete maps"), calls)
        button(root, ControlPanel.DELETE_MAPS)
    }

    @Test
    fun everyControlReachesItsAction() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)

        press(root, "Start scan")
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        press(root, "Stop & save")
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(session = null)))
        press(root, "Settings")
        shown<EditText>(root).first { it.text.toString() == PanelFixtures.SERVER }.setText("https://scan.example.org:5174")
        press(root, "Save")
        press(root, "Clear")
        press(root, "Sign in by phone")
        assertEquals(ControlPanel.Page.ACCOUNT, panel.shownPage)
        panel.render(PanelStatus.snapshot(PanelFixtures.signInCode()))
        press(root, "New code")
        press(root, "Cancel")
        assertEquals("back to Settings, where it was opened", ControlPanel.Page.SETTINGS, panel.shownPage)
        press(root, "Left hand")
        press(root, "Left hand")
        press(root, "Right hand")
        press(root, "Off")
        press(root, "Download")
        press(root, "Show splat")
        press(root, "Hide splat")
        shown<CheckBox>(root).forEach { it.performClick() }
        press(root, "Back")

        press(root, "Details")
        press(root, "Back")

        // Signed in to the Companion Account with a typed address: the browser sign-in is offered for it.
        panel.render(PanelStatus.snapshot(PanelFixtures.signedInTyped()))
        panel.openAccount(ControlPanel.Page.MAIN)
        press(root, ControlPanel.USE_BROWSER)
        press(root, "Sign out")
        press(root, "Back")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)

        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.CONSENT)
        press(root, "Allow")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        panel.show(ControlPanel.Page.CONSENT)
        press(root, "Not now")

        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
        press(root, "Details")
        press(root, ControlPanel.WITHDRAW)
        press(root, ControlPanel.CONFIRM_WITHDRAW)
        press(root, "Back")
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        press(root, "Start scan")

        assertEquals(
            listOf(
                "start", "stop",
                "save https://scan.example.org:5174", "save ", "open account", "new code", "cancel sign-in",
                "stylus left", "stylus right", "stylus off",
                "load kitchen.splat.ply", "show local", "hide",
                "dataset true", "identify false", "mirror false",
                "browser sign-in", "sign out",
                "consent true", "consent false",
                "withdraw",
                "start",
            ),
            calls,
        )
    }

    @Test
    fun settingsRowsShareFooterColumnsAndKeepBothWristTargetsInReach() {
        val c = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(c, settings(c)) as ViewGroup
        panel.show(ControlPanel.Page.SETTINGS)
        fun bounds(view: View) = android.graphics.Rect(0, 0, view.width, view.height).also {
            root.offsetDescendantRectToMyCoords(view, it)
        }
        fun key(name: String) = bounds(button(root, name))
        fun heading(name: String) = bounds(shown<android.widget.TextView>(root).single { it.text == name })
        fun aligned(label: String, name: String) {
            val title = heading(label)
            val action = key(name)
            assertEquals(label, key("Back").left, title.left)
            assertEquals(label, key("Server").left.toDouble(), action.left.toDouble(), 1.0)
            assertEquals(label, title.exactCenterY().toDouble(), action.exactCenterY().toDouble(), 1.0)
            assertTrue(label, action.height() >= (52f * DPI / 160f).roundToInt())
        }
        for (signedIn in listOf(false, true)) {
            panel.render(PanelStatus.snapshot(if (signedIn) PanelFixtures.ready() else PanelFixtures.noServer()))
            lay(root)
            assertEquals(key("Back").left, heading("SETTING").left)
            assertEquals(key("Controls").left, heading("CURRENT").left)
            assertEquals(key("Server").left, heading("ACTION").left)
            if (signedIn) {
                aligned("Account", "Manage")
                aligned("Room", "Join room")
            } else {
                aligned("Portal", "Scan QR")
                aligned("Recovery", "Recover guest scan")
            }
            aligned("Menu wrist", "Right wrist")
            aligned("Typed address", "Save")
            val field = shown<EditText>(root).first()
            val address = bounds(field)
            assertTrue("example URL visible", field.layout.getLineWidth(0) <= address.width() - field.paddingLeft - field.paddingRight)
            assertEquals(key("Controls").left.toDouble(), address.left.toDouble(), 1.0)
            assertEquals(key("Server").right.toDouble(), address.right.toDouble(), 1.0)
            assertEquals(key("Controls").left.toDouble(), key("Clear").left.toDouble(), 1.0)
            aligned("Splat", "Download")
            aligned("Visibility", "Hide splat")
            aligned("Licences", "Read licences")
            val left = key("Left wrist")
            val right = key("Right wrist")
            assertEquals(left.top, right.top)
            assertEquals(left.bottom, right.bottom)
            assertEquals(key("Controls").left.toDouble(), left.left.toDouble(), 1.0)
            assertTrue(left.right < right.left && right.bottom < key("Back").top)
        }
    }

    @Test
    fun headerPinAndHandSwitchReturnToTheWristWithoutChangingCapture() {
        val calls = mutableListOf<String>()
        val c = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        val anchor = button(root, "Lock menu here")
        val swap = button(root, "Move menu to right hand")
        assertTrue(anchor.left > swap.right && swap.left > button(root, "Help").right)
        press(root, "Lock menu here")
        assertTrue(button(root, "Return menu to wrist").isSelected)
        press(root, "Help")
        assertEquals(ControlPanel.Page.CONTROLS, panel.shownPage)
        press(root, "Back")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        press(root, "Move menu to right hand")
        assertFalse(button(root, "Lock menu here").isSelected)
        assertEquals(listOf("wrist right"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording().copy(panelWrist = Hand.RIGHT)))
        press(root, "Lock menu here")
        press(root, "Return menu to wrist")
        assertTrue(button(root, "Move menu to left hand").isEnabled)
        assertTrue(button(root, "Stop & save").isEnabled)
        assertEquals(listOf("wrist right"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.RIGHT_HAND)))
        assertFalse(button(root, "Move menu to right hand").isEnabled)
        draw("06j-pinned-right", PanelFixtures.ready().copy(panelWrist = Hand.RIGHT), ControlPanel.Page.SETTINGS) {
            press(it, "Lock menu here")
            lay(it)
        }
    }

    @Test
    fun wristSelectionRemainsVisibleAcrossStylusOverrides() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.SETTINGS)
        assertTrue(button(root, "Left wrist").isSelected)
        press(root, "Right wrist")
        press(root, "Right wrist")
        assertEquals(listOf("wrist right"), calls)
        val right = PanelFixtures.ready().copy(panelWrist = Hand.RIGHT)
        panel.render(PanelStatus.snapshot(right))
        assertTrue(button(root, "Right wrist").isSelected)
        assertTrue(shown<android.widget.TextView>(root).any { "Raise your right wrist" in it.text.toString() })
        panel.render(PanelStatus.snapshot(right.copy(stylus = Stylus.RIGHT_HAND)))
        assertTrue(button(root, "Right wrist").isSelected)
        assertTrue(shown<android.widget.TextView>(root).any { "follows your left wrist" in it.text.toString() })
        press(root, "Left wrist")
        assertTrue(button(root, "Left wrist").isSelected)
        assertEquals(listOf("wrist right", "wrist left"), calls)
    }

    @Test
    fun directFingerTapAcrossTheWholePrimaryRowStartsOnceAndCancelledOrEarlyTouchesDoNothing() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c)) as android.view.ViewGroup
        val activity = org.robolectric.Robolectric.buildActivity(android.app.Activity::class.java).setup()
        try {
            val (width, height) = lay(root)
            activity.get().setContentView(root, android.view.ViewGroup.LayoutParams(width, height))
            val ready = PanelStatus.snapshot(PanelFixtures.ready())
            panel.render(ready)
            fun review(): android.graphics.Rect {
                panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
                lay(root)
                val primary = button(root, "Start + room")
                val rect = android.graphics.Rect(0, 0, primary.width, primary.height)
                root.offsetDescendantRectToMyCoords(primary, rect)
                assertTrue(rect.width() > root.width * .85 && rect.height() > root.height * .13)
                assertTrue(rect.bottom < root.height && rect.top > 0)
                return rect
            }
            fun dispatch(rect: android.graphics.Rect, action: Int, fraction: Float = .5f) {
                val e = MotionEvent.obtain(10L, 10L, action, rect.left + rect.width() * fraction, rect.exactCenterY(), 0)
                try { root.dispatchTouchEvent(e) } finally { e.recycle() }
                // Android posts performClick on UP to the attached view's queue.
                if (action != MotionEvent.ACTION_DOWN) {
                    org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                }
            }
            val rect = review()
            dispatch(rect, MotionEvent.ACTION_DOWN)
            now += 510
            panel.render(ready)
            dispatch(rect, MotionEvent.ACTION_UP)
            assertTrue(calls.isEmpty())
            val second = review()
            now += 510
            dispatch(second, MotionEvent.ACTION_DOWN)
            assertTrue("cancel begins at $second on ${root.width} x ${root.height}", panel.touchingPanel)
            dispatch(second, MotionEvent.ACTION_CANCEL)
            assertFalse(panel.touchingPanel)
            assertTrue(calls.isEmpty())
            for (fraction in listOf(.10f, .50f, .90f)) {
                val hit = review()
                val before = calls.size
                now += 510 // No status render here. The touch must be sufficient.
                dispatch(hit, MotionEvent.ACTION_DOWN, fraction)
                assertTrue(panel.touchingPanel)
                assertTrue(button(root, "Start + room").isPressed)
                dispatch(hit, MotionEvent.ACTION_UP, fraction)
                assertFalse(panel.touchingPanel)
                assertEquals(before + 1, calls.size)
                assertEquals("room true", calls.last())
                assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
            }
        } finally {
            activity.pause().stop().destroy()
        }
    }

    @Test
    fun controllerRoomFallbackNeedsFreshUninterruptedHoldOnMappedReview() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val activity = org.robolectric.Robolectric.buildActivity(android.app.Activity::class.java).setup()
        try {
            val (width, height) = lay(root)
            activity.get().setContentView(root, android.view.ViewGroup.LayoutParams(width, height))
            val ready = PanelStatus.snapshot(PanelFixtures.ready())
            panel.render(ready)
            fun review(mapped: Boolean) {
                panel.askAboutRoom(if (mapped) questSnapshot() else null, PanelFixtures.SERVER)
                now += 510
                panel.render(ready)
                lay(root)
            }
            fun frame(down: Boolean, active: Boolean = true, elapsed: Long = 100): Boolean {
                now += elapsed
                return panel.updateRoomHold(active, down)
            }
            review(false)
            frame(false)
            repeat(12) { assertFalse(frame(true)) }
            panel.show(ControlPanel.Page.MAIN)
            review(true)
            repeat(12) { assertFalse(frame(true)) } // carried into the page
            frame(false)
            repeat(6) { assertFalse(frame(true)) }
            assertFalse(frame(true, active = false))
            repeat(10) { assertFalse(frame(true)) }
            frame(false)
            repeat(4) { assertFalse(frame(true)) }
            assertFalse(frame(true, elapsed = 900)) // render stall
            repeat(10) { assertFalse(frame(true)) }
            assertTrue(calls.isEmpty())
            frame(false)
            repeat(8) { assertFalse(frame(true)) }
            assertTrue(frame(true))
            assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
            repeat(12) { assertFalse(frame(true)) }
            assertEquals(listOf("room true"), calls)
        } finally {
            activity.pause().stop().destroy()
        }
    }

    @Test
    fun pressingAndCancellingASettingsControlHoldsThenReleasesTheWrist() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        val button = button(root, "Right wrist")
        val box = android.graphics.Rect(0, 0, button.width, button.height)
        (root as android.view.ViewGroup).offsetDescendantRectToMyCoords(button, box)
        assertTrue(box.centerY() in 0 until root.height)
        fun dispatch(action: Int) {
            val event = android.view.MotionEvent.obtain(10L, 10L, action, box.exactCenterX(), box.exactCenterY(), 0)
            try {
                root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
        }
        dispatch(android.view.MotionEvent.ACTION_DOWN)
        assertTrue(panel.touchingPanel)
        dispatch(android.view.MotionEvent.ACTION_CANCEL)
        assertFalse(panel.touchingPanel)
    }

    @Test
    fun theStylusRowSaysWhatItIsForAndAPressChangesTheSettingAtOnce() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        val texts = shown<android.widget.TextView>(root).map { it.text.toString() }
        assertTrue(texts.toString(), ControlPanel.STYLUS_TITLE in texts)
        val row = texts.single { it == ControlPanel.STYLUS_ROW }
        val says = listOf(
            "Logitech MX Ink",
            "same hand as in the Quest's own MX Ink settings",
            "Point the stylus at a button and press the middle button.",
            "The panel follows your other wrist, or waits in front of you.",
        )
        for (words in says) assertTrue("\"$words\" in: $row", words in row)
        // This build reads neither the tip's pressure nor the tip on a real surface, so the row speaks of neither; and
        // whether a touch of the tip presses is not known until it is tried on a headset, so it does not promise that.
        for (words in listOf("pressure", "surface", "tip")) assertFalse("\"$words\" in: $row", words in row.lowercase())
        fun selected() = listOf("Off", "Right hand", "Left hand").map { button(root, it).isSelected }
        assertEquals("off until set", listOf(true, false, false), selected())
        // Before any press, the row shows what the activity hands over in each state.
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.LEFT_HAND)))
        assertEquals("the state's choice", listOf(false, false, true), selected())
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertEquals(listOf(true, false, false), selected())

        press(root, "Left hand")
        assertEquals(listOf("stylus left"), calls)
        assertEquals("shown at once", listOf(false, false, true), selected())
        press(root, "Left hand")
        assertEquals("the choice shown already does nothing", listOf("stylus left"), calls)
        // The activity keeps it and hands it back in the next state: the row stays on it.
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.LEFT_HAND)))
        assertEquals(listOf(false, false, true), selected())
        press(root, "Off")
        assertEquals(listOf("stylus left", "stylus off"), calls)
        assertEquals(listOf(true, false, false), selected())
    }

    @Test
    fun theMainPagesHelpLineSaysHowAStylusPressesAndWhichHandThePanelFollows() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        fun notice() = shown<android.widget.TextView>(root).single { "The panel follows" in it.text.toString() || it.text.endsWith(ControlPanel.HELP) }
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        assertTrue(notice().text.toString(), notice().text.endsWith(ControlPanel.HELP))

        assertTrue("Raise your left wrist." in notice().text.toString())
        panel.render(PanelStatus.snapshot(PanelFixtures.ready().copy(panelWrist = Hand.RIGHT)))
        assertTrue("Raise your right wrist." in notice().text.toString())
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.LEFT_HAND)))
        val left = notice().text.toString()
        for (words in listOf("Point the stylus at a button and press the middle button.", "The panel follows your right wrist, or waits in front of you.")) {
            assertTrue("\"$words\" in: $left", words in left)
        }
        assertFalse("a stylus does not pinch: $left", "pinch" in left)
        assertFalse("a touch of the tip is not promised: $left", "tip" in left)
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.RIGHT_HAND)))
        assertTrue(notice().text.toString(), notice().text.endsWith("The panel follows your left wrist, or waits in front of you."))

        // Under a message and a warning, the stylus line still fits whole, at no less than the notice's least size: 15 sp,
        // the status text's, which is 27 px at 288 dpi.
        panel.render(PanelStatus.snapshot(PanelFixtures.withMessage().copy(stylus = Stylus.LEFT_HAND)))
        lay(root)
        val layout = notice().layout
        assertEquals(notice().text.toString(), 0, layout.getEllipsisCount(layout.lineCount - 1))
        assertEquals(27, notice().autoSizeMinTextSize)
        assertTrue("${notice().textSize} px", notice().textSize >= notice().autoSizeMinTextSize)

        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertTrue(notice().text.toString(), notice().text.endsWith(ControlPanel.HELP))
    }

    @Test
    fun theHelpLineFollowsTheHandTheMxInkLayerFindsTheStylusInWhenOnlyThatHandChanges() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        fun notice() = shown<android.widget.TextView>(root).single { "The panel follows" in it.text.toString() || it.text.endsWith(ControlPanel.HELP) }.text.toString()
        fun follows(hand: String) = "The panel follows your $hand wrist, or waits in front of you."
        // Set for the right hand, with the stylus found in the left: the panel goes over the right hand.
        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.RIGHT_HAND, Hand.LEFT)))
        lay(root)
        assertTrue(notice(), notice().endsWith(follows("right")))
        // The same setting with the stylus in the right hand: only the held hand changed, and the line with it.
        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.RIGHT_HAND, Hand.RIGHT)))
        assertTrue(notice(), notice().endsWith(follows("left")))
        // Docked, or in neither hand: the hands the panel has without a stylus, and the help that says so.
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(stylus = Stylus.RIGHT_HAND, mxInk = MxInkFinding(active = true, left = false, right = false))))
        assertTrue(notice(), notice().endsWith(ControlPanel.HELP))
        // Without the layer, the setting decides as before.
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.RIGHT_HAND)))
        assertTrue(notice(), notice().endsWith(follows("left")))
    }

    @Test
    fun theMxInkLineUnderTheStylusRowShowsOnlyWhileTheLayerFindsTheStylusInAHand() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.show(ControlPanel.Page.SETTINGS)
        fun texts() = shown<android.widget.TextView>(root).map { it.text.toString() }
        fun found() = texts().filter { "MX Ink found" in it }
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        assertEquals("no layer, no line", emptyList<String>(), found())

        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.OFF, Hand.RIGHT)))
        lay(root)
        assertEquals("with the setting Off, a stylus in the right hand already presses", listOf("MX Ink found in your right hand."), found())
        // It sits under the Stylus row's buttons, before the next section.
        val texts = texts()
        val at = texts.indexOf(found().single())
        assertTrue(texts.toString(), texts.indexOf(ControlPanel.STYLUS_ROW) < at && at < texts.indexOf("Splat"))
        fun line() = shown<android.widget.TextView>(root).single { "MX Ink found" in it.text.toString() }.layout
        assertEquals("whole", 0, line().getEllipsisCount(line().lineCount - 1))

        // In the left hand with the setting Off, the stylus is in the hand the panel follows: the longest line, whole, in
        // two lines at most.
        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.OFF, Hand.LEFT)))
        lay(root)
        val left = "MX Ink found in your left hand. Turn Stylus on to move the panel to your right wrist."
        assertEquals(listOf(left), found())
        assertEquals("whole", 0, line().getEllipsisCount(line().lineCount - 1))
        assertEquals("whole", left.length, line().getLineEnd(line().lineCount - 1))
        assertTrue("${line().lineCount} lines", line().lineCount <= 2)

        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.LEFT_HAND, Hand.LEFT)))
        assertEquals(listOf("MX Ink found in your left hand"), found())
        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.RIGHT_HAND, Hand.LEFT)))
        assertEquals("the layer's hand, whatever the setting", listOf("MX Ink found in your left hand"), found())
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(stylus = Stylus.RIGHT_HAND, mxInk = MxInkFinding(active = true, left = false, right = false))))
        assertEquals("docked or in neither hand", emptyList<String>(), found())
        panel.render(PanelStatus.snapshot(PanelFixtures.mxInkFound(Stylus.RIGHT_HAND, Hand.RIGHT)))
        assertEquals(listOf("MX Ink found in your right hand"), found())
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.RIGHT_HAND)))
        assertEquals("the layer not loaded", emptyList<String>(), found())
        // The rest of the row stays as it is with the layer and without it.
        assertTrue(ControlPanel.STYLUS_ROW in texts())
    }

    @Test
    fun anInvalidAddressIsExplainedBesideTheFieldAndNeverSaved() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context))
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        panel.render(ready)
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        val field = shown<EditText>(root).first()
        fun errors() = shown<android.widget.TextView>(root).filter { it.text.startsWith("Not saved") }
        for (value in listOf("http://scan.example.org:5173", "https://scan.example.org/?key=example")) {
            field.setText(value)
            press(root, "Save")
            panel.render(ready)
            lay(root)
            val error = errors().single()
            assertFalse(error.text.toString(), error.text.contains("key=example"))
            assertTrue(error.text.toString(), error.text.contains(if (value.startsWith("http:")) "https://" else "query"))
            assertEquals(0, error.layout.getEllipsisCount(error.layout.lineCount - 1))
            assertTrue(shown<android.widget.TextView>(root).any { it.text.toString() == ready.serverInUse })
            assertTrue(calls.toString(), calls.isEmpty())
        }
        field.setText(PanelFixtures.TYPED)
        assertTrue(errors().isEmpty())
        press(root, "Save")
        assertEquals(listOf("save ${PanelFixtures.TYPED}"), calls)
    }

    @Test
    fun settingsSaysWhichServerIsInUseAndCanClearTheTypedAddress() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(context, settings(context, PanelFixtures.TYPED))
        panel.render(PanelStatus.snapshot(PanelFixtures.signedInFoundAndTyped()))
        panel.show(ControlPanel.Page.SETTINGS)
        lay(root)
        val texts = shown<android.widget.TextView>(root).map { it.text.toString() }
        assertTrue(texts.toString(), "In use: scan.example.org:5173, from your Companion Account, not the typed address" in texts)
        // Clear empties the field and saves the empty address, so the account's server is the only one left.
        press(root, "Clear")
        assertEquals(listOf("save "), calls)
        assertTrue(shown<EditText>(root).none { it.text.toString() == PanelFixtures.TYPED })
        // Nothing typed: nothing to clear.
        panel.render(PanelStatus.snapshot(PanelFixtures.signedInFound()))
        assertFalse(button(root, "Clear").isEnabled)
    }

    @Test
    fun theServerRowSaysWhyTheTypedAddressIsInUseAndFitsAtItsLeastSize() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context, PanelFixtures.TYPED))
        fun signedIn(portal: PortalSignIn.View) = PanelFixtures.inputs(serverAddress = PanelFixtures.TYPED, session = null, portal = portal)
        val state = PortalSignIn.State.SIGNED_IN
        val cases = listOf(
            PanelFixtures.signedInTyped() to "your account lists none",
            signedIn(
                PanelFixtures.portal(
                    state,
                    account = true,
                    answering = false,
                    scanServerProblem = "Your Scan server at scan.example.org:5173 does not answer from this headset.",
                ),
            ) to "your account's not answering",
            signedIn(PanelFixtures.portal(state, account = true, answering = false)) to "checking your account's",
            signedIn(PanelFixtures.portal(state, account = true, found = null)) to "looking for your account's",
            signedIn(
                PanelFixtures.portal(state, account = true, found = null, discoveryProblem = "Couldn't ask the CI Portal for your servers (HTTP 500)."),
            ) to "your account's not found",
        )
        panel.show(ControlPanel.Page.SETTINGS)
        for ((inputs, why) in cases) {
            val snapshot = PanelStatus.snapshot(inputs)
            panel.render(snapshot)
            lay(root)
            assertEquals("lab.example.org:5173 · typed: $why", snapshot.server.value)
            val value = shown<android.widget.TextView>(root).single { it.text.toString() == snapshot.serverInUse }
            assertTrue(value.text.toString(), (0 until value.lineCount).all { value.layout.getEllipsisCount(it) == 0 })
        }
    }

    @Test
    fun liveTagsLeaveRoomForTheGuideAndDisappearAfterCapture() {
        val scan = PanelFixtures.recording()
        val labels = listOf("chair", "chair", "dining table", "cup")
        val live = scan.copy(capture = scan.capture.copy(
            liveTags = labels, tagState = "Looking for objects…",
            angles = CaptureAngles(down = true), warnings = listOf("Tracking interrupted"),
        ))
        val (root, _) = draw("02d-main-live-tags", live)
        val texts = shown<android.widget.TextView>(root)
        val value = texts.single { it.text.toString() == "chair · dining table · cup" }
        val guide = texts.single { it.text.contains("ceiling meets the wall") }
        assertEquals(ControlPanel.Theme.ACCENT, value.currentTextColor)
        assertTrue(listOf(value, guide).all { view ->
            view.lineCount > 0 && (0 until view.lineCount).all { view.layout.getEllipsisCount(it) == 0 }
        })
        assertTrue(button(root, "Stop & save").isEnabled)
        val idle = PanelFixtures.ready()
        val saved = idle.copy(capture = idle.capture.copy(liveTags = labels, tagState = "3 tags saved"))
        val (summary, _) = draw("02e-main-tags-saved", saved)
        val summaryText = shown<android.widget.TextView>(summary)
        assertTrue(summaryText.any { it.text.toString() == "3 tags saved" })
        assertTrue(summaryText.none { it.text.contains("chair") })
        assertTrue(button(summary, "Start scan").isEnabled)
    }

    @Test
    fun sceneSupportsTouchSelectionFrozenFramesPlanesAndLiveHighlight() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val chair = ControlPanel.SceneItem("chair-1", "Chair", "91% confidence", listOf(.1f, .1f, .9f, .9f))
        val cup = ControlPanel.SceneItem("cup-2", "Cup", "89% confidence", listOf(.4f, .4f, .6f, .6f))
        val floor = ControlPanel.SceneItem("floor-1", "Floor", "4.1 × 3.2 m")
        val frame = ControlPanel.SceneFrame(7, listOf(chair, cup))
        val scene = ControlPanel.Scene(
            frames = listOf(frame.copy(index = 3, objects = listOf(chair)), frame),
            planes = listOf(floor), status = "1 room plane", sessionId = "capture-a",
        )
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(
            scene = scene, tags = ControlPanel.Status("Chair · Cup", ControlPanel.Tone.OK),
        )
        fun screenshot(name: String) {
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        panel.render(live)
        lay(root)
        press(root, "Highlight Chair")
        assertEquals(listOf("scene 7 chair-1"), calls)
        press(root, "Scene")
        lay(root)
        assertTrue(says("91% confidence"))
        val image = shown<SceneImage>(root).single()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(10, 30, action, image.width / 2f, image.height / 2f, 0)
            try { assertTrue(image.dispatchTouchEvent(event)) } finally { event.recycle() }
        }
        assertEquals("scene 7 cup-2", calls.last())
        assertTrue(says("89% confidence"))
        screenshot("11-scene-selection")
        press(root, "Ask")
        lay(root)
        assertTrue(says("Possible Cup"))
        assertTrue(says("speech unavailable"))
        press(root, "Where is it?")
        assertTrue(says("middle center in frame 7"))
        press(root, "How many?")
        assertTrue(says("Frame 7 has 1 box labeled “Cup”"))
        press(root, "Next view")
        assertTrue(says("floor"))
        press(root, "Back")
        lay(root)
        panel.render(live.copy(scene = scene.copy(frames = scene.frames + frame.copy(index = 9))))
        assertTrue(says("Frozen · Frame 7"))
        press(root, "Previous")
        assertTrue(says("Frozen · Frame 3"))
        press(root, "1 · Chair")
        assertEquals("scene null null", calls.last())
        press(root, "Next")
        press(root, "Go live")
        assertTrue(says("Live · Frame 9"))
        press(root, "Planes 1")
        press(root, "1 · Floor")
        assertTrue(says("4.1 × 3.2 m"))
        assertEquals("scene null floor-1", calls.last())
        screenshot("11a-scene-plane")
        press(root, "Ask")
        lay(root)
        assertTrue(says("Floor from Quest Space Setup"))
        press(root, "Where is it?")
        assertTrue(says("yellow Floor"))
        assertTrue(shown<View>(root).none { it.contentDescription == "Save map" })
        press(root, "Back")
        press(root, "Back")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertEquals("scene null floor-1", calls.last())
        panel.setSceneSelectionFromGaze("cup-2")
        press(root, "Scene")
        assertTrue(says("89% confidence"))
        assertEquals("scene null floor-1", calls.last())
        press(root, "Clear")
        assertEquals("scene null null", calls.last())
        assertTrue(says("press A"))
        press(root, "Freeze")
        panel.render(live.copy(scene = ControlPanel.Scene(sessionId = "capture-b")))
        assertFalse(says("Frame 9"))
        press(root, "Stop & save")
        assertEquals("stop", calls.last())
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
    }

    @Test
    @Config(qualifiers = "w900dp-h900dp-xhdpi")
    fun sdkFingerContactRecoversMissingAndroidTapsWithoutDoublingOrBypassingReview() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c)) as ViewGroup
        val activity = org.robolectric.Robolectric.buildActivity(android.app.Activity::class.java).setup()
        try {
            val (width, height) = lay(root)
            activity.get().setContentView(root, ViewGroup.LayoutParams(width, height))
            val ready = PanelStatus.snapshot(PanelFixtures.ready())
            val looper = org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper())
            fun settle() {
                now += 120
                looper.idleFor(java.time.Duration.ofMillis(120))
                lay(root)
            }
            fun at(label: String): Pair<Float, Float> {
                lay(root)
                val b = button(root, label)
                val rect = android.graphics.Rect(0, 0, b.width, b.height)
                root.offsetDescendantRectToMyCoords(b, rect)
                return rect.exactCenterX() / root.width to rect.exactCenterY() / root.height
            }
            fun finger(p: Pair<Float, Float>, edge: PanelContact.Edge, source: Long = 1L) =
                panel.finger(source, edge, p.first, p.second)
            fun tap(p: Pair<Float, Float>) {
                finger(p, PanelContact.Edge.SELECT)
                now += 40
                finger(p, PanelContact.Edge.RELEASE)
                finger(p, PanelContact.Edge.LEAVE)
            }
            fun native(p: Pair<Float, Float>, action: Int, time: Long = now) {
                val e = MotionEvent.obtain(time, time, action, p.first * root.width, p.second * root.height, 0)
                try { root.dispatchTouchEvent(e) } finally { e.recycle() }
            }
            panel.render(ready)
            settle()
            val start = at("Start scan")
            finger(start, PanelContact.Edge.SELECT)
            finger(start, PanelContact.Edge.CANCEL)
            finger(start, PanelContact.Edge.RELEASE)
            settle()
            finger(start, PanelContact.Edge.SELECT)
            finger(.05f to .01f, PanelContact.Edge.MOVE)
            finger(start, PanelContact.Edge.RELEASE)
            settle()
            finger(start, PanelContact.Edge.SELECT)
            finger(start, PanelContact.Edge.RELEASE, 2L)
            settle()
            panel.cancelContact()
            assertTrue(calls.isEmpty())
            tap(start)
            native(start, MotionEvent.ACTION_DOWN)
            native(start, MotionEvent.ACTION_UP)
            settle()
            assertEquals(listOf("start"), calls)
            tap(start)
            native(start, MotionEvent.ACTION_DOWN)
            native(start, MotionEvent.ACTION_CANCEL)
            settle()
            assertEquals(listOf("start"), calls)
            tap(start)
            settle()
            assertEquals(listOf("start", "start"), calls)
            panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
            settle()
            val primary = at("Start + room")
            tap(primary)
            now += 500
            panel.render(ready)
            settle()
            assertEquals(2, calls.size)
            native(primary, MotionEvent.ACTION_DOWN)
            assertTrue(panel.touchingPanel)
            assertTrue(panel.pressingCaptureControl)
            panel.cancelContact()
            assertFalse(panel.touchingPanel)
            assertFalse(panel.pressingCaptureControl)
            native(primary, MotionEvent.ACTION_UP)
            settle()
            assertEquals(2, calls.size)
            tap(primary)
            panel.cancelContact() // lost tracking or paused before the Android grace period ended
            settle()
            assertEquals(2, calls.size)
            val timeOfPress = now
            tap(primary)
            settle()
            assertEquals("room true", calls.last())
            panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
            settle()
            val stop = at("Stop & save")
            // A delayed delivery at the left of the old review row can land on Stop.
            native(stop, MotionEvent.ACTION_DOWN, timeOfPress)
            native(stop, MotionEvent.ACTION_UP, timeOfPress + 40)
            settle()
            assertEquals(3, calls.size)
            tap(stop)
            panel.render(ready) // the square now means Start
            settle()
            assertEquals(3, calls.size)
            panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
            settle()
            tap(stop)
            settle()
            assertEquals(listOf("start", "start", "room true", "stop"), calls)
            panel.render(ready)
            settle()
            native(start, MotionEvent.ACTION_DOWN)
            native(start, MotionEvent.ACTION_UP)
            settle()
            assertEquals(listOf("start", "start", "room true", "stop", "start"), calls)
        } finally {
            activity.pause().stop().destroy()
        }
    }

    private fun questPlanes(window: Boolean = false): List<RoomPlane> {
        val floor = listOf(Vec3.ZERO, Vec3.X * 4.0, Vec3(4.0, 0.0, 3.0), Vec3.Z * 3.0)
        val ceiling = floor.map { it + Vec3.Y * 2.6 }
        return buildList {
            add(RoomPlane(-1, "Floor", floor))
            add(RoomPlane(-2, "Ceiling", ceiling))
            for (i in floor.indices) {
                val j = (i + 1) % floor.size
                add(RoomPlane(-3L - i, "Wall", listOf(floor[i], floor[j], ceiling[j], ceiling[i])))
            }
            add(RoomPlane(-7, "Door frame", listOf(
                Vec3(.5, 0.0, 3.0), Vec3(1.4, 0.0, 3.0), Vec3(1.4, 2.1, 3.0), Vec3(.5, 2.1, 3.0),
            )))
            if (window) add(RoomPlane(-8, "Window", listOf(
                Vec3(4.0, .9, .5), Vec3(4.0, .9, 1.9), Vec3(4.0, 2.0, 1.9), Vec3(4.0, 2.0, .5),
            )))
        }
    }

    private fun questSnapshot(window: Boolean = false) = questPlanes(window).let { planes ->
        RoomCapture.begin(1, planes)!!.snapshot(1, planes)!!
    }

    @Test
    fun mappedRoomStaysUpperLeftWithGuidanceBesideItAndFixedCaptureTargetsBelow() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c)) as ViewGroup
        val floor = questPlanes()
        val scene = ControlPanel.Scene(
            roomLoaded = true, roomSurfaces = floor,
            planes = floor.map { ControlPanel.SceneItem(it.id.toString(), it.label, "Quest outline") },
        )
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        fun bounds(v: View) = android.graphics.Rect(0, 0, v.width, v.height).also {
            root.offsetDescendantRectToMyCoords(v, it)
        }
        fun checkSplit(copy: View, key: String): android.graphics.Rect {
            val map = bounds(shown<RoomMapView>(root).single())
            val text = bounds(copy)
            val button = bounds(button(root, key))
            assertTrue(map.left == button.left && map.width() >= root.width * .38f)
            assertTrue(map.top < root.height * .16f && map.height() >= root.height * .40f)
            assertTrue(map.right < text.left && text.right <= root.width)
            assertTrue(map.top == text.top && map.bottom < button.top && text.bottom < button.top)
            return map
        }
        panel.render(ready)
        lay(root)
        val square = bounds(button(root, "Start scan"))
        assertTrue(shown<RoomMapView>(root).isEmpty())
        panel.render(ready.copy(scene = scene))
        lay(root)
        val loaded = shown<android.widget.TextView>(root).single { it.text == "Room loaded" }
        val readyMap = checkSplit(loaded, "Start scan")
        assertEquals(square, bounds(button(root, "Start scan")))
        assertTrue(shown<RoomMapView>(root).single().performClick())
        assertEquals(ControlPanel.Page.SCENE, panel.shownPage)
        panel.render(ready.copy(scene = scene))
        panel.show(ControlPanel.Page.MAIN)
        lay(root)
        assertEquals(readyMap, bounds(shown<RoomMapView>(root).single()))

        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER, destination = "Long destination ".repeat(40))
        lay(root)
        val scroll = shown<ScrollView>(root).single()
        val review = checkSplit(scroll, "Start + room")
        val primary = bounds(button(root, "Start + room"))
        scroll.scrollTo(0, scroll.getChildAt(0).height)
        assertTrue(scroll.scrollY > 0)
        assertEquals(primary, bounds(button(root, "Start + room")))
        assertEquals(review, bounds(shown<RoomMapView>(root).single()))
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
        lay(root)
        assertEquals(0, scroll.scrollY)
        panel.show(ControlPanel.Page.MAIN)
        val upload = "130 sent · 12 queued · 2 failed"
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(
            scene = scene, scanGuide = "Walk slowly", keyframes = ControlPanel.Status(upload, ControlPanel.Tone.BUSY),
        ))
        lay(root)
        val cue = shown<android.widget.TextView>(root).single { it.text == "Walk slowly" }
        assertEquals(readyMap, checkSplit(cue, "Stop & save"))
        val counts = shown<android.widget.TextView>(root).single { it.text.toString() == upload }
        assertTrue(counts.lineCount > 0 && (0 until counts.lineCount).all { counts.layout.getEllipsisCount(it) == 0 })
        assertEquals(square, bounds(button(root, "Stop & save")))
        assertTrue(calls.isEmpty())
    }

    @Test
    fun meshApprovalIsASeparateGuardedChoiceThatDoesNotCarryOver() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val stopped = PanelStatus.snapshot(PanelFixtures.saving())
        panel.render(stopped)
        val planes = questPlanes(false)
        val snapshot = RoomCapture.begin(1, planes)!!.snapshot(1, planes) {
            RoomMesh.freeze(floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f), intArrayOf(0, 1, 2), RigidPose.IDENTITY)
        }!!
        val action = "Start + room + 3D mesh"
        for (choice in listOf("Start + room", action, "Photos only")) {
            val joined = choice == "Photos only"
            panel.askAboutRoom(snapshot, PanelFixtures.SERVER, destination = if (joined) "Home / Kitchen" else null)
            button(root, action).performClick()
            assertEquals(ControlPanel.Page.ROOM, panel.shownPage)
            now += 500
            panel.render(stopped)
            val (width, height) = lay(root)
            val scroll = shown<ScrollView>(root).single()
            assertTrue(scroll.getChildAt(0).height <= scroll.height)
            val map = shown<RoomMapView>(root).single()
            assertTrue(map.width >= width * .38f && map.height >= height * .40f)
            assertTrue(map.bottom < button(root, action).top)
            if (choice == action || joined) {
                val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                root.draw(Canvas(bitmap))
                dir.mkdirs()
                val name = if (joined) "08c-joined-room-mesh.png" else "08b-add-room-mesh.png"
                File(dir, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
            val disclosure = shown<android.widget.TextView>(root).single { it.text.contains("belongings") }
            assertTrue(disclosure.text.contains("send the mesh to the server"))
            assertTrue(disclosure.text.contains("fit live tags"))
            press(root, choice)
        }
        assertEquals(listOf("room true", "mesh true", "room false"), calls)
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
        lay(root)
        assertTrue(shown<View>(root).none { it.contentDescription == action })
    }

    @Test
    fun pendingRoomReviewReportsCurrentStatusWithoutStartingOrGrantingConsent() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        panel.render(ready)
        panel.askAboutRoom(null, PanelFixtures.SERVER, "Waiting for room", RoomRecovery.CHECK)
        now += 500
        panel.render(ready.copy(scene = ControlPanel.Scene(status = "Mapped kitchen", roomLoaded = true)))
        lay(root)
        val texts = shown<android.widget.TextView>(root).map { it.text.toString() }
        assertTrue(texts.any { it.contains("Mapped kitchen") })
        assertFalse(texts.any { it.contains("Waiting for room") })
        assertTrue(calls.isEmpty())
        assertEquals(ControlPanel.Page.ROOM, panel.shownPage)
        press(root, "Check room")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertEquals(listOf("room true"), calls)
    }

    @Test
    fun waitingNeverStartsOrDeclinesAndAnUnavailableRoomOffersRecovery() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val stopped = PanelStatus.snapshot(PanelFixtures.saving())
        panel.render(stopped)
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER)
        now += 60_000
        panel.render(stopped)
        lay(root)
        assertTrue(calls.isEmpty())
        assertEquals(ControlPanel.Page.ROOM, panel.shownPage)
        press(root, "Back")
        assertTrue(calls.isEmpty())
        panel.askAboutRoom(null, PanelFixtures.SERVER, "Missing floor.")
        button(root, "Photos only").performClick()
        assertTrue(calls.isEmpty())
        now += 500
        panel.render(stopped)
        lay(root)
        assertTrue(shown<RoomMapView>(root).isEmpty())
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Missing floor") })
        assertTrue(button(root, "Load room").isEnabled)
        press(root, "Photos only")
        assertEquals(listOf("room false"), calls)
    }

    @Test
    fun guestRecoveryExplainsRawRecordingAndShowsItsOwnConsent() {
        val c = context()
        val panel = ControlPanel(Recorder(mutableListOf())) { now }
        val root = panel.build(c, settings(c).apply { recordLocalDataset = true })
        val inputs = PanelFixtures.inputs(session = null)
        panel.render(PanelStatus.snapshot(inputs))
        panel.openGuest(PanelFixtures.SERVER, false)
        assertTrue(button(root, "Raw + live").isEnabled)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("unencrypted") })
        val guestConsent = PanelStatus.snapshot(inputs.copy(guestRecovery = true))
        assertTrue(guestConsent.consent.body.contains("encrypted"))
        assertFalse(guestConsent.consent.body.contains("Signed in?"))
        assertTrue(PanelStatus.snapshot(inputs).consent.body.contains("Signed in?"))
    }

    @Test
    fun guestRecoveryRequiresASavedServerBeforeItAsksForACode() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c, typed = ""))
        panel.render(PanelStatus.snapshot(PanelFixtures.noServer()))
        panel.show(ControlPanel.Page.SETTINGS)
        press(root, "Recover guest scan")
        assertTrue(calls.isEmpty())
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Save the original server") })
    }

    @Test
    fun guestRecoveryIsOptionalPrivateAndSeparateFromLogin() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        val address = PanelFixtures.SERVER
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(session = null)))
        panel.openGuest(address, false)
        companionSnapshot(root, "14a-guest-choice")
        press(root, "Live only")
        assertEquals(listOf("guest live"), calls)
        calls.clear()
        panel.openGuest(address, false)
        press(root, "Get code")
        assertTrue(calls.isEmpty())
        val secret = shown<android.widget.TextView>(root).single { it.text.matches(Regex("[0-9]{4}  [0-9]{4}  [0-9]{4}")) }
        assertFalse(secret.isSaveEnabled)
        press(root, "I saved it")
        assertEquals(listOf("guest private"), calls)
        panel.show(ControlPanel.Page.SETTINGS)
        assertTrue(secret.text.isEmpty())
        press(root, "Recover guest scan")
        assertEquals("recover", calls.last())
        panel.openGuest(address, true)
        companionSnapshot(root, "14b-guest-recover")
        val field = shown<EditText>(root).single()
        assertFalse(field.isSaveEnabled)
        assertEquals(android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD, field.inputType and android.text.InputType.TYPE_MASK_VARIATION)
        field.setText("0001")
        press(root, "Recover")
        assertEquals(2, calls.size)
        field.setText("012345678901")
        press(root, "Recover")
        assertTrue(field.text.isEmpty())
        assertEquals("guest retry", calls.last())
        assertFalse(button(root, "Recover").isEnabled)
        panel.guestError("Check the code.")
        assertTrue(button(root, "Recover").isEnabled)
        field.setText("1234")
        press(root, "Back")
        assertTrue(field.text.isEmpty())
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertTrue(shown<View>(root).none { it.contentDescription == "Recover guest scan" })
    }

    @Test
    fun signedInRoomJoinIsSeparateFromSignInAndShowsTheOneWalkDestination() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        fun save(name: String) {
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        val join = ControlPanel.Join(server = PanelFixtures.SERVER)
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(session = null)))
        panel.show(ControlPanel.Page.SETTINGS)
        assertTrue(shown<View>(root).none { it.contentDescription == "Join room" })
        panel.render(ready.copy(join = join))
        save("13a-join-settings")
        press(root, "Join room")
        assertEquals(ControlPanel.Page.JOIN, panel.shownPage)
        val field = shown<EditText>(root).single()
        assertFalse(field.isSaveEnabled)
        assertEquals(android.text.InputType.TYPE_CLASS_NUMBER, field.inputType and android.text.InputType.TYPE_MASK_CLASS)
        save("13b-join-enter")
        field.setText("01234567")
        press(root, "Join")
        assertEquals(listOf("join 8"), calls)
        assertTrue(field.text.isEmpty())
        panel.render(ready.copy(join = join.copy(busy = true)))
        assertFalse(button(root, "Joining…").isEnabled)
        panel.render(ready.copy(join = join.copy(error = "Code expired")))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Code expired") })
        field.setText("123")
        press(root, "Back")
        assertEquals(listOf("join 8", "cancel join"), calls)
        assertTrue(field.text.isEmpty())
        press(root, "Join room")
        val accepted = join.copy(place = "Home / Kitchen", session = "Kitchen walk")
        panel.render(ready.copy(join = accepted))
        save("13c-join-confirm")
        assertTrue(shown<EditText>(root).isEmpty())
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Home / Kitchen") })
        press(root, "Done")
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Next walk · Home / Kitchen") })
        panel.askAboutRoom(questSnapshot(), PanelFixtures.SERVER, destination = accepted.place)
        now += 500
        panel.render(ready.copy(join = accepted))
        save("13d-join-review")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("two floor marks") })
        press(root, "Back")
        press(root, "Settings")
        press(root, "Joined room")
        press(root, "Leave room")
        assertEquals("leave room", calls.last())
        assertFalse(calls.contains("start"))
        panel.show(ControlPanel.Page.MAIN)
        val receipt = "7 room planes saved · Sync point saved · Mesh saved · Place confirmed"
        val saved = PanelFixtures.upload(
            KeyframeUploader.State.FINISHED, sent = 140,
        ).copy(room = RoomResult(7, receipt))
        panel.render(PanelStatus.snapshot(PanelFixtures.inputs(upload = saved)))
        save("13e-join-saved")
        val text = shown<android.widget.TextView>(root).single { it.text.contains(receipt) }
        assertTrue(text.lineCount > 0 && (0 until text.lineCount).all { text.layout.getEllipsisCount(it) == 0 })
    }

    @Test
    fun onlyConfirmedSavesOfferLocalFrameReview() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val saved = PanelFixtures.upload(KeyframeUploader.State.FINISHED, sent = 140)
            .copy(room = RoomResult(7, "7 room planes saved · Sync point saved"))
        val chair = ControlPanel.SceneItem("chair-1", "Chair", "91% confidence")
        val scene = ControlPanel.Scene(frames = listOf(ControlPanel.SceneFrame(5, listOf(chair))),
            roomLoaded = true, roomSurfaces = questPlanes(window = true))
        fun status(done: Boolean) = PanelStatus.snapshot(PanelFixtures.inputs(upload = saved.copy(finalized = done)))
        panel.render(status(false).copy(scene = scene))
        assertTrue(button(root, "Scene").isEnabled)
        panel.render(status(true))
        assertTrue(button(root, "Scene").isEnabled)
        panel.render(status(true).copy(scene = scene))
        val (width, height) = lay(root)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "03d-scan-review.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        press(root, "Review")
        lay(root)
        assertEquals(ControlPanel.Page.SCENE, panel.shownPage)
        press(root, "1 · Chair")
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("91% confidence") })
        assertFalse(calls.contains("start"))
    }

    @Test
    fun roomOnMainLeadsToALocalMapAndNeverApprovesAnUpload() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        fun save(name: String) {
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        val ready = PanelStatus.snapshot(PanelFixtures.ready())
        panel.render(ready.copy(scene = ControlPanel.Scene(roomAction = "Load room")))
        save("01h-ready-for-room")
        press(root, "Load room")
        assertEquals(listOf("load room"), calls)
        val map = questPlanes(window = true)
        val scene = ControlPanel.Scene(
            roomLoaded = true, roomSurfaces = map,
            planes = map.map { ControlPanel.SceneItem(it.id.toString(), it.label, "Quest outline") },
            viewer = RigidPose(Vec3(2.4, 1.6, .8), Quat.IDENTITY),
        )
        panel.render(ready.copy(scene = scene))
        save("01i-mapped-room-ready")
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(
            scene = scene, tags = ControlPanel.Status("chair · cup", ControlPanel.Tone.OK),
            message = "Room included.", warning = "Tracking interrupted",
        )
        panel.render(live.copy(scene = scene.copy(syncAction = "Sync point", boxes = ControlPanel.Boxes(savesWithRoom = true)), warning = null))
        save("02g-room-sync")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Set a sync point") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Stop asks before saving") })
        press(root, "Sync point")
        assertEquals("sync", calls.last())
        val first = scene.copy(syncAction = "Cancel", syncStep = 1, syncReady = true,
            syncPrompt = "1 of 2 · Aim at your first floor mark.", syncStatus = "Ready to place mark 1")
        panel.render(live.copy(scene = first, warning = null))
        save("02g1-room-start-mark")
        fun expectVisible(value: String) {
            val t = shown<android.widget.TextView>(root).single { it.text.contains(value) }
            assertTrue(value, t.lineCount > 0 && (0 until t.lineCount).all { t.layout.getEllipsisCount(it) == 0 })
        }
        expectVisible("Ready to place mark 1")
        expectVisible("ring says Ready")
        expectVisible("pinch thumb to index finger")
        expectVisible("your right hand")
        expectVisible("Stop asks before saving")
        panel.render(live.copy(scene = first, warning = null, panelWrist = Hand.RIGHT))
        lay(root)
        expectVisible("your left hand")
        assertTrue(button(root, "Stop & save").isEnabled)
        val pair = SyncMarks(Vec3(.8, 0.0, .7), Vec3(.8, 0.0, 2.0))
        val second = first.copy(syncStep = 2, syncReady = false, syncStatus = "35 cm · Move farther",
            syncMarks = pair.copy(second = null),
            syncPrompt = "2 of 2 · Aim at least 60 cm from mark 1.")
        panel.render(live.copy(scene = second, warning = null))
        save("02h-room-heading")
        expectVisible("60 cm")
        expectVisible("35 cm")
        assertEquals("Room map with sync mark 1", shown<RoomMapView>(root).single().contentDescription)
        press(root, "Start over")
        assertEquals("restart sync", calls.last())
        panel.render(live.copy(scene = second.copy(syncReady = true, syncStatus = "105 cm · Ready for 2",
            syncPrompt = "2 of 2 · Aim at your second floor mark."), warning = null))
        save("02h1-room-heading-ready")
        expectVisible("105 cm")
        press(root, "Cancel")
        assertEquals("sync", calls.last())
        panel.render(live.copy(scene = first.copy(syncPlaced = true, syncAction = "Keep sync"), warning = null))
        save("02h2-room-replace")
        expectVisible("Stop keeps the original marks")
        press(root, "Keep sync")
        assertEquals("sync", calls.last())
        press(root, "Remove sync")
        assertEquals("remove sync", calls.last())
        panel.render(live.copy(scene = scene.copy(syncAction = "Edit sync", syncPlaced = true, syncMarks = pair), warning = null))
        save("02i-room-tagged")
        assertEquals("Room map with sync marks 1 and 2", shown<RoomMapView>(root).single().contentDescription)
        assertTrue(shown<android.widget.TextView>(root).none { it.text.contains("Set a sync point") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Sync point set") })
        panel.render(live.copy(scene = scene.copy(roomIssue = "Outside mapped floor. Step back in."),
            message = "Home / Kitchen · Room included.", warning = null))
        save("02j-outside-room")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("redo Quest Space Setup") })
        assertTrue(button(root, "Stop & save").isEnabled)
        // Simulate a completed room pass followed by an object pass that
        // moves only 14 cm. Its correction must fit beside the live map.
        var sweep = CaptureSweep()
        for (i in 0..7) sweep = sweep.including(
            RigidPose(Vec3(0.0, 1.6, 0.0), Quat.fromAxisAngle(Vec3.Y, i * Math.PI / 4)), 0,
        )
        for (x in listOf(0.0, .45)) for (pitch in listOf(50.0, -50.0, 18.0)) {
            sweep = sweep.including(RigidPose(Vec3(x, 1.6, 0.0), Quat.fromAxisAngle(Vec3.X, Math.toRadians(pitch))), 0)
        }
        val lens = PinholeIntrinsics(850.0, 850.0, 400.0, 400.0, 800, 800)
        for (i in 0..7) {
            val x = .02 * i
            val pose = RigidPose(Vec3(x, 1.6, 0.0), Quat.fromAxisAngle(Vec3.Y, -kotlin.math.atan2(x, 2.0)))
            sweep = sweep.including(pose, 0, i * 500.0, lens)
        }
        val input = PanelFixtures.recording()
        val guided = PanelStatus.snapshot(input.copy(capture = input.capture.copy(sweep = sweep, angles = sweep.angles)))
        panel.render(live.copy(scanGuide = guided.scanGuide, warning = null))
        save("02k-object-arc")
        expectVisible("move farther sideways")
        assertTrue(button(root, "Stop & save").isEnabled)
        panel.render(live)
        save("02f-room-coverage")
        for (expected in listOf("4 walls · ceiling · 2 openings", "Tracking interrupted", "chair · cup")) {
            val view = shown<android.widget.TextView>(root).single { it.text.contains(expected) }
            assertTrue(view.lineCount > 0 && (0 until view.lineCount).all { view.layout.getEllipsisCount(it) == 0 })
        }
        press(root, "Room map")
        lay(root)
        assertEquals(ControlPanel.Page.SCENE, panel.shownPage)
        val roomMap = shown<RoomMapView>(root).single()
        fun checkLegend(reference: String) {
            lay(root)
            val legend = shown<android.widget.TextView>(root).single { it.text.startsWith("Local N") }
            assertTrue(legend.text.contains(reference))
            assertTrue(legend.text.contains("F floor") && legend.text.contains("C ceiling"))
            assertEquals(1, legend.lineCount)
            assertEquals(0, legend.layout.getEllipsisCount(0))
            assertTrue(legend.layout.getLineWidth(0) <= legend.width)
            assertTrue(legend.layout.height <= legend.height)
        }
        checkLegend("Local N = Quest forward")
        assertEquals(0f, roomMap.northDegrees!!, .001f)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Check the outline") })
        press(root, "3 · Wall")
        save("11d-quest-map")
        assertEquals("scene null -3", calls.last())
        panel.render(live.copy(scene = scene.copy(syncPlaced = true, roomNorth = Vec3.X,
            syncMarks = pair.copy(second = Vec3(2.1, 0.0, .7)))))
        checkLegend("Local N = sync arrow")
        assertEquals("Room map with sync marks 1 and 2", roomMap.contentDescription)
        assertEquals(90f, roomMap.northDegrees!!, .001f)
        save("11f-quest-sync-heading")
        panel.render(live.copy(scene = scene.copy(syncPlaced = true, roomNorth = Vec3.Y)))
        checkLegend("Local N unavailable")
        assertEquals(null, roomMap.contentDescription)
        assertEquals(null, roomMap.northDegrees)
        press(root, "Objects 0")
        assertTrue(shown<android.widget.TextView>(root).none { it.text.startsWith("Local N") })
        press(root, "Planes ${map.size}")
        panel.render(live.copy(scene = scene.copy(roomIssue = "Tracking reset. Reload the room and rescan.")))
        checkLegend("Local N = Quest forward")
        assertEquals(0f, roomMap.northDegrees!!, .001f)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Tracking reset") })
        panel.render(live.copy(scene = ControlPanel.Scene(roomIssue = "Map lost.")))
        assertTrue(shown<RoomMapView>(root).isEmpty())
        assertTrue(shown<android.widget.TextView>(root).none { it.text.startsWith("Local N") })
        press(root, "Stop & save")
        assertEquals("stop", calls.last())
        assertFalse(calls.any { it.startsWith("room ") })
        val interrupted = ControlPanel.Scene(interruptedByTracking = true)
        panel.show(ControlPanel.Page.MAIN)
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()).copy(scene = interrupted))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Saving the first part") })
        panel.render(ready.copy(scene = interrupted))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("start a new walk") })
        save("11e-tracking-reset")
    }

    @Test
    fun roomUploadIdentifiesItsServerAndRequiresAFreshDecisionEachTime() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(c, settings(c))
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        panel.askAboutRoom(questSnapshot(), "https://scan.example.org:5173/")
        assertFalse(button(root, "Start + room").isEnabled)
        button(root, "Start + room").performClick()
        assertEquals(ControlPanel.Page.ROOM, panel.shownPage)
        assertTrue(calls.isEmpty())
        now += 500
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        val (width, height) = lay(root)
        assertTrue(button(root, "Start + room").isEnabled)
        assertEquals(1, shown<RoomMapView>(root).size)
        val text = shown<android.widget.TextView>(root).joinToString { it.text }
        assertTrue(text.contains("REVIEW"))
        assertTrue(text.contains("7 mapped surfaces"))
        assertTrue(text.contains("4 walls · ceiling"))
        assertTrue(text.contains("1 door · 0 windows"))
        assertTrue(text.contains("https://scan.example.org:5173/"))
        assertTrue(text.contains("Stop or pause"))
        assertTrue(text.contains("sync point and heading"))
        assertTrue(calls.isEmpty())
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "08a-add-room.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        press(root, "Photos only")
        assertEquals(listOf("room false"), calls)
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
        panel.askAboutRoom(questSnapshot(window = true), "https://other.example.org/")
        assertFalse(button(root, "Start + room").isEnabled)
        now += 500
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).none { it.text.contains("scan.example.org") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("1 door · 1 window") })
        press(root, "Start + room")
        assertEquals(listOf("room false", "room true"), calls)
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
    }

    private fun companionSnapshot(root: View, name: String) {
        val (width, height) = lay(root)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun companionOpensOneTextFreeBindingOnlyOnEnteringAnEligibleWalk() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(viewer = RigidPose.IDENTITY, sessionId = "desk", canAsk = true, canRead = true)
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        for (state in listOf(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = scene),
            live.copy(scene = scene.copy(canAsk = false)), live.copy(scene = scene.copy(canRead = false)))) {
            panel.render(state)
            press(root, "Ask")
            assertEquals(0, recorder.voicePreparations)
            press(root, "Back")
        }
        panel.render(live)
        press(root, "Ask")
        panel.render(live)
        panel.show(ControlPanel.Page.COMPANION)
        press(root, "Inventory")
        assertTrue(calls.isEmpty())
        assertEquals(1, recorder.voicePreparations)
    }

    @Test
    fun companionLocalReadbackRequiresAnInstalledOfflineVoice() {
        fun voice(name: String, network: Boolean, missing: Boolean = false) = android.speech.tts.Voice(
            name, java.util.Locale.US, 300, 300, network,
            if (missing) setOf(android.speech.tts.TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) else emptySet())
        val rejected = listOf(voice("network", true), voice("download", false, true))
        val installed = voice("offline", false)
        assertNull(com.companionintelligence.scan.quest.scene.SceneReadback.offlineVoice(rejected))
        assertEquals(installed, com.companionintelligence.scan.quest.scene.SceneReadback.offlineVoice(rejected + installed))
    }

    @Test
    fun companionKeepsTheAnswerWhenADictatedFollowUpIsInterruptedOrEmpty() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = ControlPanel.Scene()))
        press(root, "Ask")
        assertFalse(button(root, "No dictation").isEnabled)
        assertTrue(says("No offline dictation"))
        press(root, "Back")
        val scene = ControlPanel.Scene(viewer = RigidPose.IDENTITY, sessionId = "desk", canAsk = true,
            canRead = true, voiceAvailable = true, voicePermitted = true)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        press(root, "Ask")
        press(root, "Inventory")
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Check both ends of the wall."))
        press(root, "Read aloud")
        recorder.readStarted?.invoke()
        press(root, "Dictate")
        assertEquals(listOf("stop voice", "dictate"), calls.takeLast(2))
        assertTrue(says("Listening"))
        val stale = requireNotNull(recorder.draft)
        press(root, "Cancel mic")
        assertTrue(says("Check both ends"))
        assertTrue(button(root, "Read aloud").isEnabled)
        press(root, "Dictate")
        stale("discarded words")
        assertTrue(says("Listening"))
        recorder.draft?.invoke(null)
        assertTrue(says("No speech recognized"))
        assertTrue(says("Check both ends"))
        assertTrue(button(root, "Follow up").isEnabled)
        companionSnapshot(root, "11r-retry-dictation")
        recorder.deferReady = true
        press(root, "Dictate")
        val delayed = requireNotNull(recorder.onReady)
        assertTrue(says("Preparing offline dictation"))
        assertFalse(says("Listening"))
        recorder.onSpeechIssue?.invoke(SpeechIssue.LANGUAGE)
        delayed()
        assertFalse(says("Listening"))
        assertTrue(says("offline English speech pack"))
        assertTrue(says("Check both ends"))
        companionSnapshot(root, "11s-offline-english")
        press(root, "Dictate")
        recorder.onReady?.invoke()
        assertTrue(says("Listening"))
        recorder.draft?.invoke("How tall is it?")
        assertFalse(says("Check both ends"))
        assertFalse(says("No speech recognized"))
        assertEquals("How tall is it?", shown<EditText>(root).single().text.toString())
        assertEquals(1, calls.count { it.startsWith("send ") })
    }

    @Test
    fun companionFollowUpRequiresSendAndReadbackStopsOnEditExitAndOriginChange() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(viewer = RigidPose.IDENTITY, sessionId = "desk", canAsk = true, canRead = true)
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        panel.render(live)
        press(root, "Ask")
        press(root, "Inventory")
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Check the door."))
        assertEquals(listOf("send What objects can you see?"), calls)
        assertFalse(button(root, "Send").isEnabled)
        assertEquals("Ask a follow-up", shown<EditText>(root).single().hint)
        companionSnapshot(root, "11p-read-follow-up")
        press(root, "Read aloud")
        assertEquals("read Check the door.", calls.last())
        val oldRead = requireNotNull(recorder.readDone)
        val oldStart = requireNotNull(recorder.readStarted)
        fun showsHint(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        assertTrue(showsHint("Starting offline voice"))
        oldStart()
        assertTrue(showsHint("Reading aloud"))
        companionSnapshot(root, "11q-stop-voice")
        press(root, "Stop voice")
        assertEquals("stop voice", calls.last())
        press(root, "Read aloud")
        oldRead(false)
        oldStart()
        assertTrue(showsHint("Starting offline voice"))
        assertTrue(button(root, "Stop voice").isEnabled)
        press(root, "Follow up")
        assertEquals("stop voice", calls.last())
        assertEquals(1, calls.count { it.startsWith("send ") })
        val draft = shown<EditText>(root).single()
        assertTrue(draft.text.toString().contains("last answer"))
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Check again."))
        press(root, "Read aloud")
        panel.render(live.copy(scene = scene.copy(askEpoch = 1)))
        assertTrue(draft.text.isEmpty())
        assertEquals("stop voice", calls.last())
        recorder.readDone?.invoke(false)
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("Readback stopped") })
        press(root, "Inventory")
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Look at the label."))
        press(root, "Read aloud")
        press(root, "Back")
        assertEquals("stop voice", calls.last())
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)
    }

    @Test
    fun companionFailureLeavesAnEditableDraftAndDeclinesReadback() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(viewer = RigidPose.IDENTITY, sessionId = "desk", canAsk = true, canRead = true)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        press(root, "Ask")
        press(root, "Inventory")
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Please try again.", answered = false))
        assertTrue(button(root, "Rescan").isEnabled)
        assertEquals("What objects can you see?", shown<EditText>(root).single().text.toString())
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Check the door."))
        press(root, "Read aloud")
        recorder.readDone?.invoke(false)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Readback stopped") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Check the door.") })
        assertTrue(button(root, "Follow up").isEnabled)
    }

    @Test
    fun aNamedObjectIsStillFoundByWhatItWasDetectedAs() {
        val c = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(c, settings(c))
        val mug = ControlPanel.SceneItem("1", "Blue mug", "A blue ceramic mug", detectedAs = "cup")
        val scene = ControlPanel.Scene(
            frames = listOf(ControlPanel.SceneFrame(7, listOf(mug))), viewer = RigidPose.IDENTITY, sessionId = "capture-a",
            voiceAvailable = true, voicePermitted = true, canAsk = true,
        )
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        press(root, "Ask")
        press(root, "Inventory")
        press(root, "Count tag")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Count cup") })
        assertTrue(button(root, "Find cup").isEnabled)
    }

    @Test
    fun companionDraftRequiresSendAndFindUsesTheLatestFrameOnly() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val chair = ControlPanel.SceneItem("1", "Chair", "Possible chair")
        val frame = ControlPanel.SceneFrame(7, listOf(chair, chair.copy(id = "2", label = "cup")))
        val scene = ControlPanel.Scene(
            frames = listOf(frame), viewer = RigidPose.IDENTITY, sessionId = "capture-a",
            voiceAvailable = true, voicePermitted = true, canAsk = true,
        )
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene, scanGuide = "Check the upper corners.",
            models = ModelOptions(signedIn = true))
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        panel.render(live)
        press(root, "Ask")
        assertFalse(button(root, "Send").isEnabled)
        press(root, "Inventory")
        assertTrue(says("What objects can you see?"))
        press(root, "Count tag")
        assertTrue(says("Count chair"))
        press(root, "Count tag")
        assertTrue(says("Count cup"))
        assertTrue(calls.isEmpty())
        press(root, "Dictate")
        recorder.draft?.invoke("Highlight the chair.")
        assertTrue(says("chair × 1"))
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame.copy(objects = emptyList())))))
        assertTrue(says("No live chair tag"))
        panel.render(live)
        assertTrue(button(root, "Find chair").isEnabled)
        shown<EditText>(root).single().setText("Unrelated")
        assertTrue(button(root, "Scene").isEnabled)
        press(root, "Dictate")
        assertFalse(button(root, "Send").isEnabled)
        recorder.draft?.invoke("How many chairs?")
        assertTrue(says("How many chairs?"))
        assertEquals(listOf("dictate", "dictate"), calls)
        press(root, "Send")
        assertEquals("send How many chairs?", calls.last())
        assertTrue(button(root, "Stop & save").isEnabled)
        assertFalse(button(root, "Dictate").isEnabled)
        recorder.reply?.invoke(CompanionReply("Scan evidence  ·  One possible chair. Check it from another angle.", "chair", true))
        assertFalse(calls.any { it.startsWith("scene") })
        companionSnapshot(root, "11e-ask-companion")
        press(root, "Guide rescan")
        assertTrue(says("Check the upper corners."))
        assertTrue(says("Keep the chair in view"))
        companionSnapshot(root, "11f-ask-guided-rescan")
        panel.render(live.copy(scanGuide = "Include the ceiling."))
        assertTrue(says("Include the ceiling."))
        panel.render(live.copy(scene = scene.copy(viewer = null)))
        assertTrue(says("tracking returns"))
        assertFalse(button(root, "Find chair").isEnabled)
        press(root, "Close guide")
        press(root, "Find chair")
        assertTrue(says("No live chair"))
        assertFalse(button(root, "Find chair").isEnabled)
        assertFalse(calls.any { it.startsWith("scene") })
        companionSnapshot(root, "11j-ask-tracking-lost")
        val current = ControlPanel.SceneFrame(8, listOf(chair.copy(id = "42")))
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame, current))))
        companionSnapshot(root, "11k-ask-tracking-recovered")
        assertFalse(says("No live chair"))
        assertTrue(says("Keep the chair in view"))
        assertTrue(button(root, "Find chair").isEnabled)
        press(root, "Close guide")
        assertTrue(says("One possible chair"))
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame, current.copy(objects = emptyList())))))
        press(root, "Find chair")
        assertTrue(says("No live chair tag"))
        assertFalse(says("Restore tracking"))
        assertFalse(calls.any { it.startsWith("scene") })
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame, current))))
        press(root, "Close guide")
        assertTrue(says("One possible chair"))
        press(root, "Find chair")
        assertEquals("scene 8 42", calls.last())
        assertEquals(ControlPanel.Page.SCENE, panel.shownPage)
        val selected = scene.copy(frames = listOf(current), boxes = ControlPanel.Boxes(42, "Chair"))
        panel.render(live.copy(scene = selected))
        press(root, "Edit box")
        shown<EditText>(root).single().setText("Stool")
        press(root, "Rename")
        assertEquals("RENAME 42 Stool", calls.last())
        panel.render(live.copy(scene = selected.copy(boxes = ControlPanel.Boxes(42, "Stool", canUndo = true))))
        press(root, "Undo")
        assertEquals("UNDO 42 Stool", calls.last())
    }

    @Test
    fun companionIdeasWaitForSendAndRetireOldFindActionsWhenEditing() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val item = ControlPanel.SceneItem("10", "Laptop", "Private workbench")
        fun view(label: String, index: Int, tracked: Boolean = true, online: Boolean = true) =
            PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = ControlPanel.Scene(
                frames = listOf(ControlPanel.SceneFrame(index, listOf(item.copy(label = label)))),
                sessionId = "desk", viewer = if (tracked) RigidPose.IDENTITY else null, canAsk = online,
            ))
        panel.render(view("Laptop", 2))
        press(root, "Ask")
        val draft = shown<EditText>(root).single()
        press(root, "Ideas")
        val first = draft.text.toString()
        assertTrue(first.contains("office"))
        companionSnapshot(root, "11g-ask-office")
        panel.render(view("Banana", 3))
        assertEquals(first, draft.text.toString())
        press(root, "Ideas")
        assertTrue(draft.text.toString().contains("recipe"))
        assertFalse(draft.text.toString().contains("Private workbench"))
        panel.render(view("Banana", 4, tracked = false))
        draft.setText("")
        press(root, "Ideas")
        assertFalse(draft.text.toString().contains("recipe"))
        panel.render(view("Banana", 5))
        draft.setText("")
        val offered = mutableSetOf<String>()
        repeat(10) {
            press(root, "Ideas")
            lay(root)
            val layout = draft.layout
            assertTrue("full wrist prompt fits: ${draft.text}", layout.lineCount in 1..2)
            assertEquals(draft.length(), layout.getLineEnd(layout.lineCount - 1))
            assertTrue(layout.height <= draft.height)
            assertTrue(offered.add(draft.text.toString()))
            assertTrue(button(root, "Stop & save").isEnabled)
        }
        press(root, "Ideas")
        val recipe = draft.text.toString()
        assertTrue(recipe.contains("recipe"))
        companionSnapshot(root, "11h-ask-kitchen")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("banana tag") })
        assertTrue(calls.isEmpty())
        press(root, "Send")
        assertEquals(listOf("send $recipe"), calls)
        assertFalse(button(root, "Ideas").isEnabled)
        recorder.reply?.invoke(CompanionReply("Check the banana.", "banana", true))
        assertTrue(button(root, "Find banana").isEnabled)
        draft.setText("Something else")
        assertTrue(button(root, "Scene").isEnabled)
        assertTrue(button(root, "Guide").isEnabled)
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("Check the banana.") })
        draft.setText("Where are the chairs?")
        assertTrue(button(root, "Find chair").isEnabled)
        assertEquals(listOf("send $recipe"), calls)
        panel.render(view("Laptop", 6, online = false))
        assertFalse(button(root, "Ideas").isEnabled)
        press(root, "Count tag")
        assertFalse(button(root, "Send").isEnabled)
        companionSnapshot(root, "11i-ask-offline")
        press(root, "Find laptop")
        assertEquals(listOf("send $recipe", "scene 6 10"), calls)
    }

    @Test
    fun companionHelpsCheckWeakDetectionsWithoutSending() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val banana = ControlPanel.SceneItem("18", "banana", "43% · Placement guide", uncertain = true)
        val frame = ControlPanel.SceneFrame(9, listOf(banana))
        val scene = ControlPanel.Scene(
            frames = listOf(frame), sessionId = "produce", viewer = RigidPose.IDENTITY, canAsk = false,
        )
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        panel.render(live.copy(scene = scene.copy(frames = emptyList())))
        press(root, "Ask")
        assertFalse(button(root, "Count tag").isEnabled)
        assertTrue(says("No live tags yet"))
        assertTrue(button(root, "Guide").isEnabled)
        panel.render(live)
        press(root, "Count tag")
        assertTrue(says("1 uncertain"))
        companionSnapshot(root, "11l-ask-uncertain")
        press(root, "Guide")
        assertTrue(says("Check the banana tag"))
        assertFalse(says("floor"))
        companionSnapshot(root, "11m-ask-verify")
        val stronger = banana.copy(id = "19", detail = "82% · Estimated 3D box", uncertain = false)
        val next = frame.copy(index = 10, objects = listOf(stronger))
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame, next))))
        assertFalse(says("Check the banana tag"))
        press(root, "Close guide")
        assertTrue(says("banana × 1"))
        assertFalse(says("uncertain"))
        panel.render(live.copy(scene = scene.copy(canAsk = true)))
        press(root, "Ideas")
        assertFalse(says("recipe"))
        panel.render(live.copy(scene = scene.copy(canAsk = true, frames = listOf(next))))
        press(root, "Ideas")
        assertTrue(says("recipe"))
        assertTrue(calls.isEmpty())
    }

    @Test
    fun companionChecksTheUncertainMatchInTheLatestFrameDuringGuide() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val laptop = ControlPanel.SceneItem("5", "laptop", "Estimated 3D box")
        val cup = laptop.copy(id = "6", label = "cup")
        val chair = laptop.copy(id = "7", label = "chair")
        val weak = chair.copy(id = "8", uncertain = true)
        val frame = ControlPanel.SceneFrame(7, listOf(laptop, cup, cup.copy(id = "9"), chair, weak))
        val scene = ControlPanel.Scene(
            frames = listOf(frame), viewer = RigidPose.IDENTITY, sessionId = "office", canAsk = false,
        )
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        panel.render(live)
        press(root, "Ask")
        press(root, "Count tag")
        assertTrue(says("chair × 2 · 1 uncertain"))
        press(root, "Count tag")
        assertTrue(says("cup × 2"))
        assertTrue(says("check for duplicate sightings"))
        companionSnapshot(root, "11n-ask-duplicates")
        press(root, "Count tag")
        assertTrue(says("laptop × 1"))
        press(root, "Count tag")
        panel.setSceneSelectionFromGaze(chair.id)
        press(root, "Guide")
        assertTrue(says("Check an uncertain chair tag"))
        companionSnapshot(root, "11o-ask-weak-match")
        val current = frame.copy(index = 8, objects = listOf(chair, weak.copy(id = "10")))
        panel.render(live.copy(scene = scene.copy(frames = listOf(frame, current))))
        assertTrue(calls.isEmpty())
        press(root, "Find chair")
        assertEquals(listOf("scene 8 10"), calls)
    }

    @Test
    fun companionRespectsTheSelectedMatchOutsideGuide() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val monitor = ControlPanel.SceneItem("2", "laptop", "Estimated 3D box")
        val frame = ControlPanel.SceneFrame(3, listOf(
            monitor.copy(id = "0", label = "mouse", uncertain = true),
            monitor.copy(id = "1", uncertain = true), monitor,
        ))
        val scene = ControlPanel.Scene(
            frames = listOf(frame), viewer = RigidPose.IDENTITY, sessionId = "studio", canAsk = false,
        )
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        panel.setSceneSelectionFromGaze(monitor.id)
        press(root, "Ask")
        press(root, "Count tag")
        press(root, "Find laptop")
        assertEquals(listOf("scene 3 2"), calls)
    }

    @Test
    fun companionRescanStaysLocalWithoutSignInAndStopLeavesCaptureRunning() {
        val c = context()
        val calls = mutableListOf<String>()
        val guide = PinnedRescan()
        var clearedChat = false
        val first = SceneAnchor(11L, "cabinet", 1f, true, Vec3.Z * 2.0, Quat.IDENTITY, Vec3.X)
        val boxes = listOf(first, first.copy(id = 12L, center = Vec3(.5, 0.0, 2.0)))
        var selectedId = first.id
        val actions = object : ControlPanel.Actions by Recorder(calls) {
            override fun hasPinnedRescan() = guide.active
            override fun onClearCompanion() = guide.clear()
            override fun onClearChatForWristGuide() { clearedChat = true }
            override fun onLocalRescan(question: String): CompanionReply =
                guide.answer(requireNotNull(rescanCommand(question)), 100L, 0, RigidPose.IDENTITY, selectedId, boxes, emptyList())
        }
        val panel = ControlPanel(actions)
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(viewer = RigidPose.IDENTITY, sessionId = "kitchen", canAsk = false)
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        panel.render(live)
        panel.setSceneSelectionFromGaze(first.id.toString())
        press(root, "Ask")
        press(root, "Rescan")
        assertFalse(guide.active)
        press(root, "Ask locally")
        assertTrue(guide.active)
        companionSnapshot(root, "quest-pin")
        press(root, "Wrist guide")
        assertTrue(clearedChat && guide.active)
        val cue = requireNotNull(guide.liveCue(110L, 0, RigidPose.IDENTITY, boxes, emptyList()))
        panel.render(live.copy(scanGuide = cue))
        companionSnapshot(root, "quest-wrist-guide")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("sideways to your right") })
        val left = RigidPose(Vec3.X * -.05, Quat.IDENTITY)
        panel.render(live.copy(scanGuide = guide.liveCue(115L, 0, left, boxes, emptyList())))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("sideways to your left") })
        companionSnapshot(root, "quest-wrist-left")
        press(root, "Ask")
        guide.accept(120L, 0, RigidPose(Vec3.X * .35, Quat.IDENTITY),
            PinholeIntrinsics(500.0, 500.0, 500.0, 250.0, 1000, 500))
        press(root, "Check view")
        press(root, "Ask locally")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Photo saved") && it.text.contains("unverified") })
        companionSnapshot(root, "quest-checked")
        panel.render(live.copy(scene = scene.copy(canRead = true)))
        selectedId = boxes.last().id
        panel.setSceneSelectionFromGaze(selectedId.toString())
        shown<EditText>(root).single().setText("Did you get this one?")
        press(root, "Ask locally")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("different target") })
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("Photo saved") })
        assertTrue(button(root, "Rescan").isEnabled)
        companionSnapshot(root, "quest-other-cabinet")
        press(root, "Retry pin")
        assertEquals("Rescan it", shown<EditText>(root).single().text.toString())
        press(root, "Ask locally")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("same cabinet") })
        companionSnapshot(root, "quest-retry")
        press(root, "Stop guide")
        assertFalse(guide.active)
        assertTrue(button(root, "Stop & save").isEnabled)
        assertTrue(calls.isEmpty())
        companionSnapshot(root, "quest-stopped")
        panel.render(live.copy(scene = scene.copy(canAsk = true, canRead = true)))
        val draft = shown<EditText>(root).single()
        draft.setText("Rescan, please, my fixture-label")
        press(root, "Ask locally")
        assertFalse(guide.active)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Select one box") })
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("stayed on the headset") })
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("fixture-label") })
        companionSnapshot(root, "quest-clarify")
        draft.setText("Can you please rescan the cabinet?")
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("tap Send") })
        companionSnapshot(root, "quest-spoken")
        press(root, "Ask locally")
        assertTrue(guide.active)
        draft.setText("How about now?")
        press(root, "Ask locally")
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("Pause for a photo") })
        selectedId = first.id
        panel.setSceneSelectionFromGaze(selectedId.toString())
        draft.setText("Did you get this cabinet?")
        press(root, "Ask locally")
        assertTrue(button(root, "Rescan").isEnabled)
        press(root, "Rescan")
        assertEquals("Rescan selected", draft.text.toString())
        press(root, "Ask locally")
        assertTrue(guide.active)
        draft.setText("Stop guiding me")
        press(root, "Ask locally")
        assertFalse(guide.active)
        assertTrue(button(root, "Stop & save").isEnabled)
        draft.setText("Rescan selected")
        press(root, "Ask locally")
        assertTrue(guide.active)
        press(root, "Wrist guide")
        panel.render(live.copy(scene = scene.copy(canAsk = true, askEpoch = 1)))
        assertFalse(guide.active)
        assertTrue(calls.isEmpty())
    }

    @Test
    fun companionNeverHighlightsAPreviousWalkWhileIdle() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val saved = ControlPanel.SceneFrame(2, listOf(ControlPanel.SceneItem("5", "chair", "Old box")))
        val old = ControlPanel.Scene(frames = listOf(saved), viewer = RigidPose.IDENTITY)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = old))
        press(root, "Ask")
        shown<EditText>(root).single().setText("Find chair")
        assertFalse(button(root, "Count tag").isEnabled)
        assertFalse(button(root, "Find chair").isEnabled)
        assertTrue(calls.isEmpty())
    }

    @Test
    fun companionDoesNotListenOnGrantOrAcceptStaleSpeechAndResponses() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(voiceAvailable = true)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = scene))
        press(root, "Ask")
        press(root, "Enable mic")
        panel.voicePermissionChanged(false)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("allow it in Settings → Apps") })
        panel.voicePermissionChanged(true)
        assertEquals(listOf("prepare mic"), calls)
        assertFalse(button(root, "Send").isEnabled)
        press(root, "Back")
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        panel.render(live)
        press(root, "Ask")
        assertFalse(button(root, "Enable mic").isEnabled)
        press(root, "Rescan")
        assertFalse(button(root, "Send").isEnabled)
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("tap Send") })
        val online = live.copy(scene = scene.copy(voicePermitted = true, canAsk = true))
        panel.render(online)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("tap Send") })
        press(root, "Dictate")
        press(root, "Cancel mic")
        assertEquals("cancel mic", calls.last())
        recorder.draft?.invoke("Old words")
        assertFalse(shown<EditText>(root).single().text.contains("Old words"))
        press(root, "Send")
        val late = recorder.reply!!
        press(root, "Cancel")
        assertEquals("cancel question", calls.last())
        press(root, "Send")
        late(CompanionReply("Wrong reply"))
        assertTrue(button(root, "Cancel").isEnabled)
        panel.render(online.copy(scene = online.scene.copy(sessionId = "another")))
        assertEquals("cancel question", calls.last())
        recorder.reply?.invoke(CompanionReply("Wrong reply"))
        assertFalse(shown<android.widget.TextView>(root).any { it.text.contains("Wrong reply") })
        assertTrue(shown<EditText>(root).single().text.isEmpty())
        press(root, "Stop & save")
        assertEquals("stop", calls.last())
    }

    @Test
    fun voiceIsExplicitAndBoundToOneFrameAndExportRequiresIdleConfirmation() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val chair = ControlPanel.SceneItem("1", "Chair", "91% · 2D camera box", listOf(.1f, .1f, .3f, .3f))
        val floor = ControlPanel.SceneItem("-1", "Floor", "14 m perimeter")
        val frame = ControlPanel.SceneFrame(7, listOf(chair, chair.copy(id = "2")))
        val scene = ControlPanel.Scene(
            frames = listOf(frame), planes = listOf(floor), roomAction = "Hide room",
            sessionId = "capture-a", voiceAvailable = true,
        )
        val idle = PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = scene)
        fun says(text: String) = shown<android.widget.TextView>(root).any { it.text.contains(text) }
        fun screenshot(name: String) {
            val (width, height) = lay(root)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(bitmap))
            dir.mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            shown<android.widget.TextView>(root).forEach { view ->
                if (view.text.isNotEmpty()) assertTrue("fits: ${view.text}",
                    (0 until view.lineCount).all { view.layout.getEllipsisCount(it) == 0 })
            }
        }
        panel.render(idle)
        press(root, "Scene")
        lay(root)
        press(root, "1 · Chair")
        press(root, "Ask")
        assertTrue(says("Possible Chair"))
        press(root, "Enable mic")
        assertEquals("prepare mic", calls.last())
        panel.voicePermissionChanged(true)
        panel.render(idle.copy(scene = scene.copy(voicePermitted = true)))
        assertFalse(calls.contains("listen"))
        press(root, "Voice")
        assertEquals("listen", calls.last())
        assertTrue(says("Listening"))
        recorder.done?.invoke(SceneQuestion.COUNT)
        assertTrue(says("Frame 7 has 2 boxes labeled “Chair”"))
        screenshot("11b-scene-answer")
        press(root, "Voice")
        recorder.onSpeechIssue?.invoke(SpeechIssue.LANGUAGE)
        assertTrue(says("offline English speech pack"))
        press(root, "Voice")
        val stale = recorder.done
        press(root, "Cancel")
        assertEquals("cancel mic", calls.last())
        stale?.invoke(SceneQuestion.WHERE)
        assertFalse(says("top left"))
        press(root, "Save map")
        screenshot("11c-scene-export")
        assertFalse(calls.contains("save map"))
        press(root, "Back")
        assertFalse(calls.contains("save map"))
        press(root, "Ask")
        press(root, "Save map")
        press(root, "Confirm")
        assertEquals("save map", calls.last())
        assertEquals(ControlPanel.Page.MAIN, panel.shownPage)

        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene)
        panel.render(live)
        press(root, "Scene")
        press(root, "Ask")
        assertFalse(button(root, "Enable mic").isEnabled)
        assertTrue(shown<View>(root).none { it.contentDescription == "Save map" })
        panel.render(live.copy(scene = scene.copy(voicePermitted = true)))
        press(root, "Voice")
        panel.render(live.copy(scene = ControlPanel.Scene(sessionId = "capture-b")))
        assertEquals(listOf("cancel mic", "scene null null"), calls.takeLast(2))
        recorder.done?.invoke(SceneQuestion.COUNT)
        assertFalse(says("Chair"))
        press(root, "Stop & save")
        assertEquals("stop", calls.last())
    }

    @Test
    fun aFrameFrozenDuringAWalkLosesItsIdentifiedNamesWhenAPauseEndsTheWalk() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        val named = ControlPanel.SceneItem("7", "Blue mug", "A ceramic mug", detectedAs = "cup")
        val scene = ControlPanel.Scene(frames = listOf(ControlPanel.SceneFrame(1, listOf(named))), sessionId = "walk")
        fun said() = shown<View>(root).flatMap {
            listOfNotNull((it as? android.widget.TextView)?.text?.toString(), it.contentDescription?.toString())
        }
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        press(root, "Scene")
        lay(root)
        press(root, "Freeze")
        press(root, "1 · Blue mug")
        assertTrue("${said()}", said().any { it.contains("A ceramic mug") })

        // The pause ends the walk and leaves the page up; the walk's history keeps only the detected label.
        val history = ControlPanel.SceneFrame(1, listOf(ControlPanel.SceneItem("7", "cup", "91% · 2D camera box")))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = scene.copy(frames = listOf(history))))
        assertEquals(ControlPanel.Page.SCENE, panel.shownPage)
        assertTrue("${said()}", said().none { it.contains("Blue mug") || it.contains("A ceramic mug") })
        button(root, "1 · cup")
    }

    @Test
    fun sceneAllowsRoomSetupWithoutFramesAndHidesItDuringCapture() {
        val c = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls))
        val root = panel.build(c, settings(c))
        val scene = ControlPanel.Scene(roomAction = "Load room")
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()).copy(scene = scene))
        press(root, "Scene")
        lay(root)
        assertFalse(button(root, "Freeze").isEnabled)
        assertFalse(button(root, "Previous").isEnabled)
        assertFalse(button(root, "Next").isEnabled)
        press(root, "Load room")
        assertEquals(listOf("load room"), calls)
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()).copy(scene = scene))
        assertTrue(shown<View>(root).none { it.contentDescription == "Load room" })
        assertTrue(button(root, "Stop & save").isEnabled)
    }

    @Test
    fun captureGuideFitsAndUpdatesAsViewsAreRecorded() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        val recording = PanelFixtures.recording()
        fun check(angles: CaptureAngles, name: String, expected: String) {
            val inputs = recording.copy(capture = recording.capture.copy(angles = angles))
            panel.render(PanelStatus.snapshot(inputs))
            lay(root)
            val notice = shown<android.widget.TextView>(root).single { it.text.contains(expected) }
            assertTrue("full cue visible", (0 until notice.lineCount).all { notice.layout.getEllipsisCount(it) == 0 })
            assertTrue(button(root, "Stop & save").isEnabled)
            if (name.isNotEmpty()) shows(name, inputs, expected)
        }
        check(CaptureAngles(), "", "the floor, then up at the ceiling")
        check(CaptureAngles(up = true), "02a-main-floor", "floor meets the wall")
        check(CaptureAngles(down = true), "02b-main-ceiling", "ceiling meets the wall")
        check(CaptureAngles(down = true, up = true), "02c-main-walls", "every wall")
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.endsWith(ControlPanel.HELP) })
    }

    @Test
    fun startWaitsWhileSavingOrWithdrawingAndTheBrowserWhileScanning() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.saving()))
        lay(root)
        assertEquals(false, button(root, "Saving…").isEnabled)
        panel.render(PanelStatus.snapshot(PanelFixtures.withdrawing()))
        assertEquals(false, button(root, "Withdrawing…").isEnabled)
        press(root, "Details")
        assertEquals("already withdrawn", false, button(root, ControlPanel.WITHDRAW).isEnabled)
        // No browser session for the typed server: Use browser is offered, but not while a scan runs.
        panel.render(PanelStatus.snapshot(PanelFixtures.recording().copy(session = null)))
        assertEquals(true, button(root, "Stop & save").isEnabled)
        assertEquals(true, button(root, ControlPanel.WITHDRAW).isEnabled)
        panel.openAccount(ControlPanel.Page.MAIN)
        assertEquals(false, button(root, ControlPanel.USE_BROWSER).isEnabled)
    }

    @Test
    fun startWaitsForASignInBeingFinishedAndForTheAccountsScanServer() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.finishingSignIn()))
        lay(root)
        assertEquals(false, button(root, ControlPanel.FINISHING_SIGN_IN).isEnabled)
        panel.render(PanelStatus.snapshot(PanelFixtures.findingServer()))
        assertEquals(false, button(root, ControlPanel.FINDING_SERVER).isEnabled)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertEquals(true, button(root, "Start scan").isEnabled)
    }

    /** Draws page [page] as [name], and checks it shows [text] (in a text or a button's label) and more than two colours. */
    private fun shows(
        name: String,
        inputs: PanelInputs,
        text: String,
        page: ControlPanel.Page = ControlPanel.Page.MAIN,
        scrolled: Boolean = false,
        typed: String = PanelFixtures.SERVER,
        before: (View) -> Unit = {},
    ) {
        val (root, bitmap) = draw(name, inputs, page, scrolled, typed, before)
        val said = shown<View>(root).flatMap { listOfNotNull((it as? android.widget.TextView)?.text?.toString(), it.contentDescription?.toString()) }
        assertTrue("$name shows \"$text\": $said", said.any { it.contains(text) })
        val colours = HashSet<Int>()
        for (y in 0 until bitmap.height step 7) for (x in 0 until bitmap.width step 7) colours += bitmap.getPixel(x, y)
        assertTrue("$name is drawn: ${colours.size} colours", colours.size > 2)
        assertTrue(File(dir, "$name.png").length() > 0)
    }

    private fun draw(
        name: String,
        inputs: PanelInputs,
        page: ControlPanel.Page = ControlPanel.Page.MAIN,
        scrolled: Boolean = false,
        typed: String = PanelFixtures.SERVER,
        before: (View) -> Unit = {},
    ): Pair<View, Bitmap> {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf())) { now }
        val root = panel.build(context, settings(context, typed))
        val snapshot = PanelStatus.snapshot(inputs)
        panel.render(snapshot.copy(models = ModelOptions(signedIn = snapshot.account.offerSignOut)))
        panel.show(page)
        val (width, height) = lay(root)
        before(root)
        if (scrolled) shown<ScrollView>(root).forEach { it.scrollTo(0, it.getChildAt(0).height) }
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return root to bitmap
    }

    /** The panel's context on the headset: 288 dpi (1 dp is 1.8 px), the panel's size as the screen, the SDK's theme. */
    private fun context(): Context {
        val app = RuntimeEnvironment.getApplication()
        val config = Configuration(app.resources.configuration).apply {
            densityDpi = DPI
            fontScale = 1f
            screenWidthDp = ImmersiveActivity.PANEL_WIDTH_DP.toInt()
            screenHeightDp = ImmersiveActivity.PANEL_HEIGHT_DP.toInt()
        }
        return ContextThemeWrapper(app.createConfigurationContext(config), com.meta.spatial.toolkit.R.style.SpatialSDKTransparentTheme)
    }

    /**
     * The panel's settings, with [typed] as the address saved in Settings, sealed with a key made for the test: Robolectric
     * has no Android Keystore.
     */
    private fun settings(context: Context, typed: String = PanelFixtures.SERVER) = AppSettings(context, AesGcmBox({ KEY })).apply {
        serverAddress = typed
        recordLocalDataset = false
        mirrorSplat = true
        splatInput = "kitchen.splat.ply"
    }

    /** Scrolls the page shown so the text [text] is at the top of its scroll view: a picture of the middle of the page. */
    private fun scrollTo(root: View, text: String) {
        val scroll = shown<ScrollView>(root).single()
        var view: View = shown<android.widget.TextView>(root).single { it.text.toString() == text }
        var top = 0
        // Settings headings are centred in their row. Include the row padding and the full value.
        while (view.parent !== scroll.getChildAt(0) && view.parent !== scroll) view = view.parent as View
        while (view !== scroll) {
            top += view.top
            view = view.parent as View
        }
        scroll.scrollTo(0, top)
    }

    /** Measures and lays out the panel at its size in pixels, which it returns. */
    private fun lay(root: View): Pair<Int, Int> {
        val scale = DPI / 160f
        val width = (ImmersiveActivity.PANEL_WIDTH_DP * scale).roundToInt()
        val height = (ImmersiveActivity.PANEL_HEIGHT_DP * scale).roundToInt()
        root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        root.layout(0, 0, width, height)
        return width to height
    }

    /** Presses the one button now shown with this label, after checking it can be pressed. */
    private fun press(root: View, label: String) {
        val button = button(root, label)
        assertTrue("$label can be pressed", button.isEnabled)
        button.performClick()
    }

    private fun button(root: View, label: String): View {
        val found = shown<View>(root).filter { it.contentDescription == label }
        assertEquals("one \"$label\" shown", 1, found.size)
        return found.single()
    }

    /** The views of type [T] that are shown: they and every view above them visible. */
    private inline fun <reified T : View> shown(root: View): List<T> = mutableListOf<T>().also { collect(root, T::class.java, it) }

    private fun <T : View> collect(view: View, type: Class<T>, out: MutableList<T>) {
        if (view.visibility != View.VISIBLE) return
        if (type.isInstance(view)) out += type.cast(view)!!
        if (view is ViewGroup) for (i in 0 until view.childCount) collect(view.getChildAt(i), type, out)
    }

    @Test fun savedWalkQuestionsAreExplicitAndDoNotOfferLiveTools() {
        val c = context()
        val calls = mutableListOf<String>()
        val recorder = Recorder(calls)
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val upload = PanelFixtures.upload(KeyframeUploader.State.FINISHED, "session", sent = 7)
        val saved = PanelStatus.snapshot(PanelFixtures.inputs(upload = upload)).copy(
            models = ModelOptions(signedIn = true),
            scene = ControlPanel.Scene(sessionId = "walk", canAsk = true, savedAsk = true, canRead = true))
        panel.render(saved)
        press(root, "Ask")
        val (width, height) = lay(root)
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("last saved walk") })
        assertEquals("Ask about this saved walk", shown<EditText>(root).single().hint)
        assertTrue(shown<View>(root).none { it.contentDescription in listOf("Count tag", "Rescan", "Guide", "Stop & save") })
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        dir.mkdirs()
        File(dir, "11t-saved-walk.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertEquals(1, recorder.voicePreparations)
        press(root, "Summary")
        assertTrue(shown<EditText>(root).single().text.contains("Summarize"))
        press(root, "Clear chat")
        assertTrue(shown<EditText>(root).single().text.isEmpty())
        press(root, "Ideas")
        press(root, "Inventory")
        assertTrue(calls.none { it.startsWith("send ") })
        press(root, "Send")
        assertTrue("send Which objects were tagged in my saved walk?" in calls)
        recorder.reply?.invoke(CompanionReply("There are two chair tags."))
        press(root, "Read aloud")
        assertTrue("read There are two chair tags." in calls)
        press(root, "Follow up")
        assertEquals("What else should I check from your last answer?", shown<EditText>(root).single().text.toString())
        assertTrue("stop voice" in calls)
        press(root, "Send")
        val stale = requireNotNull(recorder.reply)
        panel.render(saved.copy(scene = ControlPanel.Scene(sessionId = "walk")))
        assertTrue("cancel question" in calls)
        stale(CompanionReply("Private reply"))
        assertTrue(shown<android.widget.TextView>(root).none { it.text.contains("Private reply") })
        assertTrue(shown<EditText>(root).single().text.isEmpty())
        assertFalse(button(root, "Send").isEnabled)
    }

    @Test fun switchingModelRetiresThePreviousAnswerButKeepsAnUnsentDraft() {
        val c = context()
        val recorder = Recorder(mutableListOf())
        val panel = ControlPanel(recorder)
        val root = panel.build(c, settings(c))
        val models = ModelOptions(7, signedIn = true, ids = listOf("first", "second"))
        val live = PanelStatus.snapshot(PanelFixtures.recording()).copy(models = models,
            scene = ControlPanel.Scene(sessionId = "walk", canAsk = true, canRead = true))
        panel.render(live)
        press(root, "Ask")
        press(root, "Inventory")
        press(root, "Send")
        recorder.reply?.invoke(CompanionReply("Check the door.", find = "door", guide = true))
        press(root, "AI model")
        press(root, "Back")
        assertTrue(button(root, "Follow up").isEnabled)
        press(root, "AI model")
        press(root, "Use second")
        panel.render(live.copy(models = models.copy(selected = "second")))
        assertEquals("Ask about this walk", shown<EditText>(root).single().hint)
        assertTrue(button(root, "Inventory").isEnabled)
        assertTrue(shown<android.widget.TextView>(root).none { it.text.contains("Check the door.") })
        assertTrue(shown<View>(root).none { it.contentDescription in listOf("Read aloud", "Find door", "Guide rescan") })
        shown<EditText>(root).single().setText("What changed?")
        press(root, "AI model")
        press(root, "Use first")
        panel.render(live)
        assertEquals("What changed?", shown<EditText>(root).single().text.toString())
        assertTrue(button(root, "Send").isEnabled)
    }

    @Test fun modelsRespectSignInRefreshAndReturnToTheCurrentDraft() {
        val context = context()
        val calls = mutableListOf<String>()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        val idle = PanelStatus.snapshot(PanelFixtures.signedInFound())
        panel.render(idle)
        panel.show(ControlPanel.Page.SETTINGS)
        assertFalse(button(root, "Choose").isEnabled)
        val models = ModelOptions(7, signedIn = true, ids = listOf("qwen3:8b", "gemma3:12b", "llama3.2:3b"))
        panel.render(idle.copy(models = models))
        press(root, "Choose")
        assertEquals(ControlPanel.Page.MODELS, panel.shownPage)
        assertEquals("models", calls.last())
        assertFalse(button(root, "Using qwen3:8b").isClickable)
        press(root, "Use gemma3:12b")
        assertEquals("select 7 gemma3:12b", calls.last())
        assertEquals(ControlPanel.Page.SETTINGS, panel.shownPage)
        val recording = PanelStatus.snapshot(PanelFixtures.recording())
        val live = recording.copy(models = models.copy(selected = "gemma3:12b"),
            scene = recording.scene.copy(canAsk = true))
        panel.render(live)
        panel.show(ControlPanel.Page.COMPANION)
        shown<EditText>(root).single().setText("What changed?")
        press(root, "AI model")
        assertTrue(button(root, "Stop & save").isEnabled)
        assertFalse(button(root, "Using gemma3:12b").isClickable)
        companionSnapshot(root, "06k-models")
        press(root, "Refresh")
        panel.render(live.copy(models = live.models.copy(ids = emptyList(), failed = true)))
        assertTrue(shown<android.widget.TextView>(root).any { it.text.contains("is unavailable") })
        assertTrue(shown<View>(root).none { it.contentDescription == "Use qwen3:8b" })
        press(root, "Back")
        assertEquals(ControlPanel.Page.COMPANION, panel.shownPage)
        assertEquals("What changed?", shown<EditText>(root).single().text.toString())
        press(root, "AI model")
        panel.render(live.copy(models = ModelOptions(accountEpoch = 1)))
        press(root, "Back")
        assertTrue(shown<EditText>(root).single().text.isEmpty())
    }

    private class Recorder(private val calls: MutableList<String>) : ControlPanel.Actions {
        override fun onLoadModels() { calls += "models" }
        override fun onChooseModel(ticket: Long, id: String): Boolean {
            calls += "select $ticket $id"
            return true
        }

        override fun onOpenGuestRecovery() { calls += "recover" }
        override fun onGuestChoice(server: String, code: String?, recover: Boolean) {
            assertEquals(PanelFixtures.SERVER, server)
            calls += when {
                code == null -> "guest live"
                recover -> "guest retry"
                else -> "guest private"
            }
        }

        override fun onJoinRoom(code: String) { calls += "join ${code.length}" }
        override fun onCancelJoin() { calls += "cancel join" }
        override fun onLeaveRoom() { calls += "leave room" }

        override fun onSaveAddress(text: String) {
            calls += "save $text"
        }

        override fun onOpenAccount() {
            calls += "open account"
        }

        override fun onNewCode() {
            calls += "new code"
        }

        override fun onCancelSignIn() {
            calls += "cancel sign-in"
        }

        override fun onSignOut() {
            calls += "sign out"
        }

        override fun onBrowserSignIn() {
            calls += "browser sign-in"
        }

        override fun onOpenPairing() { calls += "open pairing" }
        override fun onScanPairQr() { calls += "scan qr" }
        override fun onEnterPairCode(address: String, code: String) { calls += "manual code" }
        override fun onConfirmPair() { calls += "confirm pairing" }
        override fun onCancelPair() { calls += "cancel pairing" }
        override fun onEnableCamera() { calls += "enable camera" }
        override fun onBoxAction(action: ControlPanel.BoxAction, target: Long?, label: String) {
            calls += "$action $target $label"
        }
        override fun onSceneSelection(frameIndex: Int?, itemId: String?) { calls += "scene $frameIndex $itemId" }
        override fun onLoadRoom() { calls += "load room" }
        var paused = false
        override fun onPauseForReview(paused: Boolean) { this.paused = paused }
        override fun onSyncPoint() { calls += "sync" }
        override fun onResetSync(remove: Boolean) { calls += if (remove) "remove sync" else "restart sync" }
        var deferReady = false
        var onReady: (() -> Unit)? = null
        var onSpeechIssue: ((SpeechIssue) -> Unit)? = null
        var draft: ((String?) -> Unit)? = null
        var reply: ((CompanionReply) -> Unit)? = null
        override fun onDictate(ready: () -> Unit, done: (String?, SpeechIssue?) -> Unit) {
            draft = { done(it, null) }
            onSpeechIssue = { done(null, it) }
            onReady = ready
            if (!deferReady) ready()
            calls += "dictate"
        }
        override fun onAskCompanion(question: String, done: (CompanionReply) -> Unit) {
            reply = done
            calls += "send $question"
        }
        override fun onCancelCompanion() { calls += "cancel question" }
        var readDone: ((Boolean) -> Unit)? = null
        var readStarted: (() -> Unit)? = null
        var voicePreparations = 0
        override fun onPrepareReadback() { voicePreparations++ }
        override fun onReadCompanion(answer: String, started: () -> Unit, done: (Boolean) -> Unit) {
            readStarted = started
            readDone = done
            calls += "read $answer"
        }
        override fun onStopReading() { calls += "stop voice" }
        var done: ((SceneQuestion?) -> Unit)? = null
        override fun onPrepareVoice() { calls += "prepare mic" }
        override fun onAskVoice(ready: () -> Unit, done: (SceneQuestion?, SpeechIssue?) -> Unit) {
            this.done = { done(it, null) }
            onSpeechIssue = { done(null, it) }
            onReady = ready
            if (!deferReady) ready()
            calls += "listen"
        }
        override fun onCancelVoice() { calls += "cancel mic" }
        override fun onExportRoom(confirmedPlanes: List<String>) {
            assertEquals(listOf("-1"), confirmedPlanes)
            calls += "save map"
        }

        override fun onRoomDecision(add: Boolean, includeMesh: Boolean) {
            calls += if (includeMesh) "mesh $add" else "room $add"
        }

        override fun onConsent(allowed: Boolean) {
            calls += "consent $allowed"
        }

        override fun onWithdraw() {
            calls += "withdraw"
        }

        override fun onStartCapture() {
            calls += "start"
        }

        override fun onStopCapture() {
            calls += "stop"
        }

        override fun onRecordDatasetChanged(on: Boolean) {
            calls += "dataset $on"
        }

        override fun onIdentifyOnPinchChanged(on: Boolean) {
            calls += "identify $on"
        }

        override fun onLoadSplat(input: String) {
            calls += "load $input"
        }

        override fun onShowLocalSplat() {
            calls += "show local"
        }

        override fun onHideSplat() {
            calls += "hide"
        }

        override fun onMirrorChanged(on: Boolean) {
            calls += "mirror $on"
        }

        override fun onStylusChanged(stylus: Stylus) {
            calls += "stylus ${stylus.stored}"
        }

        override fun onPanelWristChanged(wrist: Hand) {
            calls += "wrist ${wrist.word}"
        }
    }

    private companion object {
        /** DpDisplayOptions.DEFAULT_DPI in Spatial SDK 0.15.0. */
        const val DPI = 288

        val KEY: javax.crypto.SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    }
}
