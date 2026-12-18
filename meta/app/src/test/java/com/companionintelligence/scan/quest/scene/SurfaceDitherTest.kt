package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SurfaceDitherTest {
    private val batch = DitherGeometry()
    private fun p(x: Double, z: Double) = Vec3(x, 0.0, z)
    private val square = RoomPlane(-1, "Floor", listOf(p(-2.0,-2.0), p(2.0,-2.0), p(2.0,2.0), p(-2.0,2.0)))
    private fun vertices() = batch.positions().asList().chunked(3).map {
        Vec3(it[0].toDouble(), it[1].toDouble(), it[2].toDouble())
    }

    @Test fun measuredConcaveFloorClipsEveryCornerAndEvenASubDotNotch() {
        val contour = listOf(
            p(-2.0, -2.0), p(2.0, -2.0), p(2.0, .2), p(.3, .2), p(.3, 2.0),
            p(.007, 2.0), p(.007, -.2), p(.003, -.2), p(.003, 2.0), p(-2.0, 2.0),
        )
        batch.update(listOf(square.copy(corners = contour + contour.first())))
        assertTrue(batch.count > 100)
        val dots = vertices().chunked(4)
        assertTrue(dots.flatten().any { it.x > 1 && it.z < 0 })
        assertTrue(dots.flatten().any { it.x < -1 && it.z > 1 })
        for (dot in dots) {
            assertTrue(dot.all { it.y == 0.0 && it.x in -2.0..2.0 && it.z in -2.0..2.0 })
            assertFalse(dot.any { it.x > .3 && it.z > .2 })
            assertFalse(dot.maxOf { it.z } > -.2 && dot.minOf { it.x } < .007 && dot.maxOf { it.x } > .003)
        }
    }

    @Test fun gridStaysInStageAcrossWindingChangesRefreshAndSelectionOrder() {
        assertTrue(batch.update(listOf(square)))
        val before = vertices().toSet()
        assertFalse(batch.update(listOf(square.copy(corners = square.corners.toList()))))
        batch.update(listOf(square.copy(corners = square.corners.reversed())))
        assertEquals(before, vertices().toSet())
        val ceiling = square.copy(id = -2, label = "Ceiling", corners = square.corners.map { it + Vec3.Y * 3.7 })
        batch.update(listOf(ceiling, square))
        assertEquals(before, vertices().filter { it.y == 0.0 }.toSet())
        assertTrue(vertices().any { it.y > 3.69 })
        assertTrue(batch.update(emptyList()))
        assertEquals(0, batch.count)
        assertFalse(batch.update(emptyList()))
    }

    @Test fun dotsAreOnTheMeasuredSlantedPlaneAndUseTheSurfacePalette() {
        val slanted = square.corners.map { Vec3(it.x, it.z + 2.0, 5.0 - it.x) }
        val tiles = mutableSetOf<Float>()
        for (label in listOf("Wall", "Door frame", "Window frame")) {
            batch.update(listOf(square.copy(label = label, corners = slanted)))
            assertTrue(batch.count > 0)
            for (p in vertices()) assertEquals(5.0, p.x + p.z, .00001)
            tiles += batch.uvs().first()
            assertTrue(batch.uvs().all { it in 0f..1f })
        }
        assertEquals(3, tiles.size)
    }

    @Test fun rejectFallbacksUnrelatedLabelsAndInvalidGeometry() {
        val points = square.corners
        batch.update(listOf(
            square.copy(extentOnly = true), square.copy(id = 1), square.copy(label = "Desk"),
            square.copy(corners = points.take(2)), square.copy(corners = List(130) { points[it % 4] }),
            square.copy(corners = points + Vec3.Y), square.copy(corners = points + p(Double.NaN, .0)),
            square.copy(corners = List(3) { Vec3.ZERO }), square.copy(corners = points + p(1e8, .0)),
        ))
        assertEquals(0, batch.count)
    }

    @Test fun hugeRoomsStayWithinOneIndexedBatchAndCoverBothEnds() {
        val huge = square.copy(corners = square.corners.map { it * 200.0 })
        batch.update(listOf(huge))
        val one = batch.count
        assertTrue(one in 1..512)
        assertTrue(vertices().any { it.x < -300 && it.z < -300 })
        assertTrue(vertices().any { it.x > 300 && it.z > 300 })
        batch.update(List(96) { huge.copy(id = -1L - it) })
        assertEquals(one * 16, batch.count)
        val count = batch.count
        assertEquals(count * 12, batch.positions().size)
        assertEquals(count * 8, batch.uvs().size)
        val indices = batch.indices()
        assertEquals(count * 6, indices.size)
        assertTrue(indices.all { it in 0 until count * 4 && it <= 32767 })
        for (i in indices.indices) assertEquals(i / 6, indices[i] / 4)
    }
}
