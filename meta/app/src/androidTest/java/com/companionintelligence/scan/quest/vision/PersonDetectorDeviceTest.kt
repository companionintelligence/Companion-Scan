package com.companionintelligence.scan.quest.vision

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.companionintelligence.scan.quest.CUPS
import com.companionintelligence.scan.quest.bundledDetector
import com.companionintelligence.scan.quest.capture.ObjectCrop
import com.companionintelligence.scan.quest.capture.YuvFrame
import com.companionintelligence.scan.quest.patterns
import com.companionintelligence.scan.quest.photo
import com.companionintelligence.scan.quest.report
import com.companionintelligence.scan.quest.timed
import com.companionintelligence.scan.quest.yuvFrame
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The bundled detector, loaded on this device from the app's assets, and what a pinched picture relies on it for. */
@RunWith(AndroidJUnit4::class)
class PersonDetectorDeviceTest {
    private val detector = bundledDetector()

    @Before
    fun load() {
        timed("NanoDet load") { detector.load() }
        assertTrue("${detector.status}", detector.status is VisionStatus.Ready)
        assertTrue("the bundled model tags frames", detector.tagsFrames)
    }

    @After
    fun close() = detector.close()

    @Test
    fun noPersonOnBlankOrPatternedFrames() {
        for ((name, pattern) in patterns(1280, 960)) {
            val frame = yuvFrame(pattern)
            assertEquals(name, emptyList<List<Float>>(), analyze(name, frame).people)
            assertEquals("$name, looked at by itself", emptyList<List<Float>>(), peopleIn(name, frame, whole(frame)))
        }
    }

    @Test
    fun theAstronautIsAPerson() {
        val frame = yuvFrame(photo("astronaut.png"))
        assertTrue("in the frame", !analyze("astronaut", frame).people.isNullOrEmpty())
        assertTrue("looked at by itself", !peopleIn("astronaut", frame, whole(frame)).isNullOrEmpty())
    }

    @Test
    fun theCoffeeHasACupAndNoPerson() {
        val frame = yuvFrame(photo("coffee.png"))
        val result = analyze("coffee", frame)
        val cup = result.tags.filter { it.label in CUPS }.maxByOrNull { it.confidence }
        assertNotNull("a cup-like tag among ${result.tags}", cup)
        assertEquals(emptyList<List<Float>>(), result.people)
        assertEquals(emptyList<List<Float>>(), peopleIn("coffee", frame, whole(frame)))
        val cut = requireNotNull(ObjectCrop.region(cup!!.bbox, frame.width, frame.height))
        assertEquals("in the cup's cut", emptyList<List<Float>>(), peopleIn("coffee cup", frame, cut))
    }

    private fun analyze(name: String, frame: YuvFrame): VisionResult {
        val result = requireNotNull(timed("analyze $name ${frame.width}×${frame.height}") { detector.analyze(frame) })
        val tags = result.tags.joinToString { "${it.label} %.2f".format(it.confidence) }.ifEmpty { "no tags" }
        report("  $tags; ${result.people?.size} person boxes")
        return result
    }

    private fun peopleIn(name: String, frame: YuvFrame, region: PixelRegion) =
        timed("peopleIn $name ${region.width}×${region.height}") { detector.peopleIn(frame, region) }

    private fun whole(frame: YuvFrame) = PixelRegion(0, 0, frame.width, frame.height)
}
