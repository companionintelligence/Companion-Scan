package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.Hand
import com.companionintelligence.scan.quest.HandPanelFollower
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.*
import org.junit.Test

class SyncGuideTest {
    private val floor = RoomPlane(-1L, "Floor", listOf(
        Vec3(-2.0, 0.0, -2.0), Vec3(-2.0, 0.0, 2.0),
        Vec3(2.0, 0.0, 2.0), Vec3(2.0, 0.0, -2.0),
    ))
    private val room = listOf(floor)
    private val epoch = 11
    private val tool = SyncTool()
    private val walk = RoomOffer("https://example.org/", null to "test", epoch, room)
        .approve(epoch, room, true, false)!!

    private fun aim(z: Double) = RigidPose(Vec3(0.0, 1.3, z), Quat.fromAxisAngle(Vec3.X, Math.PI / 2))
    private fun press(z: Double) = tool.select(aim(z), epoch, room)
    private fun toggle() = tool.toggle(epoch, room, walk)
    private fun save(planes: List<RoomPlane>) = walk.finish(epoch, true, planes, tool.point, tool.active)
    private fun complete() {
        toggle()
        press(0.0)
        press(1.0)
        assertNotNull(tool.point)
    }

    @Test fun twoNumberedRingsAgreeWithInputAtTheDistanceBoundary() {
        assertNull(tool.cursor(aim(.2), room))
        toggle()
        assertEquals(1, tool.step)
        assertNull(tool.cursor(aim(-3.0), room))
        assertFalse(tool.ready)
        val first = tool.cursor(aim(0.0), room)!!
        assertTrue(first.text.contains("1"))
        assertTrue(first.text.contains("Ready"))
        assertEquals(0x4FD1B5, first.accent)
        assertTrue(tool.ready)
        press(0.0)
        assertEquals(2, tool.step)
        assertFalse(tool.ready)
        assertTrue(tool.mark()!!.text.contains("1"))
        assertNull(tool.marks!!.second)
        assertNull(tool.cursor(aim(.01), room))
        val short = tool.cursor(aim(.5999), room)!!
        assertFalse(tool.ready)
        assertNotEquals(first.accent, short.accent)
        assertTrue(tool.status!!.contains("59 cm"))
        press(.5999)
        assertNull(tool.point)
        assertEquals(2, tool.step)
        val ready = tool.cursor(aim(.6), room)!!
        assertTrue(tool.ready)
        assertEquals(first.accent, ready.accent)
        assertTrue(ready.text.contains("2"))
        assertTrue(tool.status!!.contains("60 cm"))
        assertNull(tool.cursor(null, room))
        assertFalse(tool.ready)
        press(.6)
        assertEquals(0, tool.step)
        assertEquals("Edit sync", tool.button)
        assertEquals(.6, tool.point!!.end!!.z, 1e-8)
        assertTrue(tool.mark()!!.text.contains("set"))
        assertEquals(tool.point!!.end, tool.marks!!.second)
        for ((a, b) in tool.mark()!!.path.zipWithNext()) assertTrue((a - b).length() > .0001)
        assertNull(tool.cursor(aim(1.0), room))
        assertEquals(setOf("label", "epoch", "position", "forward"), tool.point!!.document().keys)
    }

    @Test fun eitherPointingHandCanPlaceBothMarksWhileThePanelWristIsOutOfView() {
        val head = RigidPose(Vec3(0.0, 1.6, 0.0), Quat.fromAxisAngle(Vec3.X, .8))
        for (wrist in Hand.entries) {
            tool.clear()
            toggle()
            val follower = HandPanelFollower(.208)
            val hand = Vec3(wrist.of(.16, -.16), 1.1, .2)
            val panel = follower.update(0, .01, head, null, hand, recording = true, wrist = wrist, editing = true)!!
            val edge = PressEdge()
            for (angle in listOf(1.4, .7)) {
                val ray = RigidPose(hand, Quat.fromAxisAngle(Vec3.X, angle))
                assertFalse(ray.nearPanel(panel, .24, .208))
                assertNotNull(tool.cursor(ray, room))
                assertFalse(edge.press(true, false))
                if (edge.press(true, true)) tool.select(ray, epoch, room)
                assertFalse(edge.press(true, true))
            }
            assertNotNull(save(room).room!!.sync)
        }
    }

