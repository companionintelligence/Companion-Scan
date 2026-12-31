package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag
import kotlin.math.atan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SceneGraphTest {
    private val scene = SceneGraph().apply { begin(1) }
    private val k = PinholeIntrinsics(500.0, 500.0, 500.0, 250.0, 1000, 500)

    private fun box(center: Float, label: String = "chair") =
        FrameTag(label, 0.91f, listOf(center - .1f, .4f, center + .1f, .6f))

    private fun frame(
        time: Long,
        tags: List<FrameTag> = listOf(box(.5f)),
        epoch: Int = 0,
        head: RigidPose = RigidPose.IDENTITY,
        lens: RigidPose = RigidPose.IDENTITY,
        intrinsics: PinholeIntrinsics = k,
        generation: Int = 1,
    ): SceneSnapshot? {
        scene.observe(generation, time, epoch, head, lens, intrinsics, tags)
        return scene.snapshot(time)
    }

    private fun near(expected: Vec3, actual: Vec3) = assertEquals(0.0, (expected - actual).length(), 1e-6)

    @Test
    fun calibratedLensAndHeadComposeBeforeProjectingInSpatialAxes() {
        val head = RigidPose(Vec3(1.0, 2.0, 3.0), Quat.fromAxisAngle(Vec3.Y, Math.PI / 2))
        val lens = RigidPose(Vec3(-.05, 0.0, .1), Quat.fromAxisAngle(Vec3.Z, Math.PI / 2))
        val snap = frame(100, head = head, lens = lens, intrinsics = k.copy(cx = 400.0, cy = 200.0))!!
        val node = snap.nodes.single()
        assertEquals(head, snap.headPose)
        near(Vec3(1.1, 2.0, 3.05), snap.cameraPose.position)
        val expected = Vec3(1.0, .2, -.1)
        near(expected * (1.0 / expected.length()), node.centerRay)
        for (ray in node.cornerRays) assertEquals(1.0, ray.length(), 1e-9)
        assertEquals(node.id, snap.hitTest(expected)?.id)
        assertNull(snap.hitTest(-expected))
        assertNull(snap.hitTest(Vec3.ZERO))
        assertNull(snap.hitTest(Vec3(Double.NaN, 0.0, 1.0)))
    }

    @Test
    fun projectedCornersHaveConstantDisplayDepthAndClockwiseImageOrder() {
        val snap = frame(1)!!
        val node = snap.nodes.single()
        val corners = node.projectToPlane(snap.cameraPose, 1.5)
        assertEquals(4, corners.size)
        near(Vec3(-.3, .15, 1.5), corners[0])
        near(Vec3(.3, .15, 1.5), corners[1])
        near(Vec3(.3, -.15, 1.5), corners[2])
        near(Vec3(-.3, -.15, 1.5), corners[3])
        for (point in corners) assertEquals(node.id, snap.hitTest(point)?.id)
        assertNull(snap.hitTest(Vec3(.301, 0.0, 1.5)))
        assertNull(snap.hitTest(Vec3(0.0, -.151, 1.5)))
        for (invalid in listOf(0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertTrue(node.projectToPlane(snap.cameraPose, invalid).isEmpty())
        }
        val reversed = RigidPose(Vec3.ZERO, Quat.fromAxisAngle(Vec3.Y, Math.PI))
        assertTrue(node.projectToPlane(reversed, 1.5).isEmpty())
    }

    @Test
    fun oneToOneTracksSurviveOrderChangesBriefMissesAndRotation() {
        val a = frame(1, listOf(box(.5f), box(.8f)))!!.nodes
        val b = frame(2, listOf(box(.78f), box(.5f)))!!.nodes
        assertEquals(a.map { it.id }.reversed(), b.map { it.id })
        assertTrue(frame(3, emptyList())!!.nodes.isEmpty())
        val rotated = RigidPose(Vec3.ZERO, Quat.fromAxisAngle(Vec3.Y, atan(.4)))
        val c = frame(4, listOf(box(.3f), box(.31f)), head = rotated)!!.nodes
        assertEquals(a.first().id, c.first().id)
        assertNotEquals(c.first().id, c.last().id)
        val d = frame(5, listOf(box(.3f, "book")), head = rotated)!!.nodes.single()
        assertNotEquals(c.first().id, d.id)
    }

    @Test
    fun newEpochLargeTranslationAndLongGapsRetireIdsAndOutOfOrderWorkIsIgnored() {
        val a = frame(50)!!.nodes.single()
        val b = frame(100, epoch = 1)!!.nodes.single()
        assertNotEquals(a.id, b.id)
        frame(99, emptyList(), epoch = 1)
        frame(101, epoch = 0)
        assertEquals(100L, scene.snapshot(102)!!.timestampNs)
        val moved = RigidPose(Vec3.X, Quat.IDENTITY)
        val c = frame(102, epoch = 1, head = moved)!!.nodes.single()
        assertNotEquals(b.id, c.id)
        assertNull(scene.snapshot(101))
        assertNull(scene.snapshot(1_300_000_000L))
        val d = frame(3_000_000_000L, epoch = 1, head = moved)!!.nodes.single()
        assertNotEquals(c.id, d.id)
    }

    @Test
    fun historyIsBoundedByCountAndCadenceAndOnlyRetainedAcrossOrdinaryStop() {
        repeat(50) { frame(it * 500_000_000L) }
        val history = scene.history()
        assertEquals((24 downTo 5).map { it * 1_000_000_000L }, history.map { it.timestampNs })
        scene.stop()
        assertNull(frame(25_000_000_000L))
        assertEquals(history, scene.history())
        scene.begin(2)
        assertTrue(scene.history().isEmpty())
        assertNull(frame(26_000_000_000L, generation = 1))
        val next = frame(27_000_000_000L, generation = 2)!!
        assertNotEquals(history.first().nodes.first().id, next.nodes.first().id)
        scene.clear()
        assertNull(frame(28_000_000_000L, generation = 2))
        assertTrue(scene.history().isEmpty())
    }

    @Test
    fun unreadableGeometryAndMutationsCannotPoisonSnapshots() {
        assertNull(frame(1, intrinsics = k.copy(fx = Double.NaN)))
        assertNull(frame(2, intrinsics = k.copy(height = 0)))
        assertNull(frame(3, head = RigidPose(Vec3.ZERO, Quat(0.0, 0.0, 0.0, 0.0))))
        val source = mutableListOf(.1f, .2f, .3f, .4f)
        val snap = frame(4, listOf(FrameTag("book", .7f, source)))!!
        source.clear()
        assertEquals(4, snap.nodes.single().bbox.size)
        assertThrows(UnsupportedOperationException::class.java) { (snap.nodes as MutableList<SceneNode>).clear() }
        assertThrows(UnsupportedOperationException::class.java) { (scene.history() as MutableList<SceneSnapshot>).clear() }
        assertEquals(1, scene.history().size)
    }

    @Test
    fun repeatedBearingsBecomeGuidesAcrossMissesWithoutChangingThePhotoEvidence() {
        val first = frame(1)!!
        assertTrue(first.anchors.isEmpty())
        val guide = frame(300_000_000L)!!.anchors.single()
        assertEquals(first.nodes.single().id, guide.id)
        assertTrue(!guide.estimated)
        near(Vec3(0.0, 0.0, 1.5), guide.center)
        val missed = frame(850_000_000L, emptyList())!!
        assertTrue(missed.nodes.isEmpty())
        assertNull(missed.hitTest(Vec3.Z))
        assertEquals(guide, missed.anchors.single())
        assertTrue(scene.history().single().anchors.isEmpty())
        val jitter = frame(900_000_000L, listOf(box(.51f)))!!.anchors.single()
        assertTrue((jitter.center - guide.center).length() in .0001..0.01)
        assertThrows(UnsupportedOperationException::class.java) { (missed.anchors as MutableList<SceneAnchor>).clear() }
    }

    @Test
    fun distinctCameraPositionsEstimateACentreAndKeepItWhenLookingAwayAndReturning() {
        val first = frame(1)!!.nodes.single()
        val moved = RigidPose(Vec3.X * .30, Quat.IDENTITY)
        val anchor = frame(300_000_000L, listOf(box(.425f)), head = moved)!!.anchors.single()
        assertTrue(anchor.estimated)
        near(Vec3(0.0, 0.0, 2.0), anchor.center)
        val away = RigidPose(Vec3.X * 1.25, Quat.fromAxisAngle(Vec3.Y, Math.PI))
        repeat(9) {
            val blank = frame((it + 1) * 1_000_000_000L, emptyList(), head = away)!!
            assertEquals(anchor, blank.anchors.single())
            assertTrue(blank.nodes.isEmpty())
        }
        val next = frame(10_000_000_000L, listOf(box(.25f)), head = RigidPose(Vec3.X, Quat.IDENTITY))!!
        assertEquals(first.id, next.anchors.single().id)
        assertEquals(first.id, next.nodes.single().id)
        near(anchor.center, next.anchors.single().center)
        assertEquals(anchor.rotation, next.anchors.single().rotation)
    }

    @Test
    fun divergentOrParallelRaysCannotInventARangeAndTrackingLossClearsAllMarkers() {
        frame(1)
        val moved = RigidPose(Vec3.X * .20, Quat.IDENTITY)
        val guide = frame(2, listOf(box(.55f)), head = moved)!!.anchors.single()
        assertTrue(!guide.estimated)
        assertTrue(!frame(3, head = moved)!!.anchors.single().estimated)
        assertNull(scene.snapshot(2_000_000_000L))
        val resumed = frame(2_000_000_001L)!!
        assertTrue(resumed.anchors.isEmpty())
        assertNotEquals(guide.id, resumed.nodes.single().id)
        assertTrue(frame(2_000_000_002L)!!.anchors.isNotEmpty())
        assertTrue(frame(2_000_000_003L, epoch = 1)!!.anchors.isEmpty())
        assertTrue(frame(2_000_000_004L, epoch = 1)!!.anchors.isNotEmpty())
        scene.stop()
        assertNull(scene.snapshot(2_000_000_005L))
    }

    @Test
    fun aBriefMapGapRechecksFixedTagsOnlyInTheOriginalRoom() {
        val floor = RoomPlane(-1, "Floor", listOf(
            Vec3(-3.0, -1.0, -1.0), Vec3(-3.0, -1.0, 4.0),
            Vec3(3.0, -1.0, 4.0), Vec3(3.0, -1.0, -1.0),
        ))
        val room = listOf(floor)
        scene.room(0, room, null)
        frame(1, listOf(box(.5f, "book")))
        val old = frame(300_000_000L, listOf(box(.425f, "book")),
            head = RigidPose(Vec3.X * .30, Quat.IDENTITY))!!.anchors.single()
        assertTrue(old.estimated)
        scene.room(0, emptyList(), null)
        assertNull(scene.snapshot(300_000_001L))
        assertTrue(frame(600_000_000L, emptyList())!!.anchors.isEmpty())
        scene.room(0, listOf(floor.copy(id = -2)), null)
        assertTrue(frame(900_000_000L, emptyList())!!.anchors.isEmpty())
        scene.room(0, emptyList(), null)
        scene.room(0, room, null)
        assertNull(scene.snapshot(1_000_000_000L))
        val back = frame(1_300_000_000L, emptyList())!!
        assertEquals(old.id, back.anchors.single().id)
        assertTrue(back.liveLabels(null).isEmpty())
        assertEquals(1, scene.fitCounts().restored)
        scene.room(0, emptyList(), null)
        scene.room(0, room, null)
        assertTrue(frame(9_000_000_000L, emptyList())!!.anchors.isEmpty())
    }

    @Test
    fun noParkedTagsSurviveATrackingChangeOrAnUpdatedOccluder() {
        val wall = RoomPlane(-1, "Wall", listOf(
            Vec3(-3.0, -1.0, 3.0), Vec3(3.0, -1.0, 3.0),
            Vec3(3.0, 1.0, 3.0), Vec3(-3.0, 1.0, 3.0),
        ))
        repeat(2) { epoch ->
            scene.begin(1)
            scene.room(0, listOf(wall), null)
            frame(1)
            assertTrue(frame(2, listOf(box(.425f)), head = RigidPose(Vec3.X * .30, Quat.IDENTITY))!!
                .anchors.single().estimated)
            scene.room(0, emptyList(), null)
            val updated = if (epoch != 0) wall else wall.copy(corners = wall.corners.map { it - Vec3.Z * 2.0 })
            scene.room(epoch, listOf(updated), null)
            assertTrue(frame(3, emptyList(), epoch)!!.anchors.isEmpty())
            assertEquals(0, scene.fitCounts().restored)
        }
    }

    private val doorway = listOf(
        RoomPlane(-1, "Floor", listOf(
            Vec3(-3.0, -1.6, -1.0), Vec3(-3.0, -1.6, 4.0),
            Vec3(3.0, -1.6, 4.0), Vec3(3.0, -1.6, -1.0),
        )),
        RoomPlane(-2, "Door frame", listOf(
            Vec3(-.5, -1.6, -1.0), Vec3(.5, -1.6, -1.0),
            Vec3(.5, .5, -1.0), Vec3(-.5, .5, -1.0),
        )),
    )

    private fun facingDoorway(mesh: RoomMesh? = null): SceneAnchor {
        scene.begin(1)
        scene.room(0, doorway, mesh)
        frame(1, listOf(box(.5f, "book")))
        return frame(300_000_000L, listOf(box(.425f, "book")),
            head = RigidPose(Vec3.X * .30, Quat.IDENTITY))!!.anchors.single().also { assertTrue(it.estimated) }
    }

    @Test
    fun sixSecondThresholdCrossingHoldsEstimatesWithoutReplayingPhotosOrChangingIds() {
        val held = facingDoorway()
        // Also create a bearing guide. Only the triangulated box should cross the gap.
        repeat(2) { frame(500_000_000L + it, listOf(box(.8f, "plant"))) }
        assertEquals(2, scene.snapshot(600_000_000L)!!.anchors.size)
        val history = scene.history()
        for ((i, distance) in listOf(.119, .140, .038).withIndex()) {
            val eye = Vec3(.1, .0, -1.0 - distance)
            scene.room(0, emptyList(), null, eye)
            val t = 700_000_000L + 3_000_000_000L * i
            val preview = frame(t, emptyList(), head = RigidPose(eye, Quat.IDENTITY))!!
            assertEquals(held, preview.anchors.single())
            assertTrue(preview.nodes.isEmpty() && preview.liveLabels(null).isEmpty())
            assertTrue(preview.doorwayPreview)
            assertEquals(held.wireframe(), overlayMarks(preview, null, emptyList(), eye).single().path)
        }
        assertEquals(history, scene.history())
        scene.room(0, doorway, null)
        assertEquals(held, scene.snapshot(7_000_000_000L)!!.anchors.single())
        val back = frame(7_100_000_000L, emptyList())!!
        assertTrue(!back.doorwayPreview)
        assertEquals(held.id, back.anchors.single().id)
        assertEquals(1, scene.fitCounts().restored)
    }

    @Test
    fun doorwayCannotBridgeAChangedMapTrackingLossDistanceOrIndefiniteAbsence() {
        val near = Vec3(0.0, 0.0, -1.14)
        for (exit in listOf(null, Vec3(.7, .0, -1.0), Vec3(.0, .0, -1.6), Vec3(.0, .9, -1.1))) {
            facingDoorway()
            scene.room(0, emptyList(), null, near)
            scene.room(0, emptyList(), null, exit)
            assertNull(scene.snapshot(600_000_000L))
            scene.room(0, doorway, null)
            assertTrue(frame(900_000_000L, emptyList())!!.anchors.isEmpty())
        }
        facingDoorway()
        scene.room(0, emptyList(), null, near)
        scene.room(0, doorway.map { it.copy(id = it.id - 10) }, null)
        assertNull(scene.snapshot(600_000_000L))
        assertTrue(frame(900_000_000L, emptyList())!!.anchors.isEmpty())
        facingDoorway()
        scene.room(0, emptyList(), null, near)
        scene.room(1, emptyList(), null, near)
        assertNull(scene.snapshot(600_000_000L))
        facingDoorway()
        scene.room(0, emptyList(), null, near)
        assertNull(scene.snapshot(10_000_000_000L))
        scene.room(0, doorway, null)
        assertTrue(frame(10_100_000_000L, emptyList())!!.anchors.isEmpty())
    }

    @Test
    fun aFullRoomStillShowsANewGuideAndReusesTheEarlierFixedMarkers() {
        val moved = RigidPose(Vec3.X * .30, Quat.IDENTITY)
        repeat(2) { n ->
            val labels = (0..5).map { "fixed-${6 * n + it}" }
            frame(1L + n * 2, labels.map { box(.5f, it) })
            frame(2L + n * 2, labels.map { box(.425f, it) }, head = moved)
        }
        val fixed = scene.snapshot(4)!!.anchors
        assertEquals(SceneGraph.MAX_ANCHORS, fixed.size)
        assertTrue(fixed.all { it.estimated })
        val turn = RigidPose(Vec3.ZERO, Quat.fromAxisAngle(Vec3.Y, Math.PI))
        val tag = listOf(box(.5f, "book"))
        val first = frame(100_000_000L, tag, head = turn)!!
        assertEquals(fixed, first.anchors) // A single hit still cannot displace a marker.
        val next = frame(450_000_000L, tag, head = turn)!!
        assertEquals(listOf("book"), next.liveLabels(null))
        assertEquals(SceneGraph.MAX_ANCHORS, next.anchors.size)
        val guide = next.anchors.single { !it.estimated }
        assertEquals(first.nodes.single().id, guide.id)
        assertTrue(frame(800_000_000L, emptyList(), head = turn)!!.anchors.contains(guide))
        // The camera turns back. An older estimate that temporarily lost its slot keeps its handle.
        val back = frame(6_000_000_000L, listOf(box(.5f, fixed.first().label)))!!
        assertEquals(fixed.map { it.id }, back.anchors.map { it.id })
        assertEquals(fixed.first().id, back.nodes.single().id)
    }

    @Test
    fun noisyRoomIsBoundedAndASecondTrackDoesNotStealTheFirstSelection() {
        repeat(60) { i ->
            val tags = (1..8).map { box(.5f, "candidate ${i / 2}-$it") }
            val snap = frame(i * 100_000_000L, tags)!!
            assertTrue(snap.anchors.size <= SceneGraph.MAX_ANCHORS)
            assertEquals(snap.anchors.size, snap.anchors.map { it.id }.distinct().size)
            if (i % 2 == 1) assertTrue(snap.anchors.map { it.id }.containsAll(snap.nodes.map { it.id }))
        }
    }

    private val floor = RoomPlane(-1, "Floor", listOf(
        Vec3(-3.0, -1.0, -1.0), Vec3(-3.0, -1.0, 4.0), Vec3(3.0, -1.0, 4.0), Vec3(3.0, -1.0, -1.0),
    ))

    /** Two looks from places 15 cm apart locate each label, [offset] metres to the right of a point 2 m ahead. */
    private fun locate(time: Long, vararg things: Pair<String, Double>, epoch: Int = 0) {
        fun look(at: Long, head: RigidPose, shift: Double) = frame(at,
            things.map { (label, offset) -> box((.5 + (offset - shift) / 4).toFloat(), label) }, epoch, head = head)!!
        look(time, RigidPose.IDENTITY, .0)
        val anchors = look(time + 1, RigidPose(Vec3.X * .15, Quat.IDENTITY), .15).anchors
        assertTrue(anchors.filter { a -> things.any { it.first == a.label } }.all { it.estimated })
    }

    private fun map(epoch: Int = 0, names: Map<Long, String> = emptyMap()) = scene.found(epoch).map(null, names, true)

    @Test
    fun aMapOfTheWalkHoldsEveryLocatedThingWhileTheOverlayShowsTheLastTwelve() {
        val labels = (1..20).map { "thing $it" }
        labels.chunked(5).forEachIndexed { i, five -> locate(1L + 10 * i, *five.map { it to .0 }.toTypedArray()) }
        assertEquals(SceneGraph.MAX_ANCHORS, scene.snapshot(40)!!.anchors.size)
        val map = map()
        assertEquals(labels, map.boxes.map { it.label }.sortedBy { it.substringAfter(' ').toInt() })
        val bytes = LocalMap.encode("walk", map.boxes, map.names, map.planes, map.epoch)
        assertEquals(20, Regex("\"objectType\":\"detection\"").findAll(String(bytes)).count())
    }

    @Test
    fun theThingsOfARoomStayOnTheMapAfterWalkingIntoAnotherOne() {
        scene.room(0, listOf(floor), null)
        locate(1, "book" to .0, "vase" to .8)
        scene.room(0, emptyList(), null)
        assertNull(scene.snapshot(3))
        assertEquals(setOf("book", "vase"), map().boxes.map { it.label }.toSet())
        // Losing the room is often the first sign of a pause. The outline read last still belongs to this map.
        assertEquals(listOf(floor), map().planes)
        val next = listOf(floor.copy(id = -2))
        scene.room(0, next, null)
        locate(6_000_000_000L, "plant" to .0)
        assertEquals(listOf("plant"), scene.snapshot(6_000_000_001L)!!.anchors.map { it.label })
        assertEquals(setOf("book", "vase", "plant"), map().boxes.map { it.label }.toSet())
        assertEquals(next, map().planes)
        assertTrue(scene.found(0).map(null, emptyMap(), roomAllowed = false).planes.isEmpty())
    }

    @Test
    fun aThingSeenAgainAfterItLostItsSlotIsOneThingAndTwoThatWereSeenTogetherStayTwo() {
        locate(1, "book" to .0, "book" to .32)
        val (left, right) = scene.snapshot(2)!!.anchors
        for (i in 0..1) locate(10L + 10 * i, *(1..6).map { "other ${6 * i + it}" to .0 }.toTypedArray())
        assertTrue(scene.snapshot(21)!!.anchors.none { it.label == "book" })
        assertEquals(2, map().boxes.count { it.label == "book" })
        // Another look finds the left one 10 cm further on, under a new id. The name it was given still applies.
        locate(30, "book" to -.1)
        val again = scene.snapshot(31)!!.anchors.single { it.label == "book" }
        assertTrue(again.id > right.id)
        val map = map(names = mapOf(left.id to "Atlas"))
        val books = map.boxes.filter { it.label == "book" }.sortedBy { it.center.x }
        assertEquals(listOf(again.id, right.id), books.map { it.id })
        near(again.center, books.first().center)
        assertEquals("Atlas", map.names[again.id])
        assertNull(map.names[right.id])
        assertEquals(14, map.boxes.size)
    }

    @Test
    fun aNewOriginStartsAnotherMapAndNoLateFrameBringsTheOldOneBack() {
        scene.room(0, listOf(floor), null)
        locate(1, "book" to .0)
        assertEquals(1, map().boxes.size)
        scene.room(1, emptyList(), null)
        frame(3, listOf(box(.5f, "book")))
        assertTrue(map(0).boxes.isEmpty() && map(1).boxes.isEmpty() && map(1).planes.isEmpty())
        locate(4, "vase" to .0, epoch = 1)
        assertEquals(listOf("vase"), map(1).boxes.map { it.label })
        scene.stop()
        assertTrue(map(1).boxes.isEmpty())
    }

    @Test
    fun aThingTheUpdatedRoomRefusesLeavesTheMapAndARestoredOneIsNotDoubled() {
        val wall = RoomPlane(-1, "Wall", listOf(
            Vec3(-3.0, -1.0, 3.0), Vec3(3.0, -1.0, 3.0), Vec3(3.0, 1.0, 3.0), Vec3(-3.0, 1.0, 3.0),
        ))
        for (moved in listOf(false, true)) {
            scene.begin(1)
            scene.room(0, listOf(wall), null)
            locate(1, "book" to .0)
            scene.room(0, emptyList(), null)
            assertEquals(1, map().boxes.size)
            scene.room(0, listOf(if (moved) wall.copy(corners = wall.corners.map { it - Vec3.Z * 2.0 }) else wall), null)
            frame(3, emptyList())
            assertEquals(if (moved) 0 else 1, scene.fitCounts().restored)
            assertEquals(if (moved) 0 else 1, map().boxes.size)
        }
    }
}
