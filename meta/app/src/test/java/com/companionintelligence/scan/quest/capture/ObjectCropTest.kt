package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.PixelRegion
import com.companionintelligence.scan.quest.vision.VisionModel
import com.companionintelligence.scan.quest.vision.VisionResult
import com.companionintelligence.scan.quest.vision.VisionStatus
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The picture a pinch asks for: cut from a frame that detected the object, and never with a person in it. */
class ObjectCropTest {
    private class Looker(var inside: List<List<Float>>? = emptyList()) : VisionModel {
        val looked = mutableListOf<PixelRegion>()
        override val status = VisionStatus.NotInstalled("")
        override fun load() = Unit
        override fun analyze(frame: YuvFrame): VisionResult? = null
        override fun peopleIn(frame: YuvFrame, region: PixelRegion): List<List<Float>>? {
            looked += region
            return inside
        }
        override fun close() = Unit
    }

    private val box = listOf(0.25f, 0.25f, 0.75f, 0.75f)
    private val cut = PixelRegion(128, 96, 384, 288)
    private val vision = Looker()
    private val jpeg = byteArrayOf(1, 2, 3)
    private var encoded: ByteArray? = jpeg
    private var face: Boolean? = false
    private var hand: Boolean? = false
    private val cuts = mutableListOf<PixelRegion>()
    private val request = CropRequest(7, deadlineNs = 5_000_000_000L) {}

    private fun step(ms: Long, box: List<Float>? = this.box, people: List<List<Float>>? = emptyList()): CropResult? {
        val plane = YuvPlane(ByteArray(1), 1, 1)
        val frame = YuvFrame(640, 480, 0, ms * 1_000_000, plane, plane, plane)
        return request.step(frame, box, people, vision, { _, region -> cuts += region; encoded }, { face }, { hand })
    }

    @Test
    fun thePictureIsTakenOnlyAfterClearFramesInARow() {
        assertNull(step(0))
        assertNull("the object was not detected in this frame, so it starts over", step(100, box = null))
        assertNull(step(200))
        val taken = step(300) as CropResult.Picture
        assertArrayEquals(jpeg, taken.jpeg)
        assertEquals("the cut itself was looked at, by itself", listOf(cut), vision.looked)
        assertEquals("and only the cut was made into the picture", listOf(cut), cuts)
    }

