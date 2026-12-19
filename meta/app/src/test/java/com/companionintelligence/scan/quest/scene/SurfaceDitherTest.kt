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
        val dots = vertices().chunked(6)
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
        for (label in listOf("Wall", "Door frame", "Window frame")) {
            batch.update(listOf(square.copy(label = label, corners = slanted)))
            assertTrue(batch.count > 0)
            for (p in vertices()) assertEquals(5.0, p.x + p.z, .00001)
            assertTrue(batch.colors().all { it == (0xff000000.toInt() or surfaceRgb(label)) })
        }
    }

    @Test fun solidDotsHaveConsistentWindingFullOpacityAndSparseCoverage() {
        batch.update(listOf(square))
        val locations = vertices()
        val normals = batch.normals()
        val indices = batch.indices()
        assertTrue(batch.count > 100)
        assertEquals(locations.size, batch.colors().size)
        assertTrue(batch.colors().all { (it ushr 24) == 255 })
        var area = 0.0
        for (i in indices.indices step 3) {
            val a = locations[indices[i]]
            val b = locations[indices[i + 1]]
            val c = locations[indices[i + 2]]
            val face = (b - a).cross(c - a)
            val offset = indices[i] * 3
            val n = Vec3(normals[offset].toDouble(), normals[offset + 1].toDouble(), normals[offset + 2].toDouble())
            assertEquals(1.0, n.length(), 1e-6)
            assertTrue(n.dot(face) > 0)
            area += .5 * face.length()
        }
        assertTrue(area / 16.0 in 0.005..0.016)
        for (dot in locations.chunked(6)) {
            assertEquals(.026, (dot[0] - dot[3]).length(), .00001)
            assertEquals(.02252, (dot[1] - dot[5]).length(), .00001)
        }
    }

    @Test fun measuredStructuralAliasesAreTintedButAnEstimatedRectangleNeverIs() {
        for (name in listOf("FLOOR", "ceiling", "WALL_FACE", "inner wall face", "Door", "WINDOW_FRAME")) {
            val measured = square.copy(label = name)
            batch.update(listOf(measured))
            assertTrue(batch.count > 0)
            assertTrue(batch.colors().all { (it and 0xffffff) == surfaceRgb(name) })
            batch.update(listOf(measured.copy(extentOnly = true)))
            assertEquals(0, batch.count)
        }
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
        assertTrue(one in 1..340)
        assertTrue(vertices().any { it.x < -300 && it.z < -300 })
        assertTrue(vertices().any { it.x > 300 && it.z > 300 })
        batch.update(List(96) { huge.copy(id = -1L - it) })
        assertEquals(one * 16, batch.count)
        val count = batch.count
        assertEquals(count * 18, batch.positions().size)
        assertEquals(count * 18, batch.normals().size)
        assertEquals(count * 6, batch.colors().size)
        val indices = batch.indices()
        assertEquals(count * 12, indices.size)
        assertTrue(indices.size < 65536)
        assertTrue(indices.all { it in 0 until count * 6 && it <= 32767 })
        for (i in indices.indices) assertEquals(i / 12, indices[i] / 6)
    }
}
