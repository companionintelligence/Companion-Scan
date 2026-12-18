package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SceneRayTest {
    private val floor = RoomPlane(-1, "Floor", listOf(
        Vec3(-3.0, 0.0, -3.0), Vec3(-3.0, 0.0, 3.0), Vec3(3.0, 0.0, 3.0), Vec3(3.0, 0.0, -3.0),
    ))
    private val wall = RoomPlane(-2, "Wall", listOf(
        Vec3(-3.0, 2.5, 1.0), Vec3(3.0, 2.5, 1.0), Vec3(3.0, -1.0, 1.0), Vec3(-3.0, -1.0, 1.0),
    ))
    private val anchor = SceneAnchor(1, "chair", .9f, true, Vec3(0.0, .4, 2.0), Quat.IDENTITY, Vec3(.25, .5, .15))
    private val k = PinholeIntrinsics(500.0, 500.0, 500.0, 250.0, 1000, 500)
    private val pose = RigidPose.IDENTITY
    private val snapshot = SceneSnapshot(1, 2, pose, pose, k, emptyList(), listOf(anchor))

    @Test fun floorClipsOnlyPenetratingGeometryAndWallBlocksBothPickingAndDisplay() {
        val bounded = anchor.bounded(listOf(floor))!!
        assertEquals(.0, bounded.center.y - bounded.halfSize.y, 1e-8)
        assertEquals(.9, bounded.center.y + bounded.halfSize.y, 1e-8)
        val cup = anchor.copy(center = Vec3(0.0, 1.1, 2.0), halfSize = Vec3(.1,.1,.1))
        assertEquals(1.1, cup.bounded(listOf(floor))!!.center.y, 1e-8)
        val visible = overlayMarks(snapshot, null, listOf(wall), Vec3.ZERO)
        assertEquals(wall.id, visible.single().id)
        val old = overlayMarks(snapshot, null, emptyList())
        assertNull(pickMark(pose, pose, old, listOf(wall)))
    }

    @Test fun onlyTheCurrentSelectionGetsTheSameClippedVolumeAsTheWireframe() {
        assertNull(overlayMarks(snapshot, null, emptyList()).single().fill)
        assertNull(overlayMarks(snapshot, floor.id, listOf(floor)).first { it.id == floor.id }.fill)
        val box = overlayMarks(snapshot, anchor.id, listOf(floor)).single { it.fill != null }.fill!!
        assertEquals(anchor.bounded(listOf(floor)), box)
        val editor = BoxEditor().apply { reset(2) }
        val turned = box.copy(rotation = Quat.fromAxisAngle(Vec3.Y, .27))
        assertTrue(editor.rename(turned, "Seat"))
        val mark = overlayMarks(null, anchor.id, listOf(floor), editor = editor).single { it.fill != null }
        assertEquals("Seat", mark.text)
        assertEquals(turned.rotation.y, mark.fill!!.rotation.y, 1e-6)
        assertEquals(mark.fill!!.wireframe(), mark.path)
        assertTrue(editor.delete(mark.fill!!))
        assertTrue(overlayMarks(snapshot, anchor.id, emptyList(), editor = editor).isEmpty())
        assertTrue(editor.undo())
        assertEquals("Seat", overlayMarks(snapshot, anchor.id, emptyList(), editor = editor).single().text)
    }

    @Test fun nearestBoxWinsAndTheFloatingTabCanBePinchedOutsideTheBox() {
        val near = anchor.copy(id = 2, center = Vec3(0.0, .4, .9))
        val marks = overlayMarks(snapshot.copy(anchors = listOf(anchor, near)), null, emptyList())
        assertEquals(2L, pickMark(pose, pose, marks, emptyList())!!.id)
        val tab = marks.last()
        val pinch = RigidPose(tab.caption - Vec3.Z * .85, Quat.IDENTITY)
        assertNull(tab.intersect(pinch.position, Vec3.Z))
        assertEquals(2L, pickMark(pinch, pose, marks, emptyList())!!.id)
        val miss = pinch.copy(position = pinch.position + Vec3.Y * .05)
        assertNull(pickMark(miss, pose, marks, emptyList()))
    }

    @Test fun elevatedBoxAndItsColliderUseRoomAxesOrStageWhenUnmapped() {
        val source = anchor.copy(center = Vec3(.35, 1.3, 2.0), rotation = Quat.fromAxisAngle(Vec3.Y, .47))
        val held = snapshot.copy(anchors = listOf(source))
        val room = Quat.fromAxisAngle(Vec3.Y, .31)
        val mappedFloor = floor.copy(corners = floor.corners.map { room.rotate(it) })
        val mappedWall = wall.copy(corners = wall.corners.map { room.rotate(it + Vec3.Z * 3.0) })
        fun checkAxes(planes: List<RoomPlane>, expected: Quat) {
            val box = overlayMarks(held, null, planes, Vec3.ZERO).first()
            assertEquals(source.id, box.id)
            assertEquals(.0, (box.center - source.center).length(), 1e-8)
            for ((a, b) in box.path.zipWithNext()) {
                val d = expected.inverse().rotate(a - b)
                assertEquals(1, listOf(d.x, d.y, d.z).count { kotlin.math.abs(it) > 1e-8 })
            }
            val z = expected.rotate(Vec3.Z)
            assertEquals(1 - source.halfSize.z, box.intersect(source.center - z, z)!!, 1e-8)
            val moved = held.copy(cameraPose = RigidPose(Vec3.X, Quat.fromAxisAngle(Vec3.X, .95)))
            assertEquals(box.path, overlayMarks(moved, box.id, planes, Vec3.X).first().path)
        }
        checkAxes(emptyList(), Quat.IDENTITY)
        checkAxes(listOf(mappedWall.copy(corners = mappedWall.corners.take(2))), Quat.IDENTITY)
        checkAxes(listOf(mappedFloor), room)
        checkAxes(listOf(floor, mappedWall), room)
        checkAxes(listOf(mappedWall.copy(corners = mappedWall.corners.reversed())), room)
    }

    @Test fun tiltedHeadDoesNotRotateTheTagHitArea() {
        val tab = overlayMarks(snapshot.copy(anchors = listOf(anchor.copy(estimated = false))), null, emptyList()).single()
        val tilt = Quat.fromAxisAngle(Vec3.Z, Math.PI / 2) * Quat.fromAxisAngle(Vec3.X, .35)
        val viewer = RigidPose(tab.caption - Vec3.Z * 1.5, tilt)
        val edge = RigidPose(viewer.position + Vec3.X * .10, Quat.IDENTITY)
        assertEquals(tab.id, pickMark(edge, viewer, listOf(tab), emptyList())?.id)
        assertNull(pickMark(edge.copy(position = viewer.position + Vec3.Y * .06), viewer, listOf(tab), emptyList()))
    }

    @Test fun tagsFaceTheEyeWithoutRollAndRemainReadableFromDirectlyAbove() {
        val tab = overlayMarks(snapshot.copy(anchors = listOf(anchor.copy(estimated = false))), null, emptyList()).single()
        val side = tab.captionRotation(tab.caption - Vec3.X + Vec3.Y)
        assertEquals(0.0, (side.rotate(Vec3.Z) - Vec3.X).length(), 1e-8)
        assertEquals(0.0, (side.rotate(Vec3.Y) - Vec3.Y).length(), 1e-8)
        val above = tab.caption + Vec3.Y
        val face = tab.captionRotation(above)
        assertEquals(.5, face.rotate(Vec3.Z).dot(-Vec3.Y), 1e-8)
        val ray = RigidPose(above, Quat.fromAxisAngle(Vec3.X, Math.PI / 2))
        assertEquals(tab.id, pickMark(ray, ray, listOf(tab), emptyList())?.id)
    }

    @Test fun noPanelClickThroughOrHeldPressOnReconnect() {
        val press = PressEdge()
        assertFalse(press.press(true, true))
        assertFalse(press.press(true, false))
        assertTrue(press.press(true, true))
        assertFalse(press.press(true, true))
        assertFalse(press.press(false, false))
        assertFalse(press.press(true, true))
        assertTrue(pose.nearPanel(RigidPose(Vec3.Z * .6, Quat.IDENTITY), .3, .26))
        assertFalse(pose.nearPanel(RigidPose(Vec3.X + Vec3.Z, Quat.IDENTITY), .3, .26))
    }

    @Test fun pitchedAndRolledCameraCannotTiltCuboidAndStalledInferenceKeepsOnlyFixedTabs() {
        val graph = SceneGraph().apply { begin(1) }
        val rotation = Quat.fromAxisAngle(Vec3.X, .25) * Quat.fromAxisAngle(Vec3.Z, .4)
        val offset = rotation.rotate(Vec3.X * .30)
        fun observe(x: Float, t: Long, position: Vec3, epoch: Int = 2) {
            graph.observe(1, t, epoch, RigidPose(position, rotation), pose, k,
                listOf(FrameTag("chair", .94f, listOf(x-.1f, .4f, x+.1f, .6f))))
        }
        observe(.5f, 1L, Vec3.ZERO)
        observe(.425f, 100_000_000L, offset)
        val stale = graph.snapshot(5_000_000_000L)!!
        assertTrue(stale.nodes.isEmpty())
        val point = stale.anchors.single()
        assertTrue(point.estimated)
        assertEquals(0.0, (point.rotation.rotate(Vec3.Y) - Vec3.Y).length(), 1e-9)
        observe(.425f, 6_000_000_000L, offset)
        assertEquals(point.id, graph.snapshot(6_000_000_000L)!!.anchors.single().id)
        observe(.425f, 7_000_000_000L, offset, 3)
        assertTrue(graph.snapshot(7_000_000_000L)!!.anchors.isEmpty())
    }

    private fun down(z: Double) = RigidPose(Vec3(0.0, 1.4, z), Quat.fromAxisAngle(Vec3.X, Math.PI / 2))
    private val planes = listOf(floor)

    @Test fun twoDistinctFloorHitsInOneEpochRequireReviewAndReflectZExactlyOnce() {
        val tool = SyncTool()
        tool.toggle(2, planes)
        tool.select(down(.75), 2, planes)
        tool.select(down(1.0), 2, planes)
        assertNull(tool.point)
        tool.select(down(2.0), 2, planes)
        assertTrue(tool.mark()!!.path.size > 5)
        val map = RoomCapture.begin(2, planes)!!.snapshotWithPoint(2, planes, tool.point) { null }!!
        assertNull(map.approve(false, 2, true))
        assertNull(map.approve(true, 2, false))
        assertNull(map.approve(true, 3, true))
        val payload = map.approve(true, 2, true)!!.document()["syncAnchor"]!!.jsonObject
        assertEquals(setOf("label", "epoch", "position", "forward"), payload.keys)
        assertEquals("Sync point", payload["label"]!!.jsonPrimitive.content)
        assertEquals(2, payload["epoch"]!!.jsonPrimitive.int)
        assertEquals(-.75, payload["position"]!!.jsonObject["z"]!!.jsonPrimitive.double, 1e-8)
        assertEquals(-1.0, payload["forward"]!!.jsonObject["z"]!!.jsonPrimitive.double, 1e-8)
        assertFalse(roomJson(planes).contains("syncAnchor"))
        tool.check(3, planes)
        assertNull(tool.mark())
        assertNull(tool.point)
    }

    @Test fun noFloorBehindWallOrOnDifferentMap() {
        val tool = SyncTool()
        tool.toggle(1, planes)
        val ray = RigidPose(Vec3(0.0, 1.4, 0.0), Quat.fromAxisAngle(Vec3.X, .6))
        assertNotNull(tool.hit(ray, planes))
        assertNull(tool.hit(ray, planes + wall))
        tool.select(ray, 1, planes)
        tool.select(down(.75), 1, listOf(floor.copy(id = -12)))
        assertNull(tool.point)
        assertFalse(tool.placing)
    }
}
