package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test

class ViewQuestionTest {
    private val cup = SceneAnchor(4, "cup", .9f, true, Vec3.Z, Quat.IDENTITY, Vec3(.04,.06,.04))
    private val book = cup.copy(id = 5, center = Vec3.X, label = "book")
    private val look = "What am I looking at?"

    @Test fun focusIsCurrentAndAmbiguityDoesNotBecomeAFind() {
        fun ask(tags: List<SceneAnchor>, planes: List<RoomPlane> = emptyList(), prompt: String = look) =
            viewQuestion(prompt, RigidPose.IDENTITY, 5, tags, planes) { error("unexpected hand read") }
        assertEquals("cup", ask(listOf(book, cup))?.find)
        assertEquals("book", ask(listOf(book, cup), prompt = "What have I selected?")?.find)
        assertNull(ask(listOf(cup, book.copy(center = cup.center)))?.find)
        assertNull(ask(listOf(cup.copy(estimated = false)))?.find)
        assertNull(ask(listOf(cup.copy(label = "my private keychain")))?.find)
        assertNull(ask(listOf(cup), prompt = "Count the cups"))
        val wall = RoomPlane(34, "Wall", listOf(Vec3(-1.0,-1.0,.5), Vec3(-1.0,1.0,.5),
            Vec3(1.0,1.0,.5), Vec3(1.0,-1.0,.5)))
        assertNull(ask(listOf(cup), listOf(wall))?.find)
    }

    @Test fun nearbyDoesNotProveAGripAndTrackingLossRetiresTheAnswer() {
        fun ask(eye: RigidPose?, vararg points: Vec3) =
            viewQuestion("What am I holding?", eye, null, listOf(cup,book), emptyList()) { points.toList() }!!
        val hint = ask(RigidPose.IDENTITY, Vec3.Z)
        assertEquals("cup", hint.find)
        assertTrue(hint.text.contains("can’t verify"))
        assertNull(ask(RigidPose.IDENTITY, Vec3.ZERO).find)
        assertNull(ask(RigidPose.IDENTITY, Vec3.X, Vec3.Z).find)
        assertFalse(ask(null, Vec3.Z).answered)
    }
}