    @Test
    fun aPersonNearTheObjectAsksForMoreClearFrames() {
        val hand = listOf(0.7f, 0.7f, 0.9f, 0.9f)
        assertNull(step(0, people = listOf(hand)))
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(100L + it)) }
        assertTrue(step(400) is CropResult.Picture)
    }

    @Test
    fun aPersonAwayFromTheCutDoesNotStopIt() {
        val away = listOf(0.85f, 0f, 1f, 1f)
        assertNull(step(0, people = listOf(away)))
        assertTrue(step(100, people = listOf(away)) is CropResult.Picture)
    }

    @Test
    fun atTheDeadlineAPersonInTheWayIsSaidAndOtherwiseThatTheObjectWasNotSeen() {
        assertNull(step(0, box = null))
        assertEquals(CropResult.Refused(CropRefusal.NOT_SEEN), step(5_001))
        val other = CropRequest(8, deadlineNs = 5_000_000_000L) {}
        val plane = YuvPlane(ByteArray(1), 1, 1)
        fun at(ms: Long) = other.step(YuvFrame(640, 480, 0, ms * 1_000_000, plane, plane, plane), box,
            listOf(listOf(0f, 0f, 1f, 1f)), vision, { _, _ -> jpeg }, { false }, { false })
        assertNull(at(0))
        assertEquals(CropResult.Refused(CropRefusal.PERSON), at(5_001))
        assertTrue("nothing was cut", vision.looked.isEmpty())
    }

    @Test
    fun aModelThatCannotTellSendsNothing() {
        assertEquals(CropResult.Refused(CropRefusal.UNCHECKED), step(0, people = null))
        vision.inside = null
        assertNull(step(1))
        assertEquals(CropResult.Refused(CropRefusal.UNCHECKED), step(2))
    }

    @Test
    fun aFaceFinderThatCannotLookSendsNothing() {
        face = null
        assertNull(step(0))
        assertEquals(CropResult.Refused(CropRefusal.UNCHECKED), step(1))
    }

    @Test
    fun someoneFoundInTheCutOrAFaceInThePictureMeansWaiting() {
        vision.inside = listOf(listOf(0f, 0f, 1f, 1f))
        assertNull(step(0))
        assertNull(step(1))
        vision.inside = emptyList()
        face = true
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON) { assertNull(step(2L + it)) }
        face = false
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(10L + it)) }
        assertTrue(step(20) is CropResult.Picture)
    }

    @Test
    fun aBoxTooSmallOrAPictureThatFailsSaysSo() {
        assertEquals(CropResult.Refused(CropRefusal.TOO_SMALL), step(0, box = listOf(0.5f, 0.5f, 0.52f, 0.52f)))
        encoded = null
        assertNull(step(1))
        assertEquals(CropResult.Refused(CropRefusal.FAILED), step(2))
    }

    @Test
    fun theCutKeepsAMarginOnEvenEdgesInsideTheFrame() {
        assertEquals(cut, ObjectCrop.region(box, 640, 480))
        assertEquals(PixelRegion(0, 0, 640, 480), ObjectCrop.region(listOf(0f, 0f, 1f, 1f), 640, 480))
        val odd = ObjectCrop.region(listOf(0.1f, 0.1f, 0.333f, 0.777f), 1281, 961)!!
        assertEquals(listOf(0, 0, 0, 0), listOf(odd.left, odd.top, odd.width, odd.height).map { it % 2 })
        assertNull(ObjectCrop.region(listOf(0f, 0f, Float.NaN, 1f), 640, 480))
        assertNull(ObjectCrop.region(listOf(0f, 0f, 1f), 640, 480))
    }

    @Test
    fun theCutIsAWholeNumberOfTheJpegsBlocksHoldingTheBoxInsideTheFrame() {
        val boxes = listOf(
            listOf(0f, 0f, 1f, 1f), listOf(0f, 0f, 0.2f, 0.2f), listOf(0.83f, 0.7f, 1f, 1f),
            listOf(0.1f, 0.1f, 0.333f, 0.777f),
        )
        for ((width, height) in listOf(640 to 480, 1281 to 961)) for (box in boxes) {
            val region = ObjectCrop.region(box, width, height)!!
            val what = "$box in $width×$height gave $region"
            assertEquals(what, listOf(0, 0, 0, 0),
                listOf(region.width % 16, region.height % 16, region.left % 2, region.top % 2))
            assertTrue(what, region.left >= 0 && region.top >= 0 &&
                region.left + region.width <= width && region.top + region.height <= height)
            // The box is in it, to within the odd pixel a frame of odd size leaves at its edge.
            assertTrue(what, region.left <= box[0] * width && region.left + region.width >= box[2] * width - 1 &&
                region.top <= box[1] * height && region.top + region.height >= box[3] * height - 1)
        }
    }

    @Test
    fun aPersonOnlyTouchingTheEdgeOfTheCutIsOutsideIt() {
        assertEquals(false, ObjectCrop.touches(listOf(0.8f, 0f, 1f, 1f), cut, 640, 480))
        assertEquals(true, ObjectCrop.touches(listOf(0.79f, 0f, 1f, 1f), cut, 640, 480))
        assertEquals(true, ObjectCrop.touches(listOf(0f, 0f, 1f, 1f), cut, 640, 480))
        assertEquals(false, ObjectCrop.touches(listOf(0f, 0f, 1f, 0.2f), cut, 640, 480))
        assertEquals(true, ObjectCrop.touches(listOf(0f, 0.4f, 0.21f, 0.6f), cut, 640, 480))
        assertEquals(true, ObjectCrop.touches(listOf(0.4f, 0f, 0.6f, 0.21f), cut, 640, 480))
    }

    @Test
    fun aTrackedHandInTheCutMeansWaitingAndThenMoreClearFrames() {
        hand = true
        repeat(3) { assertNull(step(it.toLong())) }
        hand = false
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(10L + it)) }
        assertTrue(step(20) is CropResult.Picture)
    }

    @Test
    fun aFrameWhoseHandsAreNotKnownDoesNotCount() {
        hand = null
        repeat(3) { assertNull(step(it.toLong())) }
        hand = false
        assertNull(step(10))
        assertTrue(step(11) is CropResult.Picture)
        assertEquals("nothing was cut until then", listOf(cut), cuts)
    }

    @Test
    fun aPersonOrHandWhereTheHiddenObjectWasStillCounts() {
        assertNull(step(0))
        assertNull(step(100, box = null, people = listOf(listOf(0.5f, 0.5f, 0.6f, 0.6f))))
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(200L + it)) }
        hand = true
        assertNull(step(300, box = null))
        hand = false
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(400L + it)) }
        assertTrue(step(500) is CropResult.Picture)
    }

    @Test
    fun aHandAloneWhereTheHiddenObjectWasAsksForMoreClearFrames() {
        assertNull(step(0))
        hand = true
        assertNull(step(100, box = null))
        hand = false
        repeat(CropRequest.CLEAR_FRAMES_AFTER_PERSON - 1) { assertNull(step(200L + it)) }
        assertTrue(step(300) is CropResult.Picture)
    }

    @Test
    fun aPersonBeforeTheObjectWasEverSeenCountsAnywhere() {
        assertNull(step(0, box = null, people = listOf(listOf(0.9f, 0.9f, 1f, 1f))))
        assertEquals(CropResult.Refused(CropRefusal.PERSON), step(5_001))
    }

    @Test
    fun aHandShowsWhereTheCameraSeesItAndNotBehindIt() {
        val lens = PinholeIntrinsics(600.0, 600.0, 320.0, 240.0, 640, 480)
        val camera = RigidPose(Vec3(1.0, 1.5, 0.0), Quat.IDENTITY)
        fun shows(x: Double, y: Double, z: Double) = ObjectCrop.handShows(Vec3(1.0 + x, 1.5 + y, z), camera, lens, cut)
        assertTrue("straight ahead", shows(0.0, 0.0, 0.5))
        assertFalse("well to the left", shows(-0.5, 0.0, 0.5))
        assertFalse("well above", shows(0.0, 0.45, 0.5))
        assertTrue("just below the picture, within reach of it", shows(0.0, -0.25, 0.5))
        assertFalse("behind the camera", shows(0.0, 0.0, -0.5))
        assertTrue("too close to tell", shows(0.0, 0.0, -0.1))
        assertTrue("unreadable", ObjectCrop.handShows(Vec3(Double.NaN, 0.0, 0.0), camera, lens, cut))
        // Turned right round, the camera sees what was behind it.
        val turned = RigidPose(Vec3(0.0, 0.0, 0.0), Quat.fromAxisAngle(Vec3.Y, Math.PI))
        assertTrue(ObjectCrop.handShows(Vec3(0.0, 0.0, -0.5), turned, lens, cut))
        assertFalse(ObjectCrop.handShows(Vec3(0.0, 0.0, 0.5), turned, lens, cut))
    }

    @Test
    fun aCloseHandOffTheAxisReachesFurtherInThanItsCentreAndRadius() {
        val lens = PinholeIntrinsics(600.0, 600.0, 320.0, 240.0, 640, 480)
        val camera = RigidPose(Vec3(0.0, 0.0, 0.0), Quat.IDENTITY)
        fun shows(at: Vec3, region: PixelRegion = cut) = ObjectCrop.handShows(at, camera, lens, region)
        // Its ball reaches column 504, inside the cut; its centre less a radius would stop at 524.
        assertTrue(shows(Vec3(0.265, 0.0, 0.25)))
        // Beside the face, a little behind the camera's plane, yet part of it shows at the right of the picture.
        assertTrue(shows(Vec3(0.19, -0.10, -0.02), PixelRegion(0, 0, 640, 480)))
        assertFalse("but not in this cut", shows(Vec3(0.19, -0.10, -0.02)))
        assertFalse("close below the face", shows(Vec3(0.0, -0.3, 0.1)))
    }
}
