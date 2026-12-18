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
    fun noisyRoomIsBoundedAndASecondTrackDoesNotStealTheFirstSelection() {
        repeat(60) { i ->
            val tags = (1..8).map { box(.5f, "candidate ${i / 2}-$it") }
            val snap = frame(i * 100_000_000L, tags)!!
            assertTrue(snap.anchors.size <= SceneGraph.MAX_ANCHORS)
            assertEquals(snap.anchors.size, snap.anchors.map { it.id }.distinct().size)
            if (i % 2 == 1) assertTrue(snap.anchors.map { it.id }.containsAll(snap.nodes.map { it.id }))
        }
    }
}
