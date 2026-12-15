package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test

class RoomPlaneTest {
    private val wall = listOf(
        Vec3(0.0, 0.0, 2.0), Vec3(3.0, 0.0, 2.0), Vec3(3.0, 1.0, 2.0),
        Vec3(1.0, 1.0, 2.0), Vec3(1.0, 3.0, 2.0), Vec3(0.0, 3.0, 2.0),
    )

    @Test fun selectsActualBoundaryEvenForClosedOrConcavePlanes() {
        val path = wall + wall.first()
        assertEquals(2.0, intersection(path, Vec3(0.4, 2.0, 0.0), Vec3.Z)!!, 1e-8)
        assertNull(intersection(path, Vec3(2.0, 2.0, 0.0), Vec3.Z))
        val floor = wall.map { Vec3(it.x, 0.0, it.y) }
        assertEquals(1.6, intersection(floor, Vec3(2.0, 1.6, 0.4), -Vec3.Y)!!, 1e-8)
    }

    @Test fun rejectsInvalidAndOffRaySurfaces() {
        val eye = Vec3(0.5, 0.5, 0.0)
        assertNull(intersection(wall, eye, -Vec3.Z))
        assertNull(intersection(wall, eye, Vec3.X))
        assertNull(intersection(wall, eye, Vec3(Double.NaN, 0.0, 1.0)))
        assertNull(intersection(List(4) { Vec3.X }, eye, Vec3.Z))
    }
}
