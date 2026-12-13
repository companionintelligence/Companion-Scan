package com.companionintelligence.scan.quest

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.GradientDrawable
import android.text.TextPaint
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ScrollView
import com.companionintelligence.scan.quest.auth.AesGcmBox
import com.companionintelligence.scan.quest.auth.PortalSignIn
import com.companionintelligence.scan.quest.qr.QrView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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
        shows("01b-main-sign-in-needed", PanelFixtures.signInNeeded(), "the server asks for it: sign in in Settings")
        shows("01c-main-camera-error", PanelFixtures.cameraError(), "permission missing")
        shows("01d-main-message", PanelFixtures.withMessage(), "Saved ${PanelFixtures.SERVER}/")
        shows("01e-main-found-not-answering", PanelFixtures.signedInFoundSilent(), "scan.example.org:5173 · not answering")
        shows(
            "01f-main-typed-account-lists-none",
            PanelFixtures.signedInTyped(),
            "lab.example.org:5173 · typed: your account lists none",
            typed = PanelFixtures.TYPED,
        )
        shows("01g-main-stylus-left", PanelFixtures.stylus(Stylus.LEFT_HAND), "The panel follows your right hand, or waits in front of you.")
        shows("02-main-recording", PanelFixtures.recording(), "${ControlPanel.DOT} REC 01:23")
        shows("03-main-saving", PanelFixtures.saving(), "Saving…")
        shows("03a-main-finishing-sign-in", PanelFixtures.finishingSignIn(), ControlPanel.FINISHING_SIGN_IN)
        shows("03b-main-finding-server", PanelFixtures.findingServer(), ControlPanel.FINDING_SERVER)
        shows("04-details", PanelFixtures.recording(), "session ${PanelFixtures.SESSION_ID}", ControlPanel.Page.DETAILS)
        shows("04a-details-bottom", PanelFixtures.recording(), PanelFixtures.VISION, ControlPanel.Page.DETAILS, scrolled = true)
        shows("06-settings", PanelFixtures.ready(), PanelStatus.SIGNED_IN_TITLE, ControlPanel.Page.SETTINGS)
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
            "MX Ink found in your left hand. Turn Stylus on to move the panel to your right hand.",
            ControlPanel.Page.SETTINGS,
        ) { scrollTo(it, ControlPanel.STYLUS_TITLE) }
        shows("07-sign-in-code", PanelFixtures.signInCode(), "WDJB-MJHT", ControlPanel.Page.ACCOUNT)
        shows("07a-sign-in-expired", PanelFixtures.signInExpired(), "The code expired", ControlPanel.Page.ACCOUNT)
        shows("07b-sign-in-denied", PanelFixtures.signInDenied(), "Sign-in declined", ControlPanel.Page.ACCOUNT)
        shows("07c-signed-in-found-server", PanelFixtures.signedInFound(), "Your Scan server: scan.example.org:5173", ControlPanel.Page.ACCOUNT)
        shows("07d-sign-in-code-and-browser", PanelFixtures.signInCodeWithBrowser(), ControlPanel.USE_BROWSER, ControlPanel.Page.ACCOUNT)
        shows("07e-account-while-scanning", PanelFixtures.accountWhileScanning(), PanelStatus.WAIT_FOR_SCAN, ControlPanel.Page.ACCOUNT)
        shows("08-consent", PanelFixtures.ready(), ScanConsent.WORDS.details.first(), ControlPanel.Page.CONSENT)
        shows("09-withdraw-armed", PanelFixtures.recording(), ControlPanel.CONFIRM_WITHDRAW) { root -> press(root, ControlPanel.WITHDRAW) }
        shows("09a-withdrawing", PanelFixtures.withdrawing(), "WITHDRAWING")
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
    fun aButtonShowsEachStateInItsFill() {
        val context = context()
        val panel = ControlPanel(Recorder(mutableListOf()))
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        val start = button(root, "Start scan")
        fun fill() = (start.background as GradientDrawable).color!!.defaultColor
        assertEquals("the accent, #4fd1b5", 0xff4fd1b5.toInt(), fill())
        start.isHovered = true
        assertEquals("hovered: lifted a fifth toward white", 0xff72dac4.toInt(), fill())
        start.isPressed = true
        assertEquals("pressed: darkened a quarter", ControlPanel.ButtonPaint.fill(ControlPanel.ButtonFill.PRIMARY, true, true, true), fill())
        start.isPressed = false
        start.isHovered = false
        panel.render(PanelStatus.snapshot(PanelFixtures.cameraError()))
        assertFalse(start.isEnabled)
        assertEquals("Unity's fade: 45 % over the panel, in linear light", 0xff369581.toInt(), fill())
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertEquals("and back when it can be pressed again", 0xff4fd1b5.toInt(), fill())

        // A button with light ink darkens under the ray instead, so its label keeps 4.5:1 (ButtonPaintTest).
        val details = button(root, "Details")
        details.isHovered = true
        assertEquals(0xff09574d.toInt(), (details.background as GradientDrawable).color!!.defaultColor)
    }

    @Test
    fun anArmedWithdrawGoesBackOnItsOwn() {
        val calls = mutableListOf<String>()
        val context = context()
        val panel = ControlPanel(Recorder(calls)) { now }
        val root = panel.build(context, settings(context))
        panel.render(PanelStatus.snapshot(PanelFixtures.recording()))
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
        panel.show(ControlPanel.Page.MAIN)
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
        press(root, "Details")
        press(root, "Back")
        button(root, ControlPanel.WITHDRAW)
        press(root, ControlPanel.WITHDRAW)
        press(root, "Show splat")
        button(root, ControlPanel.WITHDRAW)

        // Pressed again in time: withdrawn.
        press(root, ControlPanel.WITHDRAW)
        now += ControlPanel.ARM_MS - 1
        press(root, ControlPanel.CONFIRM_WITHDRAW)
        assertEquals(listOf("show local", "withdraw"), calls)

        // Nothing sent, nothing to withdraw.
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        assertFalse(button(root, ControlPanel.WITHDRAW).isEnabled)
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
        press(root, "Stop scan")
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        press(root, "Show splat")
        press(root, "Hide splat")

        press(root, "Settings")
        shown<EditText>(root).first { it.text.toString() == PanelFixtures.SERVER }.setText("https://scan.example.org:5174")
        press(root, "Save")
        press(root, "Clear")
        press(root, PanelStatus.SIGNED_IN_TITLE)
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
        press(root, ControlPanel.WITHDRAW)
        press(root, ControlPanel.CONFIRM_WITHDRAW)
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        press(root, "Start scan")

        assertEquals(
            listOf(
                "start", "stop", "show local", "hide",
                "save https://scan.example.org:5174", "save ", "open account", "new code", "cancel sign-in",
                "stylus left", "stylus right", "stylus off",
                "load kitchen.splat.ply", "show local", "hide",
                "dataset true", "mirror false",
                "browser sign-in", "sign out",
                "consent true", "consent false",
                "withdraw",
                "start",
            ),
            calls,
        )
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
            "The panel follows your other hand, or waits in front of you.",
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
        fun notice() = shown<android.widget.TextView>(root).single { "The panel follows" in it.text.toString() }
        panel.render(PanelStatus.snapshot(PanelFixtures.ready()))
        lay(root)
        assertTrue(notice().text.toString(), notice().text.endsWith(ControlPanel.HELP))

        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.LEFT_HAND)))
        val left = notice().text.toString()
        for (words in listOf("Point the stylus at a button and press the middle button.", "The panel follows your right hand, or waits in front of you.")) {
            assertTrue("\"$words\" in: $left", words in left)
        }
        assertFalse("a stylus does not pinch: $left", "pinch" in left)
        assertFalse("a touch of the tip is not promised: $left", "tip" in left)
        panel.render(PanelStatus.snapshot(PanelFixtures.stylus(Stylus.RIGHT_HAND)))
        assertTrue(notice().text.toString(), notice().text.endsWith("The panel follows your left hand, or waits in front of you."))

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
        fun notice() = shown<android.widget.TextView>(root).single { "The panel follows" in it.text.toString() }.text.toString()
        fun follows(hand: String) = "The panel follows your $hand hand, or waits in front of you."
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
        val left = "MX Ink found in your left hand. Turn Stylus on to move the panel to your right hand."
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
        for ((inputs, why) in cases) {
            panel.render(PanelStatus.snapshot(inputs))
            lay(root)
            val text = "lab.example.org:5173 · typed: $why"
            val value = shown<android.widget.TextView>(root).single { it.text.toString() == text }
            // At the least size the row's text gets to, it loses no end: the reason is read whole.
            val paint = TextPaint(value.paint).apply { textSize = value.autoSizeMinTextSize.toFloat() }
            val room = value.width - value.totalPaddingLeft - value.totalPaddingRight
            assertTrue("\"$text\" fits: ${paint.measureText(text)} of $room px", paint.measureText(text) <= room)
        }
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
        assertEquals("already withdrawn", false, button(root, ControlPanel.WITHDRAW).isEnabled)
        // No browser session for the typed server: Use browser is offered, but not while a scan runs.
        panel.render(PanelStatus.snapshot(PanelFixtures.recording().copy(session = null)))
        assertEquals(true, button(root, "Stop scan").isEnabled)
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
        panel.render(PanelStatus.snapshot(inputs))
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

    private class Recorder(private val calls: MutableList<String>) : ControlPanel.Actions {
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
    }

    private companion object {
        /** DpDisplayOptions.DEFAULT_DPI in Spatial SDK 0.15.0. */
        const val DPI = 288

        val KEY: javax.crypto.SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    }
}
