package com.companionintelligence.scan.quest.capture

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.FaceDetector
import android.util.Log
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.PixelRegion
import com.companionintelligence.scan.quest.vision.VisionModel
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.tan

sealed interface CropResult {
    class Picture(val jpeg: ByteArray) : CropResult
    data class Refused(val reason: CropRefusal) : CropResult
}

enum class CropRefusal { PERSON, NOT_SEEN, TOO_SMALL, UNCHECKED, FAILED }

/**
 * The one picture a pinch asks for: the detected object [objectId], cut out of a camera frame that detected it. It is
 * taken only after frames in a row show the object with no person and no tracked hand near it, and after the cut itself
 * shows no one either ([step]). Served on the vision thread ([CaptureController]); nothing else of any frame is kept.
 *
 * A person or a hand seen at any point, even while the object is hidden, asks for more clear frames than usual; one
 * still there at the deadline, or a model that cannot tell, ends the request with no picture. A detector can miss a
 * person: the check keeps back what it sees.
 */
class CropRequest(
    val objectId: Long,
    /** On the frames' clock ([YuvFrame.realtimeNs]). */
    private val deadlineNs: Long,
    private val done: (CropResult) -> Unit,
) {
    private var clear = 0
    private var needed = CLEAR_FRAMES
    private var personSeen = false
    /** Where the object was last seen, for the frames it is not. */
    private var lastRegion: PixelRegion? = null

    /**
     * One processed frame: [box] is the object's box in it (null when the object was not detected in it), [people]
     * where a person may be in it (null when that cannot be told), and [handIn] says whether a tracked hand shows in a
     * region of it (null when the hands of that moment are not known). Null: wait for the next frame.
     */
    internal fun step(
        frame: YuvFrame, box: List<Float>?, people: List<List<Float>>?, vision: VisionModel,
        encode: (YuvFrame, PixelRegion) -> ByteArray?, faceIn: (ByteArray) -> Boolean?,
        handIn: (PixelRegion) -> Boolean?,
    ): CropResult? {
        if (frame.realtimeNs > deadlineNs) return refused(if (personSeen) CropRefusal.PERSON else CropRefusal.NOT_SEEN)
        if (people == null) return refused(CropRefusal.UNCHECKED)
        if (box == null) {
            clear = 0
            // Often hidden behind the hand that pinched: a person or a hand where it was last seen still counts, and,
            // never yet seen, a person anywhere.
            val last = lastRegion
            val near = if (last == null) people.isNotEmpty()
                else people.any { ObjectCrop.touches(it, last, frame.width, frame.height) } || handIn(last) == true
            return if (near) someoneThere() else null
        }
        val region = ObjectCrop.region(box, frame.width, frame.height) ?: return refused(CropRefusal.TOO_SMALL)
        lastRegion = region
        if (people.any { ObjectCrop.touches(it, region, frame.width, frame.height) }) return someoneThere()
        when (handIn(region)) {
            true -> return someoneThere()
            // Where the hands were is not known: this frame does not count.
            null -> { clear = 0; return null }
            false -> Unit
        }
        if (++clear < needed) return null
        // The cut is looked at again, by itself: the detector can find there someone it missed in the whole frame.
        val inside = vision.peopleIn(frame, region) ?: return refused(CropRefusal.UNCHECKED)
        if (inside.isNotEmpty()) return someoneThere()
        val jpeg = encode(frame, region) ?: return refused(CropRefusal.FAILED)
        return when (faceIn(jpeg)) {
            null -> refused(CropRefusal.UNCHECKED)
            true -> someoneThere()
            false -> CropResult.Picture(jpeg)
        }
    }

    internal fun finish(result: CropResult) = done(result)

    private fun refused(reason: CropRefusal) = CropResult.Refused(reason)

    /** Often the wearer's own hand, still up from the pinch: wait for it to go, and then look for longer. */
    private fun someoneThere(): CropResult? {
        clear = 0
        needed = CLEAR_FRAMES_AFTER_PERSON
        personSeen = true
        return null
    }

    internal companion object {
        const val CLEAR_FRAMES = 2
        const val CLEAR_FRAMES_AFTER_PERSON = 4
    }
}

