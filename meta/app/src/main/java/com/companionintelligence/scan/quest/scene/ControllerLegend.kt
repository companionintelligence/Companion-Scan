package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.Hand
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3

/**
 * Face-button legend for Settings > Controls. Grip poses differ across Touch
 * models, so captions follow the correct controller, below the wrist panel,
 * without pretending to locate a physical button from the aim transform.
 * These marks are display-only and never enter picking or capture.
 */
internal fun controllerLegend(head: RigidPose, grip: Vec3?, hand: Hand): List<OverlayMark> {
    if (grip == null || !grip.isFinite()) return emptyList()
    val toGrip = grip - head.position
    val distance = toGrip.length()
    if (distance !in .20..1.05 || toGrip.dot(head.rotation.rotate(Vec3.Z)) < .35 * distance)
        return emptyList()
    val direction = hand.of(-1.0, 1.0)
    val right = head.rotation.rotate(Vec3.X)
    val origin = grip + right * (direction * .052) - Vec3.Y * .050
    val first = hand.of("Y  Ask", "B  Stop")
    val second = hand.of("X  Start", "A  Mark")
    val id = hand.of(-2L, -4L)
    val color = hand.of(0x73F9D1, 0xFFCA71)
    return listOf(
        OverlayMark(id, first, emptyList(), origin, false, accent = color),
        OverlayMark(id - 1, second, emptyList(), origin - Vec3.Y * .039, false, accent = color),
    )
}
