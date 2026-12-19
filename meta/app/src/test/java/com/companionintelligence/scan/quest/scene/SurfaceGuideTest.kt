package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test

class SurfaceGuideTest {
    private fun floor(vararg xy: Pair<Int, Int>) =
        RoomPlane(-1, "Floor", xy.map { (x, z) -> Vec3(x.toDouble(), 0.0, z.toDouble()) })

    private fun wall(a: Vec3, b: Vec3) =
        RoomPlane(-2, "Wall", listOf(a, b, b + Vec3.Y * 3.0, a + Vec3.Y * 3.0))

    private val room = floor(8 to 4, 12 to 4, 12 to 10, 8 to 10)
    private val walls = room.corners.indices.map { i -> wall(room.corners[i], room.corners[(i + 1) % 4]) }
    private val recess = floor(0 to 0, 6 to 0, 6 to 1, 1 to 1, 1 to 6, 0 to 6)

    @Test fun mappedLabelsUseShortCodesAndRgbWithoutAlpha() {
        val cases = listOf(
            Triple("Floor", "F", 0x5AE4BE), Triple("Ceiling", "C", 0xBCABFF),
            Triple("Door", "D", 0xFFB17B), Triple("Door frame", "D", 0xFFB17B),
            Triple("Window", "Wn", 0x61DEED), Triple("WINDOW_FRAME", "Wn", 0x61DEED),
            Triple("Plane", "P", 0xC1D6E5),
        )
        for ((name, code, rgb) in cases) {
            val guide = surfaceGuide(room.copy(label = name), emptyList())!!
            assertEquals(name, rgb, surfaceRgb(name))
            assertEquals(name, code, guide.code)
            assertEquals(Vec3(10.0, 0.0, 7.0), guide.position)
        }
        assertEquals(0x72C6FF, surfaceRgb("Wall"))
    }

    @Test fun roomDirectionsFollowOutwardNormalsRegardlessOfWindingOrOrigin() {
        for ((i, wall) in walls.withIndex()) {
            val code = listOf("S", "E", "N", "W")[i]
            val guide = surfaceGuide(wall, listOf(room))!!
            assertEquals(code, guide.code)
            val closed = wall.corners.reversed() + wall.corners.last()
            val reversed = room.copy(corners = room.corners.reversed())
            assertEquals(guide, surfaceGuide(wall.copy(corners = closed), listOf(reversed)))
            assertEquals(code, surfaceGuide(wall, walls)!!.code)
        }
    }

    @Test fun suppliedRoomHeadingCanBeRotatedAndTilted() {
        val heading = Vec3(3.0, 1.0, 0.0)
        for ((i, wall) in walls.withIndex()) {
            val expected = listOf("E", "N", "W", "S")[i]
            assertEquals(expected, surfaceGuide(wall, listOf(room), heading)!!.code)
        }
        val rotate = Quat.fromAxisAngle(Vec3.Y, 1.42)
        val rotated = room.copy(corners = room.corners.map(rotate::rotate))
        val northWall = wall(rotated.corners[2], rotated.corners[3])
        assertEquals("N", surfaceGuide(northWall, listOf(rotated), rotate.rotate(Vec3.Z))!!.code)
    }

    @Test fun neutralWallWhenNoReliableSideOrLocalAxis() {
        val wall = walls[2]
        for (north in listOf(Vec3.ZERO, Vec3.Y, Vec3(Double.NaN, 0.0, 0.0))) {
            assertEquals("Wa", surfaceGuide(wall, listOf(room), north)!!.code)
        }
        assertEquals("Wa", surfaceGuide(wall, emptyList())!!.code)
        assertEquals("Wa", surfaceGuide(wall, listOf(wall))!!.code)
    }

    @Test fun recessWallsUseAdjacentFloorEvenWhenBoundsSuggestTheOpposite() {
        val insideN = wall(recess.corners[2], recess.corners[3])
        val insideE = wall(recess.corners[3], recess.corners[4])
        for (floor in listOf(recess, recess.copy(corners = recess.corners.reversed()))) {
            assertEquals("N", surfaceGuide(insideN, listOf(floor))!!.code)
            assertEquals("E", surfaceGuide(insideE, listOf(floor))!!.code)
        }
    }

    @Test fun markerIsInsideAnLShapedFloorCeilingAndVerticalWall() {
        val closed = recess.corners + recess.corners.first()
        val vertical = closed.map { Vec3(it.x, it.z, 2.0) }
        val ceiling = closed.map { it + Vec3.Y * 3.0 }
        for ((points, name, axis) in listOf(
            Triple(closed, "Floor", Vec3.Y), Triple(ceiling, "Ceiling", Vec3.Y), Triple(vertical, "Wall", Vec3.Z),
        )) {
            val p = RoomPlane(-1, name, points)
            val at = surfaceGuide(p, emptyList())!!.position
            assertEquals(1.0, intersection(points, at + axis, -axis)!!, 1e-8)
            assertEquals(at, surfaceGuide(p.copy(corners = points.reversed()), emptyList())!!.position)
        }
    }

    @Test fun centreLineMayTouchAConcaveStepOnATiltedSurface() {
        val stepped = floor(0 to 0, 6 to 0, 6 to 6, 4 to 6, 4 to 3, 2 to 3, 2 to 6, 0 to 6)
        val tilt = Quat.fromAxisAngle(Vec3.X, .42)
        val normal = tilt.rotate(Vec3.Y)
        val p = stepped.copy(corners = stepped.corners.map(tilt::rotate))
        val at = surfaceGuide(p, emptyList())!!.position
        assertEquals(1.0, intersection(p.corners, at + normal, -normal)!!, 1e-8)
        val reversed = surfaceGuide(p.copy(corners = p.corners.reversed()), emptyList())!!.position
        assertTrue((at - reversed).length() < 1e-7)
    }

    @Test fun equalWidthArmsStayOnTheSameSideAfterContourReordering() {
        val u = floor(0 to 0, 6 to 0, 6 to 6, 4 to 6, 4 to 1, 2 to 1, 2 to 6, 0 to 6)
        val expected = Vec3(1.0, 0.0, 3.0)
        for (i in u.corners.indices) {
            val points = u.corners.drop(i) + u.corners.take(i)
            for (order in listOf(points, points.reversed())) {
                assertEquals(expected, surfaceGuide(u.copy(corners = order), emptyList())!!.position)
            }
        }
    }

    @Test fun malformedPlanesDoNotProduceFloatingTags() {
        for (points in listOf(
            emptyList(), listOf(Vec3.ZERO, Vec3.X, Vec3.X * 2.0), List(130) { Vec3.ZERO },
            room.corners + Vec3(Double.NaN, 0.0, 0.0), room.corners + Vec3.Y,
        )) assertNull(surfaceGuide(room.copy(corners = points), emptyList()))
    }
}