internal object ObjectCrop {
    /** Around the box, as a part of its width and height: a little of its surroundings helps the model name it. */
    private const val MARGIN = 0.1f

    /** A smaller box says too little to name; the wearer is asked to move closer. */
    private const val MIN_SIDE = 48

    /** How far from its tracked pose a hand is taken to reach: from the wrist to past the fingertips. */
    const val HAND_RADIUS_M = 0.18

    /**
     * The JPEG stores whole blocks of this many pixels a side, and YuvImage's encoder reads them from the whole frame
     * it is given: a cut of any other size would put pixels from around it, which nothing here checked, in the file.
     */
    private const val BLOCK = 16

    /**
     * The pixels of [box] (normalized XYXY, y down) with [MARGIN] around it, widened to whole [BLOCK]s, on even edges
     * for the 4:2:0 chroma; null when it is too small or no box at all.
     */
    fun region(box: List<Float>, width: Int, height: Int): PixelRegion? {
        if (box.size != 4 || !box.all { it.isFinite() }) return null
        val (l, t, r, b) = box
        if ((r - l) * width < MIN_SIDE || (b - t) * height < MIN_SIDE) return null
        val padX = (r - l) * MARGIN
        val padY = (b - t) * MARGIN
        fun evenDown(value: Float, max: Int) = floor(value).toInt().coerceIn(0, max) / 2 * 2
        fun evenUp(value: Float, max: Int) = minOf(max / 2 * 2, (ceil(value).toInt().coerceIn(0, max) + 1) / 2 * 2)
        val left = evenDown((l - padX) * width, width)
        val top = evenDown((t - padY) * height, height)
        val right = evenUp((r + padX) * width, width)
        val bottom = evenUp((b + padY) * height, height)
        if (right - left < MIN_SIDE || bottom - top < MIN_SIDE) return null
        val (x, wide) = wholeBlocks(left, right, width)
        val (y, high) = wholeBlocks(top, bottom, height)
        return PixelRegion(x, y, wide, high)
    }

    /**
     * [start] until [end] widened about its middle, inside [max], to a whole number of [BLOCK]s from an even start, as
     * (start, size); narrowed only where the frame has no room for the wider one.
     */
    private fun wholeBlocks(start: Int, end: Int, max: Int): Pair<Int, Int> {
        val size = minOf((end - start + BLOCK - 1) / BLOCK, max / BLOCK) * BLOCK
        return Pair(((start + end - size) / 2).coerceIn(0, max - size) / 2 * 2, size)
    }

    /**
     * True when a hand tracked at [hand] (in the scene) may show in [region] of a frame taken from [camera] through
     * [lens]: the hand is taken as a ball of [HAND_RADIUS_M]. A value that cannot be read counts as in it.
     */
    fun handShows(hand: Vec3, camera: RigidPose, lens: PinholeIntrinsics, region: PixelRegion): Boolean {
        // In the camera's own frame: +X right, +Y up, +Z forward.
        val p = camera.inverse().transformPoint(hand)
        if (!p.isFinite() || p.length() <= HAND_RADIUS_M) return true
        if (!(lens.fx > 0 && lens.fy > 0 && lens.cx.isFinite() && lens.cy.isFinite())) return true
        val (left, right) = slopes(p.x, p.z)
        val (bottom, top) = slopes(p.y, p.z)
        // A slope x/z lands on column cx + fx * slope, and a slope y/z on row cy - fy * slope.
        return lens.cx + lens.fx * right > region.left && lens.cx + lens.fx * left < region.left + region.width &&
            lens.cy - lens.fy * bottom > region.top && lens.cy - lens.fy * top < region.top + region.height
    }

