package com.companionintelligence.scan.quest.vision

import com.companionintelligence.scan.quest.capture.YuvFrame
import com.companionintelligence.scan.quest.capture.YuvPlane
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class NanoDetTest {
    @Test
    fun repeatedInputReusesStorageAndClearsPaddingAcrossOrientations() {
        val side = NanoDet.SIDE
        val storage = FloatArray(3 * side * side) { Float.NaN }
        val mean = floatArrayOf(103.53f, 116.28f, 123.675f)
        val std = floatArrayOf(57.375f, 57.12f, 58.395f)
        for ((w, h) in listOf(8 to 6, 6 to 8)) {
            // Padded luma rows and interleaved chroma test both levels of stride handling.
            fun plane(rows: Int, stride: Int, seed: Int) =
                YuvPlane(ByteArray(rows * (w + 2)) { (it * 13 + seed).toByte() }, w + 2, stride)
            val frame = YuvFrame(w, h, 0, 0, plane(h, 1, 13), plane(h / 2, 2, 23), plane(h / 2, 2, 161))
            val grid = NanoDet.Grid(w, h)
            val rgb = yuvToPlanarRgb(frame, grid.w, grid.h)
            val expected = FloatArray(storage.size) { i ->
                val c = i / (side * side)
                val y = i / side % side - grid.y
                val x = i % side - grid.x
                // The model's planes are blue, green, red; the statistics are listed in that order.
                val v = if (x in 0 until grid.w && y in 0 until grid.h) rgb[((2 - c) * grid.h + y) * grid.w + x] else 0f
                (v * 255f - mean[c]) / std[c]
            }
            assertSame(storage, NanoDet.input(frame, storage))
            assertArrayEquals(expected, storage, 0f)
        }
    }

    // Zero logits give a uniform distribution, hence a known 3.5-stride distance to each edge.
    private val layers = buildMap<Int, FloatArray> {
        for (side in listOf(52, 26, 13)) {
            for (channels in listOf(80, 32)) {
                val size = side * side * channels
                put(size, FloatArray(size))
            }
        }
    }

    private fun score(x: Int, y: Int, category: Int, value: Float, side: Int = 52) {
        layers.getValue(side * side * 80)[(y * side + x) * 80 + category] = value
    }

    @Test
    fun removesLetterboxingAndMapsBoxesToTheSourcePhoto() {
        score(25, 25, 56, 0.9f)
        score(20, 0, 39, 0.8f) // Entirely in the padding.
        val tag = NanoDet.decode(NanoDet.Grid(1280, 640), layers).single()
        assertEquals("chair", tag.label)
        assertEquals(0.9f, tag.confidence, 0f)
        val expected = listOf(175.5f / 416, 71.5f / 208, 231.5f / 416, 127.5f / 208)
        expected.indices.forEach { assertEquals(expected[it], tag.bbox[it], 0.00001f) }
    }

    @Test
    fun suppressionKeepsTheBestOverlappingBoxPerClassAndSeparateObjects() {
        score(20, 20, 56, 0.6f)
        score(21, 20, 56, 0.95f)
        score(21, 21, 39, 0.8f)
        score(43, 43, 56, 0.7f)
        val tags = NanoDet.decode(NanoDet.Grid(416, 416), layers)
        assertEquals(listOf("chair", "bottle", "chair"), tags.map { it.label })
        assertEquals(listOf(0.95f, 0.8f, 0.7f), tags.map { it.confidence })
    }

    @Test
    fun nearIdenticalClippedRegionsKeepJustTheStrongerClass() {
        score(50, 24, 15, .8f)
        score(51, 24, 16, .9f)
        assertEquals(listOf("dog"), NanoDet.decode(NanoDet.Grid(416, 416), layers).map { it.label })
    }

    @Test
    fun ignoresPeopleEvenWithARunnerUpAndSkipsInvalidScoresAndBoxes() {
        score(5, 5, 0, 0.98f)
        score(5, 5, 56, 0.8f)
        score(20, 20, 56, 0.38f)
        score(30, 30, 39, Float.NaN)
        score(40, 40, 39, 1.1f)
        score(9, 9, 39, 0.9f, side = 13)
        layers.getValue(13 * 13 * 32)[(9 * 13 + 9) * 32] = Float.NaN
        assertTrue(NanoDet.decode(NanoDet.Grid(416, 416), layers).isEmpty())
    }

    @Test
    fun combinesScalesClipsEdgesAndKeepsOnlyEightStrongestObjects() {
        score(0, 0, 56, 1f, side = 13)
        score(25, 25, 39, 0.99f, side = 26)
        repeat(8) { score(3 + it * 6, 24, 41, 0.9f - it * 0.05f) }
        val tags = NanoDet.decode(NanoDet.Grid(416, 416), layers)
        assertEquals(8, tags.size)
        assertEquals(listOf(0f, 0f), tags.first().bbox.take(2))
        assertEquals(listOf(1f, 1f), tags[1].bbox.takeLast(2))
        assertEquals(0.65f, tags.last().confidence, 0.00001f)
    }

    @Test
    fun peopleAreFoundAtALowScoreBehindAnotherClassAndWithABoxThatCannotBeRead() {
        score(25, 25, 56, 0.9f) // A chair...
        score(25, 25, 0, 0.3f) // ...that may be a person too.
        score(10, 10, 0, 0.2f) // Below the person threshold.
        score(40, 40, 0, Float.NaN) // No probability: it cannot clear anyone.
        score(5, 5, 0, 0.5f, side = 13)
        layers.getValue(13 * 13 * 32)[(5 * 13 + 5) * 32] = Float.NaN
        val people = NanoDet.people(NanoDet.Grid(416, 416), layers)
        assertEquals(3, people.size)
        val expected = listOf(175.5f / 416, 175.5f / 416, 231.5f / 416, 231.5f / 416)
        expected.indices.forEach { assertEquals(expected[it], people[0][it], 0.00001f) }
        assertEquals(listOf(0f, 0f, 1f, 1f), people.last())
        // The labels are as before: no person is tagged.
        assertEquals(listOf("chair"), NanoDet.decode(NanoDet.Grid(416, 416), layers).map { it.label })
    }

    @Test
    fun aRegionOfTheFrameIsReadOnItsOwn() {
        // 8x4 with a dark left half and a light right half.
        val frame = YuvFrame(8, 4, 0, 0,
            YuvPlane(ByteArray(32) { (if (it % 8 < 4) 16 else 200).toByte() }, 8, 1),
            YuvPlane(ByteArray(8) { 128.toByte() }, 4, 1),
            YuvPlane(ByteArray(8) { 128.toByte() }, 4, 1))
        val right = NanoDet.input(frame, region = PixelRegion(4, 0, 4, 4))
        val light = (200f - 103.53f) / 57.375f
        assertTrue(right.take(NanoDet.SIDE * NanoDet.SIDE).all { kotlin.math.abs(it - light) < 1e-3f })
    }

    @Test
    fun aRegionIsReadFromItsOwnRowsAsWellAsItsColumns() {
        // 8x8 with a different shade in each quarter; only the bottom right one is read.
        val frame = YuvFrame(8, 8, 0, 0,
            YuvPlane(ByteArray(64) { i -> (16 + 50 * (i % 8 / 4) + 100 * (i / 8 / 4)).toByte() }, 8, 1),
            YuvPlane(ByteArray(16) { 128.toByte() }, 4, 1),
            YuvPlane(ByteArray(16) { 128.toByte() }, 4, 1))
        val quarter = NanoDet.input(frame, region = PixelRegion(4, 4, 4, 4))
        val bottomRight = (166f - 103.53f) / 57.375f
        assertTrue(quarter.take(NanoDet.SIDE * NanoDet.SIDE).all { kotlin.math.abs(it - bottomRight) < 1e-3f })
    }

    @Test
    fun tooManyPeopleToListCountsAsSomeoneAnywhere() {
        for (y in 0 until 5) for (x in 0 until 52) score(x, y, 0, 0.5f)
        score(10, 45, 0, 0.5f)
        assertEquals(listOf(listOf(0f, 0f, 1f, 1f)), NanoDet.people(NanoDet.Grid(416, 416), layers))
    }

    @Test
    fun rejectsInvalidTagsBeforeUpload() {
        val tag = FrameTag("chair", 0.8f, listOf(0f, 0f, 1f, 1f))
        assertThrows(IllegalArgumentException::class.java) { tag.copy(label = " ") }
        assertThrows(IllegalArgumentException::class.java) { tag.copy(confidence = Float.NaN) }
        assertThrows(IllegalArgumentException::class.java) { tag.copy(confidence = 1.5f) }
        for (bad in listOf(listOf(0f), listOf(0f, 0f, 0f, 1f), listOf(0f, 1f, 1f, 0f),
            listOf(-1f, 0f, 1f, 1f), listOf(0f, 0f, 1f, Float.NaN))) {
            assertThrows(IllegalArgumentException::class.java) { tag.copy(bbox = bad) }
        }
    }
}
