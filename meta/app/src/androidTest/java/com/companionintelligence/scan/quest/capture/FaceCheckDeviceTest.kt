package com.companionintelligence.scan.quest.capture

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.media.FaceDetector
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.companionintelligence.scan.quest.patterns
import com.companionintelligence.scan.quest.photo
import com.companionintelligence.scan.quest.picture
import com.companionintelligence.scan.quest.report
import com.companionintelligence.scan.quest.timed
import com.companionintelligence.scan.quest.yuvFrame
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream

/** The last check on a pinched object's picture: the face finder of this device's own Android. */
@RunWith(AndroidJUnit4::class)
class FaceCheckDeviceTest {
    @Test
    fun noFaceIsFoundInPlainPatterns() {
        // False, not null: the finder passed the app's own check on this device.
        for ((name, pattern) in patterns(320, 240)) assertEquals(name, false, ObjectCrop.faceIn(jpeg(pattern)))
    }

    @Test
    fun theFaceInTheAstronautPhotoIsFoundInItsCut() {
        val frame = yuvFrame(photo("astronaut.png"))
        val head = requireNotNull(ObjectCrop.region(listOf(0.25f, 0.03f, 0.65f, 0.43f), frame.width, frame.height))
        val cut = requireNotNull(ObjectCrop.encode(frame, head))
        assertEquals(true, timed("face check of a ${head.width}×${head.height} cut") { ObjectCrop.faceIn(cut) })
        // faceIn also says true when it cannot look at all, so the finder itself has to find the face.
        val decoded = requireNotNull(BitmapFactory.decodeByteArray(cut, 0, cut.size))
        assertTrue("a face in the cut", faces(decoded).isNotEmpty())
    }

    /** No assertion: which drawn faces are taken for one, to tell whether one could show that the finder works. */
    @Test
    fun drawnFaces() {
        val shaded = picture(320, 320) { shadedFace() }
        val drawn = listOf(
            "smiley" to picture(320, 320) { smiley() },
            "cartoon" to picture(320, 320) { cartoonFace() },
            "shaded" to shaded,
            "shaded and softened" to
                Bitmap.createScaledBitmap(Bitmap.createScaledBitmap(shaded, 80, 80, true), 320, 320, true),
            "shaded, small in a wide picture" to picture(640, 480) {
                drawColor(Color.rgb(90, 110, 130))
                drawBitmap(shaded, null, RectF(250f, 150f, 390f, 290f), Paint(Paint.FILTER_BITMAP_FLAG))
            },
            "two blots and a bar" to picture(320, 320) { blots() },
        )
        for ((name, face) in drawn) {
            report("drawn $name: faceIn ${ObjectCrop.faceIn(jpeg(face))}; found ${faces(face).ifEmpty { "none" }}")
        }
    }

    private fun jpeg(picture: Bitmap): ByteArray = ByteArrayOutputStream().also {
        picture.compress(Bitmap.CompressFormat.JPEG, CaptureController.JPEG_QUALITY, it)
    }.toByteArray()

    /** Each face Android finds in [picture], with its confidence and the distance between its eyes. */
    private fun faces(picture: Bitmap): String {
        val rgb = picture.copy(Bitmap.Config.RGB_565, false)
        val found = arrayOfNulls<FaceDetector.Face>(4)
        val count = FaceDetector(rgb.width, rgb.height, found.size).findFaces(rgb, found)
        return found.take(count).filterNotNull().joinToString {
            "confidence %.2f with eyes %.0f px apart".format(it.confidence(), it.eyesDistance())
        }
    }

    private fun fill(colour: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = colour }

    private fun line(colour: Int, width: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = colour
        style = Paint.Style.STROKE
        strokeWidth = width
    }

    /** [colour] at the middle, fading to nothing at [radius]. */
    private fun soft(x: Float, y: Float, radius: Float, colour: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(x, y, radius, colour, Color.TRANSPARENT, Shader.TileMode.CLAMP)
    }

    private fun Canvas.smiley() {
        drawColor(Color.WHITE)
        drawCircle(160f, 160f, 120f, fill(Color.rgb(255, 205, 0)))
        drawCircle(118f, 128f, 16f, fill(Color.BLACK))
        drawCircle(202f, 128f, 16f, fill(Color.BLACK))
        drawArc(95f, 110f, 225f, 230f, 30f, 120f, false, line(Color.BLACK, 12f))
    }

    private fun Canvas.cartoonFace() {
        drawColor(Color.rgb(200, 205, 210))
        drawOval(65f, 25f, 255f, 230f, fill(Color.rgb(70, 45, 30)))
        drawOval(80f, 55f, 240f, 285f, fill(Color.rgb(222, 172, 138)))
        for (x in listOf(125f, 195f)) {
            drawLine(x - 24f, 128f, x + 24f, 124f, line(Color.rgb(60, 40, 30), 7f))
            drawOval(x - 18f, 140f, x + 18f, 158f, fill(Color.WHITE))
            drawCircle(x, 149f, 8f, fill(Color.rgb(40, 25, 15)))
        }
        drawLine(160f, 160f, 150f, 200f, line(Color.rgb(160, 110, 85), 5f))
        drawLine(150f, 200f, 172f, 202f, line(Color.rgb(160, 110, 85), 5f))
        drawOval(130f, 222f, 190f, 242f, fill(Color.rgb(170, 70, 70)))
    }

    private fun Canvas.shadedFace() {
        drawColor(Color.rgb(60, 70, 90))
        drawOval(70f, 30f, 250f, 200f, fill(Color.rgb(50, 35, 25)))
        drawOval(85f, 60f, 235f, 285f, Paint(Paint.ANTI_ALIAS_FLAG).apply {
            val lit = Color.rgb(235, 190, 155)
            shader = RadialGradient(160f, 150f, 150f, lit, Color.rgb(150, 105, 80), Shader.TileMode.CLAMP)
        })
        for (x in listOf(128f, 192f)) {
            drawCircle(x, 148f, 30f, soft(x, 148f, 30f, Color.argb(150, 80, 45, 35)))
            drawOval(x - 16f, 143f, x + 16f, 157f, fill(Color.rgb(225, 215, 210)))
            drawCircle(x, 150f, 7f, fill(Color.rgb(35, 20, 15)))
            drawArc(x - 26f, 118f, x + 26f, 146f, 200f, 140f, false, line(Color.rgb(65, 40, 30), 6f))
        }
        drawOval(150f, 150f, 170f, 205f, soft(160f, 180f, 30f, Color.argb(90, 255, 225, 200)))
        drawOval(140f, 196f, 180f, 212f, soft(160f, 204f, 20f, Color.argb(160, 90, 50, 40)))
        drawOval(132f, 225f, 188f, 243f, fill(Color.rgb(165, 80, 75)))
        drawLine(134f, 234f, 186f, 234f, line(Color.rgb(100, 45, 45), 3f))
    }

    private fun Canvas.blots() {
        drawColor(Color.BLACK)
        drawOval(80f, 50f, 240f, 280f, fill(Color.WHITE))
        drawOval(110f, 125f, 145f, 150f, fill(Color.BLACK))
        drawOval(175f, 125f, 210f, 150f, fill(Color.BLACK))
        drawRect(125f, 215f, 195f, 232f, fill(Color.BLACK))
    }
}
