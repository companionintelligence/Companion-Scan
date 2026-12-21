package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.Hand
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ControllerLegendTest {
    private val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.IDENTITY)

    @Test fun labelsStayBelowTheCorrectGripAndOutOfScanGeometry() {
        val grip = Vec3(0.0, 1.25, .4)
        val left = controllerLegend(head, grip, Hand.LEFT)
        val right = controllerLegend(head, grip, Hand.RIGHT)
        assertEquals(listOf("Y  Ask", "X  Start"), left.map { it.text })
        assertEquals(listOf("B  Stop", "A  Mark"), right.map { it.text })
        assertTrue(left.all { it.caption.x < grip.x })
        assertTrue(right.all { it.caption.x > grip.x })
        assertTrue((left + right).all { it.caption.y < grip.y && it.path.isEmpty() && it.fill == null })
        assertEquals(4, (left + right).map { it.id }.distinct().size)
    }

    @Test fun missingInvalidOrBehindHeadPositionsNeverShow() {
        for (grip in listOf(null, head.position, Vec3(.2, 1.2, -.4), Vec3(Double.NaN, 1.2, .45))) {
            assertTrue(controllerLegend(head, grip, Hand.LEFT).isEmpty())
        }
    }
}
