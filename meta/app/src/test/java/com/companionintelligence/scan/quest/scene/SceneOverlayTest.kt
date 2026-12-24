package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.identify.ObjectCard
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SceneOverlayTest {
    private val rectangle = listOf(
        Vec3(-0.5, 0.25, 1.0), Vec3(0.5, 0.25, 1.0),
        Vec3(0.5, -0.25, 1.0), Vec3(-0.5, -0.25, 1.0),
    )
    private val wall = RoomPlane(-1L, "Wall", rectangle)
    private val camera = RigidPose(Vec3(2.0, 1.2, -1.0), Quat.fromAxisAngle(Vec3.Y, Math.PI / 2))
    private val node = SceneNode(
        1L, "chair", 0.8f, listOf(0.25f, 0.375f, 0.75f, 0.625f),
        camera.rotation.rotate(Vec3.Z), rectangle.map { camera.rotation.rotate(it * (1.0 / it.length())) },
    )
    private val snapshot = SceneSnapshot(
        10L, 0, RigidPose.IDENTITY, camera, PinholeIntrinsics(100.0, 100.0, 100.0, 100.0, 200, 200), listOf(node),
    )

    private val anchor = Bearing(camera.position, node.centerRay).resolve(node, camera, null)!!

    @Test fun aFailedCaptionDoesNotKillOtherTagsAndRetriesAfterABoundedPause() {
        val failed = mutableListOf<Int>()
        val recovered = mutableListOf<Int>()
        val guard = OverlayRecovery(2, { i, _ -> failed.add(i) }, { recovered.add(it) })
        val visible = mutableListOf<Int>()
        guard.draw(0, 100L) { error("native object lost") }
        guard.draw(1, 100L) { visible.add(1) }
        guard.draw(0, 399L) { visible.add(0) }
        assertEquals(listOf(1), visible)
        guard.draw(0, 400L) { error("still lost") }
        guard.draw(0, 999L) { visible.add(0) }
        assertEquals(listOf(0, 0), failed)
        assertTrue(recovered.isEmpty())
        guard.draw(0, 1000L) { visible.add(0) }
        guard.draw(0, 1001L) { visible.add(0) }
        assertEquals(listOf(1, 0, 0), visible)
        assertEquals(listOf(0), recovered)
    }

    @Test fun aNamedObjectIsCaptionedByItsNameAndOthersByTheirKind() {
        val named = overlayMarks(snapshot.copy(anchors = listOf(anchor)), null, emptyList(), names = mapOf(anchor.id to "Blue mug"))
        assertEquals("Blue mug", named.single().text)
        val other = overlayMarks(snapshot.copy(anchors = listOf(anchor)), null, emptyList(), names = mapOf(99L to "Blue mug"))
        assertTrue(other.single().text, other.single().text.endsWith("chair"))
    }

    @Test fun aCardStaysWhereItsObjectWasLastDrawnWhenTheTrackerLetsTheBoxGo() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), anchor.id, emptyList()).single()
        val card = ObjectCard(anchor.id, "Identifying…")
        val place = CardPlace()
        fun of(wanted: ObjectCard?, vararg marks: OverlayMark) =
            place.of(wanted, marks.toList(), camera.position, emptyList())
        assertNull("not drawn yet", of(card))
        assertEquals(box, of(card, box))
        assertEquals("the box is gone and the card stays", box, of(card))
        assertNull("another object's card has no place until it is drawn", of(card.copy(objectId = 99L)))
        assertNull("and the first one's is forgotten", of(card))
        of(card, box)
        assertNull(of(null, box))
        assertNull(of(card))
    }

    /** A wall across the plane [x]. The camera stands at x = 2 and looks towards +x, where the object is. */
    private fun wallAt(x: Double) = RoomPlane(-2L, "Wall", listOf(
        Vec3(x, 2.4, -2.0), Vec3(x, 2.4, 0.0), Vec3(x, 0.0, 0.0), Vec3(x, 0.0, -2.0),
    ))

    private val outside = Vec3(0.0, 1.2, -1.0)

    @Test fun aKeptCardDoesNotShowThroughTheWallsOfItsRoomOrOfTheRoomTheWearerIsIn() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), anchor.id, emptyList()).single()
        val card = ObjectCard(anchor.id, "Identifying…")
        val place = CardPlace()
        fun of(eye: Vec3, planes: List<RoomPlane>, vararg marks: OverlayMark) =
            place.of(card, marks.toList(), eye, planes)
        // The object's room has a wall behind the wearer. The next room's wall is beyond the object.
        val own = listOf(wallAt(1.0))
        assertEquals(box, of(camera.position, own, box))
        assertNull("outside every room there are no planes and no box", of(outside, emptyList()))
        assertEquals("back inside", box, of(camera.position, emptyList()))
        assertEquals("another room's walls are not in the way", box, of(camera.position, listOf(wallAt(6.0))))
        assertNull("but the object's own still are", of(outside, emptyList()))
        assertNull("as is a wall of the room the wearer is in", of(camera.position, listOf(wallAt(3.0))))
        assertEquals("a drawn box has passed the wall test already", box, of(outside, own, box))
    }

    @Test fun aNewCardForgetsTheWallsAndNoneShowsWhileTheHeadIsNotTracked() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), anchor.id, emptyList()).single()
        val card = ObjectCard(anchor.id, "Identifying…")
        val place = CardPlace()
        place.of(card, listOf(box), camera.position, listOf(wallAt(1.0)))
        place.of(null, emptyList(), camera.position, emptyList())
        place.of(card, listOf(box), outside, emptyList())
        assertEquals("the walls went with the card", box, place.of(card, emptyList(), outside, emptyList()))
        assertNull(place.of(card, listOf(box), outside, emptyList(), tracked = false))
        assertEquals("its place is kept meanwhile", box, place.of(card, emptyList(), outside, emptyList()))
    }

    @Test fun revealFollowsTracksAcrossSelectionAndShortTrackingGaps() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), null, emptyList()).single()
        val fresh = box.copy(id = 11L)
        val selected = box.copy(selected = true)
        val times = TagArrivals()
        times.update(1000, listOf(box))
        assertEquals(1000L, times.since(box))
        times.update(1100, listOf(fresh, box))
        assertEquals(1000L, times.since(box))
        assertEquals(1100L, times.since(fresh))
        times.update(1200, listOf(selected))
        assertNull(times.since(selected))
        times.update(1480, listOf(box, fresh))
        assertTrue(1480 - times.since(box)!! >= REVEAL_MS)
        assertEquals(1100L, times.since(fresh))
        times.update(2500, listOf(fresh))
        assertEquals(2500L, times.since(fresh))
        for ((start, end) in listOf(0L to 155L, 75L to 280L, 190L to REVEAL_MS)) {
            val values = (-10L..600L).map { reveal(it, start, end) }
            assertEquals(0f, values.first(), 0f)
            assertEquals(1f, values.last(), 0f)
            assertTrue(values.zipWithNext().all { (a, b) -> a <= b })
        }
    }

    @Test fun tagFloatsOffTheObjectButThePinAndTheVolumeStayFixed() {
        val held = snapshot.copy(anchors = listOf(anchor))
        val a = overlayMarks(held, null, emptyList(), camera.position).single()
        val b = overlayMarks(held, anchor.id, emptyList(), camera.position + Vec3.Z).single()
        assertEquals(a.path, b.path)
        assertEquals(a.pin, b.pin)
        assertEquals(anchor.center.y + anchor.halfSize.y, a.pin!!.y, 1e-6)
        assertTrue((a.caption - a.pin).length() > .12)
        assertTrue(TAG_WIDTH < TAG_HIT_WIDTH && TAG_HEIGHT < TAG_HIT_HEIGHT)
        assertEquals(TagCategory.FURNITURE.rgb, a.tag.accent)
        assertEquals(a.tag.category, b.tag.category)
        assertEquals(GOLD, b.tag.accent)
    }

    @Test fun reuseRoomLayoutUntilTheHeadingOrMapChangesAndReleaseItWhenHidden() {
        val layout = SurfaceLayout()
        val planes = listOf(wall, wall.copy(id = -2L, label = "Door frame"))
        val original = layout.marks(planes, null, Vec3.Z)
        assertTrue(original === layout.marks(planes.toList(), 2, Vec3.Z))
        assertFalse(original === layout.marks(planes, null, Vec3.X))
        assertEquals(-2L, layout.marks(planes, -2L, Vec3.X).first().id)
        assertEquals(planes, layout.visible)
        assertTrue(layout.marks(emptyList(), null, Vec3.Z).isEmpty())
        assertTrue(layout.visible.isEmpty())
    }

    @Test fun localHeadingChangesOnlyTheBadgeAndExpandsThePickedSurface() {
        val floor = RoomPlane(-2L, "Floor", listOf(
            Vec3(-1.0, -.25, -1.0), Vec3(1.0, -.25, -1.0), Vec3(1.0, -.25, 1.0), Vec3(-1.0, -.25, 1.0),
        ))
        val planes = listOf(wall, floor)
        val (a, f) = overlayMarks(null, null, planes)
        val b = overlayMarks(null, wall.id, planes, north = Vec3.X).first()
        assertEquals("F", f.tag.label)
        assertEquals("N", a.tag.label)
        assertEquals("W · Wall", b.tag.label)
        assertEquals(a.path, b.path)
        assertEquals(a.caption, b.caption)
        assertEquals(a.text, b.text)
        assertTrue(a.tag.compact)
        assertFalse(b.tag.compact)
    }

    @Test fun oneUnconfirmedPhotoNeverFlashesAndTheRoomStillRenders() {
        assertTrue(overlayMarks(snapshot, null, emptyList()).isEmpty())
        assertEquals(wall.id, overlayMarks(snapshot, node.id, listOf(wall)).single().id)
    }

    @Test fun boxStaysInStageWithTwelveEdgesAndOnlyThePickedBoxHighlights() {
        val held = snapshot.copy(cameraPose = RigidPose.IDENTITY, nodes = emptyList(), anchors = listOf(anchor))
        val (box, plane) = overlayMarks(held, 1L, listOf(wall))
        assertEquals("Guide · chair", box.text)
        assertTrue(box.selected)
        assertEquals(8, box.path.distinct().size)
        assertEquals(box.path.first(), box.path.last())
        val edges = box.path.zipWithNext()
        assertEquals(12, edges.map { setOf(it.first, it.second) }.distinct().size)
        for ((a, b) in edges) {
            val delta = camera.rotation.inverse().rotate(a - b)
            assertEquals(1, listOf(delta.x, delta.y, delta.z).count { kotlin.math.abs(it) > .001 })
        }
        assertTrue(camera.inverse().transformPoint(box.caption).y > .375)
        assertFalse(plane.selected)
        assertEquals(rectangle + rectangle.first(), plane.path)
        assertEquals("Wall", plane.text)
        assertEquals(1.0, plane.intersect(Vec3.ZERO, Vec3.Z)!!, 1e-8)
    }

    @Test fun gazeUsesAllSidesOfTheRotatedCuboidAndRejectsMisses() {
        val box = overlayMarks(snapshot.copy(anchors = listOf(anchor)), null, emptyList()).single()
        val front = camera.rotation.rotate(Vec3.Z)
        val right = camera.rotation.rotate(Vec3.X)
        assertEquals(1.5 - anchor.halfSize.z, box.intersect(camera.position, front)!!, 1e-8)
        assertEquals(2 - anchor.halfSize.x, box.intersect(box.center + right * 2.0, -right)!!, 1e-8)
        assertNull(box.intersect(camera.position, -front))
        assertNull(box.intersect(camera.position + right * 2.0, front))
        assertNull(box.intersect(camera.position, Vec3.ZERO))
    }

    @Test fun aSelectedSurfaceOutsideTheNormalBudgetStillRendersWhenTheCameraFrameExpires() {
        val planes = (1..20).map { wall.copy(id = -it.toLong()) }
        val result = overlayMarks(null, -20L, planes)
        assertEquals(16, result.size)
        assertEquals(-20L, result.single { it.selected }.id)
        assertEquals(16, result.map { it.id }.toSet().size)
        assertTrue(overlayMarks(null, 1L, emptyList()).isEmpty())
    }

    @Test fun invalidPathsDoNotReachTheRendererAndAnAlreadyClosedLoopClosesOnlyOnce() {
        val bad = anchor.copy(center = Vec3(Double.NaN, .0, .0))
        val missingCorner = wall.copy(corners = rectangle.take(2))
        val nonFinite = wall.copy(corners = rectangle + Vec3(Double.NaN, 0.0, 0.0))
        val closed = wall.copy(corners = rectangle + rectangle.first())
        val result = overlayMarks(snapshot.copy(anchors = listOf(bad)), null, listOf(missingCorner, nonFinite, closed))
        assertEquals(closed.corners, result.single().path)
    }
}
