package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.WalkMode
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WalkMapTest {
    private fun thing(id: Long, label: String = "book", confidence: Float = .9f, x: Double = .0) =
        SceneAnchor(id, label, confidence, true, Vec3(x, .0, 2.0), Quat.IDENTITY, Vec3(.2, .2, .2))

    private val floor = RoomPlane(34, "Floor", listOf(Vec3.ZERO, Vec3(2.0, 0.0, 0.0), Vec3(2.0, 0.0, 2.0)))
    private val tags = WalkMap(listOf(thing(1)), emptyMap(), emptyList(), 0)
    private val outline = WalkMap(emptyList(), emptyMap(), listOf(floor), 0)
    private val nothing = WalkMap(emptyList(), emptyMap(), emptyList(), 0)

    @Test fun everyEndOfAWalkKeepsItsMapWhenThereIsSomethingOnIt() {
        for (mode in listOf(WalkMode.LOCAL, WalkMode.HYBRID)) for (end in WalkEnd.entries) for (map in listOf(tags, outline)) {
            assertTrue("$mode $end", end.outcome(mode, map, false)!!.save)
        }
    }

    @Test fun aWalkThatEndsWithoutAMapSaysSo() {
        for (mode in listOf(WalkMode.LOCAL, WalkMode.HYBRID)) {
            for (end in listOf(WalkEnd.STOP, WalkEnd.PAUSED, WalkEnd.TRACKING)) {
                val outcome = end.outcome(mode, nothing, false)!!
                assertFalse("$mode $end", outcome.save)
                assertTrue("$mode $end", "No local map saved." in outcome.text)
            }
            // The walk goes on and nothing was lost.
            assertNull(WalkEnd.NEW_ORIGIN.outcome(mode, nothing, false))
        }
        for (end in WalkEnd.entries) for (map in listOf(tags, nothing)) assertNull(end.outcome(WalkMode.SERVER, map, true))
    }

    @Test fun aWalkThatFindsNothingAfterAResetDoesNotDenyTheMapFromBeforeIt() {
        for (end in listOf(WalkEnd.STOP, WalkEnd.PAUSED, WalkEnd.TRACKING)) {
            val outcome = end.outcome(WalkMode.LOCAL, nothing, true)!!
            assertFalse("$end", outcome.save)
            assertFalse("$end", "No local map saved" in outcome.text)
            assertTrue("$end", "The map from before the reset is kept." in outcome.text)
        }
    }

    @Test fun onlyAWrittenMapOfThisWalkCountsAsKeptFromBeforeAReset() {
        val maps = SplitMaps()
        maps.writing(WalkEnd.STOP)
        assertFalse(maps.any)
        maps.writing(WalkEnd.NEW_ORIGIN)
        assertTrue(maps.any)
        maps.written(WalkEnd.NEW_ORIGIN, saved = false, capturing = true)
        assertFalse("the file could not be written", maps.any)
        maps.writing(WalkEnd.NEW_ORIGIN)
        maps.written(WalkEnd.NEW_ORIGIN, saved = true, capturing = true)
        assertTrue(maps.any)
        maps.clear()
        assertFalse("a new walk, or the maps were deleted", maps.any)
        maps.written(WalkEnd.NEW_ORIGIN, saved = false, capturing = true)
        maps.writing(WalkEnd.NEW_ORIGIN)
        assertTrue("a failure from before the deletion takes nothing away", maps.any)
    }

    @Test fun aLateMessageOfAResetDoesNotReplaceWhatTheEndedWalkSaid() {
        val maps = SplitMaps().apply { writing(WalkEnd.NEW_ORIGIN) }
        assertTrue("the walk goes on", maps.written(WalkEnd.NEW_ORIGIN, saved = true, capturing = true))
        assertFalse("the walk has ended", maps.written(WalkEnd.NEW_ORIGIN, saved = true, capturing = false))
        assertTrue("a lost map is always reported", maps.written(WalkEnd.NEW_ORIGIN, saved = false, capturing = false))
        for (end in WalkEnd.entries - WalkEnd.NEW_ORIGIN) assertTrue("$end", maps.written(end, saved = true, capturing = false))
    }

    @Test fun aWalkThatAPauseEndedSaysWhatEndedIt() {
        assertEquals("The walk ended when Scan was paused. Saved 3 tags in local-maps/walk.glb",
            WalkEnd.PAUSED.says("Saved 3 tags in local-maps/walk.glb"))
        for (map in listOf(tags, nothing)) {
            assertTrue(WalkEnd.PAUSED.outcome(WalkMode.LOCAL, map, false)!!.text.startsWith("The walk ended when Scan was paused."))
        }
        assertEquals("Saved 3 tags", WalkEnd.STOP.says("Saved 3 tags"))
    }

    @Test fun aHandEditReplacesItsThingUnderEveryIdTheThingHad() {
        val editor = BoxEditor().apply { reset(0) }
        assertTrue(editor.rename(thing(1), "Atlas"))
        assertTrue(editor.delete(thing(2, "vase", x = 1.0)))
        val earlier = EarlierThings().apply {
            leave(0, thing(1), 10)
            leave(0, thing(2, "vase", x = 1.0), 10)
        }
        // Both were seen again later, at places the editor itself no longer takes for the edited ones.
        val live = listOf(thing(11, x = .2), thing(12, "vase", x = 1.2), thing(13, "plant"))
        val map = earlier.found(0, live, 14).map(editor, mapOf(1L to "mug", 13L to "fern"), true)
        assertEquals(listOf("Atlas", "plant"), map.boxes.map { it.label })
        assertEquals("mug", map.names[1L])
        assertEquals("fern", map.names[13L])
    }

    @Test fun aWeakerLaterLookNeitherReplacesNorAddsAThing() {
        val earlier = EarlierThings().apply { leave(0, thing(1), 10) }
        val weak = thing(11, confidence = .5f, x = .1)
        assertEquals(listOf(thing(1)), earlier.found(0, listOf(weak), 12).map(null, emptyMap(), true).boxes)
        assertTrue(EarlierThings().found(0, listOf(weak), 12).map(null, emptyMap(), true).boxes.isEmpty())
    }

    @Test fun twoThingsOfOneKindHalfAMetreApartStayTwo() {
        val earlier = EarlierThings().apply { leave(0, thing(1), 10) }
        fun books(x: Double) = earlier.found(0, listOf(thing(11, x = x)), 12).map(null, emptyMap(), true).boxes.size
        assertEquals(1, books(.39))
        assertEquals(2, books(.50))
    }
}