    @Test fun stopOrPauseKeepsOnlyCompletedMarksAndNeverSavesTheDraft() {
        toggle()
        press(0.0)
        assertNull(save(emptyList()).room!!.sync)
        assertEquals("Sync point incomplete", save(emptyList()).notice)
        tool.restart()
        assertEquals(1, tool.step)
        assertNull(tool.mark())
        press(-1.0)
        press(0.0)
        val original = tool.point!!
        toggle()
        assertEquals("Keep sync", tool.button)
        press(.3)
        assertEquals(original, save(emptyList()).room!!.sync)
        assertEquals(original, save(room).room!!.sync)
        toggle()
        assertEquals(original, tool.point)
        assertFalse(tool.placing)
        toggle()
        press(1.0)
        press(0.0)
        assertEquals(-1.0, save(room).room!!.sync!!.forward.z, 1e-8)
        tool.clear()
        assertNull(save(room).room!!.sync)
        assertNull(save(room).notice)
    }

    @Test fun leavingTheRoomSuspendsMarksAndEmptyFramesNeverAuthorizeReentry() {
        complete()
        val original = tool.point
        val other = room + floor.copy(id = -9, label = "Wall")
        fun observe(planes: List<RoomPlane>) =
            tool.observe(epoch, planes, walk.mismatch(epoch, planes) == null)
        observe(emptyList())
        assertEquals(original, save(emptyList()).room!!.sync)
        observe(other)
        assertTrue(tool.active)
        assertNull(tool.mark())
        assertNull(tool.point)
        assertNull(tool.marks)
        assertNull(save(other).room)
        observe(emptyList())
        assertNull(save(emptyList()).room!!.sync)
        observe(room)
        assertNotNull(tool.mark())
        assertEquals(original, save(room).room!!.sync)
        tool.observe(epoch + 1, emptyList(), false)
        observe(room)
        assertFalse(tool.active)
        assertNull(tool.point)
    }

    @Test fun liveFloorExtensionOrVerticalShiftCannotOfferInvalidMarks() {
        val larger = listOf(floor.copy(corners = floor.corners.map { it * 2.0 }))
        val raised = listOf(floor.copy(corners = floor.corners.map { it + Vec3.Y * .1 }))
        tool.toggle(epoch, larger, walk)
        assertNull(tool.cursor(aim(3.0), larger))
        tool.select(aim(3.0), epoch, larger)
        assertEquals(1, tool.step)
        assertNull(tool.cursor(aim(.2), raised))
        tool.select(aim(.2), epoch, larger)
        assertEquals(2, tool.step)
        assertNull(tool.cursor(aim(3.0), larger))
        tool.select(aim(3.0), epoch, larger)
        assertNull(tool.point)
        tool.select(aim(1.5), epoch, larger)
        assertNotNull(save(larger).room!!.sync)
    }

    @Test fun invalidatingADraftKeepsTheOriginalPair() {
        complete()
        val previous = tool.point
        toggle()
        press(-1.8)
        val smaller = listOf(floor.copy(corners = floor.corners.map { it.copy(z = it.z * .7) }))
        tool.observe(epoch, smaller, true)
        assertEquals(1, tool.step)
        assertEquals(previous, save(smaller).room!!.sync)
    }

    @Test fun floorChangesRecheckBothEndpointsAndDraftBeforeReentry() {
        complete()
        val smaller = listOf(floor.copy(corners = floor.corners.map { it.copy(z = it.z * .4) }))
        assertTrue(walk.mismatch(epoch, smaller) == null)
        assertNull(save(smaller).room!!.sync)
        assertTrue(save(smaller).notice!!.contains("Floor changed"))
        tool.observe(epoch, smaller, true)
        assertFalse(tool.active)
        toggle()
        press(1.0)
        tool.observe(epoch, room, false)
        assertFalse(tool.placing)
        assertNull(tool.cursor(aim(0.0), room))
        tool.observe(epoch, smaller, true)
        assertFalse(tool.active)
        assertNull(tool.mark())
    }
}
