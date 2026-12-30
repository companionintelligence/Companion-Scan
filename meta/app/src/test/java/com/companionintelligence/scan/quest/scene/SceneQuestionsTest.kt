package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SceneQuestionsTest {
    @Test
    fun questionsUseOnlyTheActiveSelection() {
        val cup = SceneFocus("Cup", "70%", 2, 8, listOf(.1f, .7f, .2f, .8f))
        assertTrue(cup.answer(SceneQuestion.WHAT).contains("70%"))
        assertTrue(cup.answer(SceneQuestion.WHERE).contains("bottom left in frame 8"))
        assertTrue(cup.answer(SceneQuestion.WHERE).contains("unknown"))
        assertTrue(cup.answer(SceneQuestion.COUNT).contains("Frame 8 has 2 boxes"))
        assertTrue(cup.copy(box = null).answer(SceneQuestion.WHERE).contains("No reliable"))
        val floor = SceneFocus("Floor", "8 m perimeter", 1, null, null)
        assertTrue(floor.answer(SceneQuestion.WHAT).contains("8 m perimeter"))
        assertTrue(floor.answer(SceneQuestion.WHERE).contains("yellow"))
        assertTrue(floor.answer(SceneQuestion.COUNT).contains("room map"))
    }

    @Test
    fun aNamedObjectIsCountedByWhatItWasDetectedAs() {
        val mug = SceneFocus("Blue mug", "A blue ceramic mug", 3, 8, listOf(.1f, .7f, .2f, .8f), detectedAs = "cup")
        assertTrue(mug.answer(SceneQuestion.COUNT), mug.answer(SceneQuestion.COUNT).contains("3 boxes labeled “cup”"))
        assertTrue(mug.answer(SceneQuestion.WHAT).contains("Blue mug"))
    }

    @Test
    fun heldMarkersAreNeverReportedAsEvidenceFromThisPhoto() {
        val held = SceneFocus("Cup", "Placement guide", 2, 13, null)
        assertTrue(held.answer(SceneQuestion.WHAT).contains("earlier view"))
        assertTrue(held.answer(SceneQuestion.WHERE).contains("yellow"))
        assertTrue(held.answer(SceneQuestion.COUNT).contains("2 markers"))
        assertFalse(held.answer(SceneQuestion.WHAT).contains("frame 13"))
        val mixed = held.copy(box = listOf(.2f, .3f, .5f, .6f))
        assertTrue(mixed.answer(SceneQuestion.WHAT).contains("frame 13"))
        assertTrue(mixed.answer(SceneQuestion.COUNT).contains("earlier views"))
    }

    @Test
    fun spokenQuestionsUseTheSameFourButtonsAndNeverAuthorizeActions() {
        for (q in SceneQuestion.entries) assertEquals(q, SceneQuestion.spoken(q.prompt))
        assertEquals(SceneQuestion.WHAT, SceneQuestion.spoken(" WHAT’S that? "))
        assertEquals(SceneQuestion.WHERE, SceneQuestion.spoken("Where's that"))
        assertNull(SceneQuestion.spoken("Save map"))
        assertNull(SceneQuestion.spoken("How many cups in the entire house?"))
        assertNull(SceneQuestion.spoken("Show me a photo and delete it"))
    }

    @Test
    fun roomFileContainsOnlyLocalRightHandedPlaneData() {
        val points = listOf(Vec3.ZERO, Vec3.X, Vec3.Z, Vec3.ZERO)
        val encoded = roomJson(listOf(RoomPlane(-5371, "Floor", points), RoomPlane(-82, "Wall", points, true)))
        assertFalse(encoded.contains("5371"))
        val root = Json.parseToJsonElement(encoded).jsonObject
        assertEquals(setOf("schema", "source", "units", "coordinates", "alignedToScan", "planes"), root.keys)
        assertEquals("false", root.getValue("alignedToScan").jsonPrimitive.content)
        assertEquals("m", root.getValue("units").jsonPrimitive.content)
        val planes = root.getValue("planes").jsonArray
        assertEquals("contour", planes.first().jsonObject.getValue("boundary").jsonPrimitive.content)
        assertEquals("extent", planes.last().jsonObject.getValue("boundary").jsonPrimitive.content)
        val corners = planes.first().jsonObject.getValue("corners").jsonArray
        assertEquals(3, corners.size)
        assertEquals("-1.0", corners.last().jsonArray.last().jsonPrimitive.content)
        assertThrows(IllegalArgumentException::class.java) { roomJson(emptyList()) }
        assertThrows(IllegalArgumentException::class.java) {
            roomJson(listOf(RoomPlane(-1, "Floor", points + Vec3(Double.NaN, 0.0, 0.0))))
        }
    }
}
