package com.companionintelligence.scan.quest.scene

import android.graphics.Bitmap
import android.graphics.Canvas
import android.text.TextPaint
import com.companionintelligence.scan.quest.identify.ObjectCard
import com.companionintelligence.scan.quest.identify.PinchIdentify
import com.companionintelligence.scan.quest.capture.CropRefusal
import com.companionintelligence.scan.quest.upload.Described
import com.companionintelligence.scan.quest.upload.ObjectDescriber
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * The card by a pinched object, drawn as the headset draws it, to build/outputs/ui-screens or uiScreensDir, with the
 * longest words it takes: a corner stays clear and the middle is painted.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ObjectCardArtTest {
    private val dir = File(System.getProperty("uiScreensDir") ?: "build/outputs/ui-screens")

    private fun draw(name: String, card: ObjectCard) {
        val bitmap = Bitmap.createBitmap(CARD_PIXELS_WIDE, CARD_PIXELS_HIGH, Bitmap.Config.ARGB_8888)
        drawCard(Canvas(bitmap), TextPaint(TextPaint.ANTI_ALIAS_FLAG), card)
        assertEquals("$name: the corner is clear", 0, bitmap.getPixel(0, 0))
        val colours = HashSet<Int>()
        for (y in 0 until bitmap.height step 3) for (x in 0 until bitmap.width step 3) colours += bitmap.getPixel(x, y)
        assertTrue("$name is drawn: ${colours.size} colours", colours.size > 3)
        dir.mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun theCardIsDrawnWithItsLongestWords() {
        val host = "companion-scan-server.example-tailnet.example.org"
        draw("card-named", ObjectCard(1, "Stainless steel pour-over kettle wit…",
            "A matte black gooseneck kettle with a wooden handle and a thermometer set into the lid for brewing coffee",
            "From your Scan server, $host"))
        draw("card-asking", ObjectCard(1, "Identifying…", "Keep looking at it, with your hands off to the side.",
            "A picture of it goes to $host; its vision model may be on another computer"))
        draw("card-refused", ObjectCard(1, "Not identified", PinchIdentify.message(CropRefusal.PERSON)))
        draw("card-failed", ObjectCard(1, "Not identified", ObjectDescriber.OLD_SERVER.message,
            "Your Scan server, $host, got the picture."))
    }

    @Test
    fun noRefusalIsCutShort() {
        val bitmap = Bitmap.createBitmap(CARD_PIXELS_WIDE, CARD_PIXELS_HIGH, Bitmap.Config.ARGB_8888)
        fun cut(body: String) = drawCard(Canvas(bitmap), TextPaint(TextPaint.ANTI_ALIAS_FLAG), ObjectCard(1, "Not identified", body))
        val words = CropRefusal.entries.map { PinchIdentify.message(it) } + PinchIdentify.BUSY +
            listOf(ObjectDescriber.SIGN_IN_ENDED, ObjectDescriber.UNREACHABLE).map { it.message } + ObjectDescriber.SIGN_IN_WAITS
        for (body in words) assertFalse(body, cut(body))
        assertTrue("the check itself sees a cut", cut("Too long to show. ".repeat(20)))
    }

    /** The cards that name the server, with a long host and each thing a server's answer can put above the name. */
    @Test
    fun noCardThatNamesTheServerIsCutShort() {
        val host = "companion-scan-server.example-tailnet.example.org"
        val bitmap = Bitmap.createBitmap(CARD_PIXELS_WIDE, CARD_PIXELS_HIGH, Bitmap.Config.ARGB_8888)
        fun cut(card: ObjectCard) = drawCard(Canvas(bitmap), TextPaint(TextPaint.ANTI_ALIAS_FLAG), card)
        val identify = PinchIdentify()
        var ticket = identify.start(0, host, 0)!!
        val looking = identify.card(0)!!
        identify.sending(ticket)
        for (card in listOf(looking, identify.card(0)!!)) assertFalse("$card", cut(card))
        identify.clear()
        val replies = listOf(200 to "[]", 200 to "{}", 400 to "{}", 401 to "{}", 403 to "{}", 404 to "{}", 500 to "{}",
            501 to """{"code":"cloud-model"}""", 501 to "{}", 503 to """{"code":"model-failed"}""", 503 to "{}", 504 to "{}")
        val messages = replies.map { (code, raw) -> (ObjectDescriber.reply(code, raw, "cup") as Described.Failed).message }
        (messages + ObjectDescriber.SIGN_IN_WAITS).forEachIndexed { index, message ->
            ticket = identify.start(index.toLong(), host, 0)!!
            identify.failed(ticket, message, host)
            val card = identify.card(index.toLong())!!
            assertFalse("$card", cut(card))
        }
        assertTrue("the check sees a cut foot", cut(ObjectCard(1, "Blue mug", null, "From your Scan server. ".repeat(20))))
    }

    @Test
    fun theWholeHostShowsSoThatTwoServersNeverReadAlike() {
        fun pixels(host: String): IntArray {
            val bitmap = Bitmap.createBitmap(CARD_PIXELS_WIDE, CARD_PIXELS_HIGH, Bitmap.Config.ARGB_8888)
            drawCard(Canvas(bitmap), TextPaint(TextPaint.ANTI_ALIAS_FLAG),
                ObjectCard(1, "Blue mug", "A blue ceramic mug", "From your Scan server, $host"))
            return IntArray(bitmap.width * bitmap.height).also {
                bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            }
        }
        val one = pixels("companion-scan-server.example-tailnet.example.org")
        assertFalse(one.contentEquals(pixels("companion-scan-server.example-tailnet.example.net")))
    }
}