    /**
     * The least and the greatest [offset]/[z] over a ball of [HAND_RADIUS_M] seen from the camera, which for a ball
     * off the axis reaches further toward it than its centre plus or minus a radius. All of it when the ball spans the
     * axis.
     */
    private fun slopes(offset: Double, z: Double): Pair<Double, Double> {
        val distance = hypot(offset, z)
        if (distance <= HAND_RADIUS_M) return Double.NEGATIVE_INFINITY to Double.POSITIVE_INFINITY
        val angle = atan2(offset, z)
        val half = asin(HAND_RADIUS_M / distance)
        val edge = PI / 2 - 1e-6
        return tan((angle - half).coerceIn(-edge, edge)) to tan((angle + half).coerceIn(-edge, edge))
    }

    /**
     * [region] of [frame] as a JPEG, and nothing else of it; null when it cannot be made. Its own buffer. A cut that
     * is not a whole number of [BLOCK]s is trimmed to one, so the encoder never reads past it.
     */
    fun encode(frame: YuvFrame, region: PixelRegion): ByteArray? {
        val width = region.width / BLOCK * BLOCK
        val height = region.height / BLOCK * BLOCK
        if (width == 0 || height == 0) return null
        return encodeJpegBytes { out ->
            YuvImage(frame.toNv21(), ImageFormat.NV21, frame.width, frame.height, null).compressToJpeg(
                Rect(region.left, region.top, region.left + width, region.top + height),
                CaptureController.JPEG_QUALITY, out,
            )
        }
    }

    /** True when the person box (normalized XYXY) overlaps [region] of a [width] by [height] frame at all. */
    fun touches(person: List<Float>, region: PixelRegion, width: Int, height: Int): Boolean =
        person[0] * width < region.left + region.width && person[2] * width > region.left &&
            person[1] * height < region.top + region.height && person[3] * height > region.top

    /**
     * Without its library Android's face finder finds nothing, in any picture, and says nothing about it. So it is
     * first tried on a drawn face it is known to find: two eyes and a mouth on a white oval.
     */
    private val faceFinderWorks by lazy {
        val drawn = Bitmap.createBitmap(320, 320, Bitmap.Config.RGB_565)
        Canvas(drawn).apply {
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
            drawColor(Color.BLACK)
            drawOval(80f, 50f, 240f, 280f, paint)
            paint.color = Color.BLACK
            drawOval(110f, 125f, 145f, 150f, paint)
            drawOval(175f, 125f, 210f, 150f, paint)
            drawRect(125f, 215f, 195f, 232f, paint)
        }
        try {
            findsFace(drawn)
        } catch (e: RuntimeException) {
            false
        } finally {
            drawn.recycle()
        }
    }

    /** [bitmap] is RGB_565 and of an even width, as FaceDetector takes it. */
    private fun findsFace(bitmap: Bitmap): Boolean =
        FaceDetector(bitmap.width, bitmap.height, 1).findFaces(bitmap, arrayOfNulls(1)) > 0

    /**
     * Android's own face finder on the picture about to be sent: a last check after the detector, for a face on a
     * screen or a poster. True when it finds one, or when the picture cannot be read; null when the finder does not
     * work here, so that nothing is sent.
     */
    fun faceIn(jpeg: ByteArray): Boolean? = if (!faceFinderWorks) null else try {
        val options = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }
        val decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, options)
        val bitmap = if (decoded == null || decoded.config == Bitmap.Config.RGB_565) decoded
            else decoded.copy(Bitmap.Config.RGB_565, false).also { decoded.recycle() }
        if (bitmap == null) true else try {
            findsFace(bitmap)
        } finally {
            bitmap.recycle()
        }
    } catch (e: RuntimeException) {
        Log.w("ObjectCrop", "face check failed (${e.javaClass.simpleName})")
        true
    }
}
