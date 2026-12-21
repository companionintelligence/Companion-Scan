package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.PanelFixtures
import com.companionintelligence.scan.quest.PanelStatus
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.EpochTracker
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.upload.HttpsTestServer
import com.companionintelligence.scan.quest.upload.JoinedRoom
import com.companionintelligence.scan.quest.upload.KeyframeMeta
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

class RoomCaptureTest {
    @Test fun roomRecoveryOnlyRunsTheActionReviewedAndProtectsLateFloors() {
        for (shown in RoomRecovery.entries) {
            val offer = RoomOffer("https://server/", null to null, 7, emptyList(), shown)
            for (current in RoomRecovery.entries) {
                assertEquals(shown == current && shown != RoomRecovery.CHECK, offer.mayRequest(current, emptyList()))
            }
            assertFalse(offer.mayRequest(RoomRecovery.RELOAD, planes))
            assertNull(offer.approve(7, planes, true, false))
        }
        val ready = RoomOffer("https://server/", null to null, 7, planes, RoomRecovery.RELOAD)
        assertFalse(ready.mayRequest(RoomRecovery.RELOAD, emptyList()))
        assertTrue(ready.approve(7, planes, true, false) != null)
    }

    @Test fun lateRoomNeedsANewReviewAndTheSameDestinationAndEpoch() {
        val identity = "a" to "b"
        val waiting = RoomOffer("scan", identity, 7, emptyList(), RoomRecovery.CHECK)
        assertNull(waiting.refresh("other", identity, 7, planes, RoomRecovery.RELOAD) { null })
        assertNull(waiting.refresh("scan", null to null, 7, planes, RoomRecovery.RELOAD) { null })
        assertNull(waiting.refresh("scan", identity, 8, planes, RoomRecovery.RELOAD) { null })
        assertNull(waiting.refresh("scan", identity, 7, emptyList(), RoomRecovery.CHECK) { null })
        val review = waiting.refresh("scan", identity, 7, planes, RoomRecovery.RELOAD) { null }!!
        assertNotNull(review.snapshot)
        assertNull(waiting.approve(7, planes, true, false))
        assertNull(review.refresh("scan", identity, 7, planes, RoomRecovery.RELOAD) { null })
        assertNull(review.approve(7, planes, false, false))
        assertNotNull(review.approve(7, planes, true, false))
    }

    private val floor = listOf(Vec3.ZERO, Vec3.X * 4.0, Vec3(4.0, 0.0, 3.0), Vec3.Z * 3.0)
    private val ceiling = floor.map { it + Vec3.Y * 2.5 }
    private val planes = buildList {
        add(RoomPlane(-54321, "Floor", floor + floor.first()))
        add(RoomPlane(-2, "Ceiling", ceiling))
        for (i in floor.indices) {
            val j = (i + 1) % floor.size
            add(RoomPlane(-3L - i, "Wall", listOf(floor[i], floor[j], ceiling[j], ceiling[i])))
        }
        add(RoomPlane(-7, "Door frame", listOf(
            Vec3(1.0, 0.0, 3.0), Vec3(1.9, 0.0, 3.0), Vec3(1.9, 2.1, 3.0), Vec3(1.0, 2.1, 3.0),
        ), extentOnly = true))
        add(RoomPlane(-8, "Desk", floor))
    }
    private val head = RigidPose(Vec3(1.5, 1.6, 1.0), Quat.IDENTITY)
    private val camera = CoordinateConversions.keyframePose(head, RigidPose.IDENTITY)
    private val walk = RoomCapture.begin(7, planes)!!
    private val snapshot = walk.snapshot(7, planes)!!

    @Test
    fun reviewCountsOnlyAllowedOutlinesAndSeparatesBoundsFromCoverage() {
        assertEquals("Floor · 4 walls · ceiling · 1 opening", snapshot.summary.short)
        assertEquals("Floor · 4 walls · ceiling\n1 door · 0 windows", snapshot.summary.review)
        assertTrue(RoomSummary(planes.drop(1)).guidance.contains("Floor missing"))
        assertTrue(RoomSummary(planes.filter { it.label != "Ceiling" }).guidance.contains("Ceiling missing"))
        val bounds = RoomSummary(planes.map { it.copy(extentOnly = true) })
        assertTrue(bounds.short.startsWith("Floor bounds"))
        assertTrue(bounds.guidance.contains("wall outline"))
        assertFalse(bounds.review.contains("Desk"))
        assertNull(walk.mismatch(7, planes.asReversed()))
        assertTrue(walk.mismatch(8, planes)!!.contains("reset"))
        assertTrue(walk.mismatch(7, emptyList())!!.contains("lost"))
        assertTrue(walk.mismatch(7, planes.drop(1))!!.contains("changed"))
    }

    @Test
    fun anUnloadedRoomOrDifferentOriginCannotBeShared() {
        assertNull(RoomCapture.begin(7, emptyList()))
        assertNull(RoomCapture.begin(7, planes.filter { it.label == "Desk" }))
        assertNull(walk.snapshot(7, planes.map { it.copy(id = it.id - 100) }))
        assertNull(walk.snapshot(8, planes))
        assertNull(snapshot.approve(add = false, currentEpoch = 7, permitted = true))
        assertNull(snapshot.approve(add = true, currentEpoch = 8, permitted = true))
        assertNull(snapshot.approve(add = true, currentEpoch = 7, permitted = false))
    }

    @Test
    fun approvedMapAndCameraUseTheSameStageWithOneZReflection() {
        val room = snapshot.approve(true, 7, true)!!.document()
        assertEquals(JsonPrimitive(7), room["epoch"])
        assertEquals(JsonPrimitive(true), room["alignedToScan"])
        assertEquals(JsonPrimitive("local-stage-right-handed-y-up"), room["coordinates"])
        assertFalse(room.toString().contains("54321"))
        assertFalse(room.toString().contains("Desk"))
        val objects = room.getValue("planes").jsonArray
        assertEquals(7, objects.size)
        val corners = objects[0].jsonObject.getValue("corners").jsonArray
        assertEquals(4, corners.size)
        assertEquals("[4.0,0.0,-3.0]", corners[2].toString())
        assertEquals(JsonPrimitive("extent"), objects.last().jsonObject["boundary"])
        assertEquals(Vec3(1.5, 1.6, -1.0), camera.position)
        assertEquals(CoordinateConversions.mirrorZ(floor[2] - head.position),
            Vec3(4.0, 0.0, -3.0) - camera.position)
    }

    private fun send(
        epochs: List<Int> = listOf(7),
        approved: ApprovedRoom? = snapshot.approve(true, 7, true),
        response: String = ""","roomPlaneCount":7,"roomPlaneStatus":"saved" """,
        retry: Boolean = false,
        notice: String? = null,
        join: Boolean = false,
    ): Pair<KeyframeUploader.Status, JsonObject> {
        val https = HttpsTestServer()
        val uploader = KeyframeUploader(sleeper = {})
        try {
            val server = https.server
            server.enqueue(MockResponse().setBody("""{"sessionId":"room-test"}"""))
            for (index in epochs.indices) server.enqueue(MockResponse().setBody("""{"ok":true,"index":$index}"""))
            if (retry) server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setBody(
                """{"sessionId":"room-test","keyframeCount":${epochs.size},"finalizedAt":"2026-12-15T10:30:00.000Z"$response}""",
            ))
            val client = if (join) https.scanClient().scanAs("person@example.org") else https.scanClient()
            val destination = client.sentAs?.let {
                JoinedRoom.parse("""{"projectId":"place-1","areaId":"area-2","projectName":"Home","areaName":"Kitchen","sessionLabel":"Morning"}""", it)
            }
            assertTrue(uploader.start(client))
            val records = epochs.mapIndexed { index, epoch ->
                KeyframeMeta(index, 10.0 + index, 1797330600000L + index, camera, epoch,
                    PinholeIntrinsics(800.0, 800.0, 640.0, 480.0, 1280, 960), 1280, 960).toJson()
            }
            for (meta in records) assertTrue(uploader.offer(byteArrayOf(1)) { meta })
            uploader.finish(approved, notice, destination)
            // Android may deliver onPause immediately after Stop.
            uploader.finish()
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
            while (uploader.busy() && System.nanoTime() < deadline) Thread.sleep(10)
            val status = uploader.status()
            assertEquals(KeyframeUploader.State.FINISHED, status.state)
            assertTrue(status.finalized)
            assertEquals("/sessions", server.takeRequest().path)
            for (meta in records) {
                val frame = server.takeRequest().body.readUtf8()
                assertTrue(frame.contains(meta))
                assertFalse(frame.contains("corners"))
            }
            val request = server.takeRequest()
            assertEquals("/sessions/room-test/finalize", request.path)
            val body = request.body.readUtf8()
            if (retry) {
                assertEquals(body, server.takeRequest().body.readUtf8())
            }
            if (retry && approved?.sync == null && !join) {
                val fixture = File(requireNotNull(System.getProperty("questRoomFixture"))).readText()
                assertEquals(Json.parseToJsonElement(fixture), buildJsonObject {
                    put("meta", Json.parseToJsonElement(records.single()))
                    put("finalize", Json.parseToJsonElement(body))
                })
            }
            return status to Json.parseToJsonElement(body).jsonObject
        } finally {
            uploader.close()
            https.close()
        }
    }

    private val identity = "user@example.org" to null
    private val mark = SyncPoint(7, -54321, Vec3(1.0, 0.0, 1.0), Vec3.Z)

    @Test
    fun leavingTheMeasuredContourWarnsEvenWhenTheHeadsetStillReportsTheSameRoom() {
        val lShape = listOf(Vec3.ZERO, Vec3.X * 4.0, Vec3(4.0, 0.0, 1.0), Vec3(1.0, 0.0, 1.0),
            Vec3(1.0, 0.0, 3.0), Vec3.Z * 3.0)
        val mapped = listOf(planes.first().copy(corners = lShape))
        val walk = RoomOffer("https://server/", identity, 7, mapped).approve(7, mapped, true, false)!!
        val inside = Vec3(0.5, 1.5, 2.0)
        val outside = Vec3(2.0, 1.5, 2.0)
        assertNull(walk.guidance(7, mapped, inside))
        assertTrue(walk.guidance(7, mapped, outside)!!.contains("Outside"))
        assertTrue(walk.guidance(7, emptyList(), outside)!!.contains("Outside"))
        assertTrue(walk.guidance(8, mapped, inside)!!.contains("Tracking reset"))
        assertTrue(walk.guidance(7, emptyList(), inside)!!.contains("Map lost"))
        assertTrue(walk.guidance(7, mapped, null)!!.contains("tracking"))
        assertNull(walk.guidance(7, mapped, inside))
        assertEquals(1, walk.finish(7, true, emptyList(), null, false).room!!.count)
    }

    @Test
    fun beforeStartRequiresOneFloorAndBindsToTheReviewedServerAccountAndOrigin() {
        for (bad in listOf(emptyList(), planes.drop(1), planes + planes.first(), planes.map {
            if (it.label == "Floor") it.copy(corners = emptyList()) else it
        })) {
            val offer = RoomOffer("https://server/", identity, 7, bad) { error("no mesh without a floor") }
            assertNull(offer.snapshot)
            assertNull(offer.approve(7, planes, true, false))
        }
        val offer = RoomOffer("https://server/", identity, 7, planes)
        assertTrue(offer.matches("https://server/", identity))
        assertFalse(offer.matches("https://server/other/", identity))
        assertFalse(offer.matches("https://server/", "other@example.org" to null))
        assertFalse(RoomOffer("https://server/", null to "one", 7, planes).matches("https://server/", null to "two"))
        assertNull(offer.approve(8, planes, true, false))
        assertNull(offer.approve(7, emptyList(), true, false))
        assertNull(offer.approve(7, planes.drop(1), true, false))
        assertNull(offer.approve(7, planes, false, false))
        assertNull(offer.approve(7, planes, true, true))
    }

    @Test
    fun pauseAndRetryCarryTheSameReviewedRoomAndCompletedMarkWithSeparateMeshChoice() {
        val source = planes.toMutableList()
        val offer = RoomOffer("https://server/", identity, 7, source) {
            RoomMesh.freeze(vertices, triangle, RigidPose.IDENTITY)
        }
        val room = offer.approve(7, source, true, false)!!
        val mesh = offer.approve(7, source, true, true)!!
        source.clear()
        val save = room.finish(7, true, source, mark, false)
        assertNull(save.notice)
        assertFalse(save.room!!.hasMesh)
        assertTrue(mesh.finish(7, true, emptyList(), mark, false).room!!.hasMesh)
        val (status, request) = send(approved = save.room, retry = true,
            response = ""","roomPlaneCount":7,"roomPlaneStatus":"saved","syncPointStatus":"saved" """)
        assertEquals(mark.document(), request["room"]!!.jsonObject["syncAnchor"])
        assertEquals("7 room planes saved · Sync point saved", status.room!!.message)
    }

    @Test
    fun aTrackingBreakClosesOnlyTheReviewedSegmentBeforeTheNewOriginIsPublished() {
        var active: RoomWalk? = null
        val saved = mutableListOf<RoomWalk.Save>()
        lateinit var tracker: EpochTracker
        tracker = EpochTracker {
            active?.let { saved += it.finish(tracker.current(), true, planes, mark, false) }
            active = null
        }
        repeat(7) { tracker.bump(it * 1_000_000_000L) }
        active = RoomOffer("https://server/", identity, 7, planes).approve(7, planes, true, false)!!
        val prior = RigidPose.IDENTITY
        val next = RigidPose(Vec3(0.566, 0.0, 0.0), Quat.fromAxisAngle(Vec3.Y, Math.toRadians(61.17)))
        assertTrue(EpochTracker.isTrackingJump(prior, next, 11_111_111L))
        val at = 10_333_000_000L
        assertTrue(tracker.noteJump(at))
        assertFalse(tracker.noteJump(at + 11_111_111L))
        assertEquals(8, tracker.epochAt(at))
        val room = saved.single().room!!
        assertEquals(7, room.epoch)
        val (status, request) = send(epochs = listOf(tracker.epochAt(at - 1)), approved = room,
            response = ""","roomPlaneCount":7,"roomPlaneStatus":"saved","syncPointStatus":"saved" """)
        assertTrue(status.room!!.complete)
        assertEquals(mark.document(), request["room"]!!.jsonObject["syncAnchor"])
        tracker.bump(at + 1_000_000_000L)
        assertEquals(1, saved.size)
    }

    @Test
    fun joinedWalkRetriesSameFrozenMapMarkAndDestinationEvenIfAndroidAlsoPauses() {
        val withMesh = RoomOffer("https://server/", identity, 7, planes) {
            RoomMesh.freeze(vertices, triangle, RigidPose.IDENTITY)
        }.approve(7, planes, true, true)!!
        val approved = withMesh.finish(7, true, emptyList(), mark, false).room!!
        val response = ""","projectId":"place-1","areaId":"area-2","roomPlaneCount":7,"roomPlaneStatus":"saved","syncPointStatus":"saved","roomMeshStatus":"saved" """
        val (status, request) = send(approved = approved, retry = true, join = true, response = response)
        assertEquals(approved.document(), request["room"])
        assertEquals(JsonPrimitive("place-1"), request["projectId"])
        assertEquals(JsonPrimitive("area-2"), request["areaId"])
        assertEquals("7 room planes saved · Sync point saved · Mesh saved · Place confirmed", status.room!!.message)
        assertTrue(status.room!!.complete)
        val (changed, fallback) = send(epochs = listOf(7, 8), approved = approved, join = true,
            response = ""","projectId":"place-1","areaId":"area-2" """)
        assertFalse(fallback.containsKey("room"))
        assertEquals(JsonPrimitive("area-2"), fallback["areaId"])
        assertFalse(changed.room!!.complete)
        assertTrue(changed.room!!.message.contains("Tracking changed"))
    }

    @Test
    fun revokedOrResetWalkExplainsTheOmissionAndInvalidMarksCannotBlockThePlanes() {
        val room = RoomOffer("https://server/", identity, 7, planes).approve(7, planes, true, false)!!
        for (skipped in listOf(room.finish(8, true, emptyList(), mark, false),
            room.finish(7, false, planes, mark, false),
            room.finish(7, true, planes.drop(1), mark, false))) {
            assertNull(skipped.room)
            val (status, request) = send(approved = null, notice = skipped.notice)
            assertFalse(request.containsKey("room"))
            assertTrue(status.room!!.message.startsWith("Room skipped"))
        }
        for (point in listOf(null, mark.copy(epoch = 8), mark.copy(position = Vec3.Y), mark.copy(floorId = 1))) {
            val skipped = room.finish(7, true, planes, point, true)
            assertNull(skipped.room!!.sync)
            assertTrue(skipped.notice!!.contains("Sync point"))
        }
        assertNull(room.finish(7, true, planes, null, false).notice)
    }

    @Test
    fun editedBoxesFreezeAtStopReflectTheScanBasisAndNeedTheirOwnReceipt() {
        val item = SceneAnchor(61, "Table", 1f, true, Vec3(.4, .75, 2.0),
            Quat.fromAxisAngle(Vec3.Y, .5), Vec3(.6, .75, .35))
        val edited = mutableListOf(item)
        val approved = snapshot.approve(true, 7, true)!!.withBoxes(edited).withPoint(mark)!!
        edited.clear()
        val ok = ""","roomPlaneCount":7,"roomPlaneStatus":"saved","syncPointStatus":"saved" """
        val (saved, request) = send(approved = approved, response = ok + ""","roomBoxCount":1""")
        val boxes = request["room"]!!.jsonObject["boxes"]!!.jsonArray
        val box = boxes.single().jsonObject
        assertEquals(JsonPrimitive("quest-61"), box["id"])
        assertEquals(JsonPrimitive(7), box["epoch"])
        assertEquals("[0.4,0.75,-2.0]", box["center"].toString())
        assertEquals("[1.2,1.5,0.7]", box["size"].toString())
        assertEquals(-.5, box["yaw"].toString().toDouble(), .000001)
        assertTrue(saved.room!!.complete)
        assertTrue(saved.room!!.message.contains("1 box saved"))
        val (priorServer, _) = send(approved = approved, response = ok)
        assertFalse(priorServer.room!!.complete)
        assertTrue(priorServer.room!!.message.contains("Boxes unconfirmed"))
        assertFalse(snapshot.approve(true, 7, true)!!.document().containsKey("boxes"))
    }

    @Test
    fun onlyTheReceiptForAnActuallySubmittedPointCanConfirmASyncSave() {
        val approved = snapshot.approve(true, 7, true)!!.withPoint(mark)!!
        val ok = ""","roomPlaneCount":7,"roomPlaneStatus":"saved" """
        for (state in listOf("saved", "rejected", "unexpected", null)) {
            val response = if (state == null) ok else ok + ""","syncPointStatus":"$state" """
            val (status, _) = send(approved = approved, response = response)
            val expected = if (state == "saved" || state == "rejected") state else "unconfirmed"
            assertEquals("7 room planes saved · Sync point $expected", status.room!!.message)
            assertEquals(state == "saved", status.room!!.complete)
        }
        val (unmarked, _) = send(response = ok + ""","syncPointStatus":"saved" """)
        assertFalse(unmarked.room!!.message.contains("Sync point"))
        val (other, _) = send(approved = approved, response = ""","roomPlaneStatus":"invalid","syncPointStatus":"saved" """)
        assertFalse(other.room!!.message.contains("Sync point saved"))
    }

    @Test
    fun retryCarriesTheSameConsentedRoomAndReportsTheServerCount() {
        val (status, request) = send(retry = true)
        assertEquals(snapshot.approve(true, 7, true)!!.document(), request["room"])
        assertEquals(setOf("registerScan", "source", "room"), request.keys)
        assertEquals(7, status.room?.count)
        val row = PanelStatus.snapshot(PanelFixtures.inputs(upload = status)).upload
        assertTrue(row.value.contains("7 room planes saved"))
    }

    @Test
    fun refusalAndMissingOrMixedPosesKeepTheOrdinaryFinalize() {
        val (declined, ordinary) = send(approved = null)
        assertNull(declined.room)
        assertEquals(setOf("registerScan", "source"), ordinary.keys)
        for (epochs in listOf(emptyList(), listOf(6), listOf(7, 6, 7))) {
            val (status, request) = send(epochs)
            assertEquals(ordinary, request)
            assertEquals(0, status.room?.count)
        }
    }

    @Test
    fun anOlderServerOrAMismatchedReceiptCannotConfirmTheLayout() {
        for (reply in listOf("", ""","roomPlaneCount":6,"roomPlaneStatus":"saved" """,
            ""","roomPlaneCount":7,"roomPlaneStatus":"epoch-mismatch" """)) {
            val (status, _) = send(response = reply)
            assertEquals(0, status.room?.count)
            assertFalse(PanelStatus.snapshot(PanelFixtures.inputs(upload = status)).upload.value.contains("planes saved"))
        }
    }

    @Test
    fun anInvalidContourCannotPreventSavingThePhotos() {
        val malformed = planes.map { it.copy(corners = listOf(Vec3.ZERO, Vec3.X)) }
        val (status, request) = send(approved = walk.snapshot(7, malformed)!!.approve(true, 7, true))
        assertEquals(0, status.room?.count)
        assertFalse(request.containsKey("room"))
    }

    private val vertices get() = floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f)
    private val triangle get() = intArrayOf(0, 1, 2)

    @Test
    fun onlyAnExplicitChoiceIncludesTheFrozenAnchorLocalMeshInTheSameStage() {
        val points = vertices
        val ids = triangle
        val anchor = RigidPose(Vec3(2.0, 0.0, 2.0), Quat.fromAxisAngle(Vec3.Y, Math.PI / 2))
        val detailed = walk.snapshot(7, planes) { RoomMesh.freeze(points, ids, anchor) }!!
        points.fill(Float.NaN)
        ids.fill(-1)
        assertTrue(detailed.hasMesh)
        assertEquals(snapshot.approve(true, 7, true)!!.document(), detailed.approve(true, 7, true)!!.document())
        assertNull(detailed.approve(false, 7, true, includeMesh = true))
        assertNull(detailed.approve(true, 7, false, includeMesh = true))
        assertNull(detailed.approve(true, 8, true, includeMesh = true))
        assertNull(walk.snapshot(8, planes) { error("cannot read after reset") })
        assertNull(walk.snapshot(7, planes.drop(1)) { error("cannot read after room change") })
        val approved = detailed.approve(true, 7, true, includeMesh = true)!!
        val mesh = approved.document().getValue("mesh").jsonObject
        assertEquals(setOf("positions", "indices", "epoch"), mesh.keys)
        assertEquals(JsonPrimitive(7), mesh["epoch"])
        assertEquals("[0,2,1]", mesh.getValue("indices").toString())
        assertEquals(listOf(2.0, 0.0, -2.0, 2.0, 0.0, -1.0, 3.0, 0.0, -2.0),
            mesh.getValue("positions").jsonArray.map { it.jsonPrimitive.double })
    }

    @Test
    fun malformedOrExcessiveGeometryFallsBackToOutlines() {
        for (points in listOf(vertices + 1f, FloatArray(60_003), vertices.apply { this[2] = Float.NaN },
            vertices.apply { this[2] = -51f })) {
            assertNull(RoomMesh.freeze(points, triangle, RigidPose.IDENTITY))
        }
        for (indices in listOf(intArrayOf(0, 1), intArrayOf(1, 2, 3), intArrayOf(-1, 0, 1), IntArray(90_003))) {
            assertNull(RoomMesh.freeze(vertices, indices, RigidPose.IDENTITY))
        }
        assertNull(RoomMesh.freeze(FloatArray(9), triangle, RigidPose.IDENTITY))
        assertNull(RoomMesh.freeze(vertices, triangle, RigidPose(Vec3.X * 50.0, Quat.IDENTITY)))
        assertNull(RoomMesh.freeze(vertices, triangle, RigidPose(Vec3.ZERO, Quat(0.0, 0.0, 0.0, 0.0))))
        val map = walk.snapshot(7, planes) { RoomMesh.freeze(vertices, intArrayOf(20), RigidPose.IDENTITY) }!!
        assertFalse(map.hasMesh)
        assertEquals(snapshot.approve(true, 7, true)!!.document(), map.approve(true, 7, true, true)!!.document())
    }

    @Test
    fun meshConfirmationNeedsAnExplicitReceiptAndMatchingUploadedEpoch() {
        val map = walk.snapshot(7, planes) { RoomMesh.freeze(vertices, triangle, RigidPose.IDENTITY) }!!
        val approved = map.approve(true, 7, true, includeMesh = true)!!
        val response = ""","roomPlaneCount":7,"roomPlaneStatus":"saved" """
        for (result in listOf(null, "invalid", "epoch-mismatch", "saved")) {
            val reply = if (result == null) response else response + ""","roomMeshStatus":"$result" """
            val (status, request) = send(approved = approved, response = reply)
            assertEquals(approved.document(), request["room"])
            assertEquals(result == "saved", status.room!!.message.contains("Mesh saved"))
            assertEquals(7, status.room!!.count)
        }
        val (_, changed) = send(epochs = listOf(7, 8), approved = approved)
        assertFalse(changed.containsKey("room"))
    }

    @Test
    fun oversizedMeshCannotPreventSavingAValidMapEvenAtTheAllowedElementCounts() {
        val points = FloatArray(60_000) { -1.2345678f + it / 100000f }
        vertices.copyInto(points, destinationOffset = 30_000)
        val indices = IntArray(90_000) { 10_000 + it % 10_000 }
        val map = walk.snapshot(7, planes) { RoomMesh.freeze(points, indices, RigidPose.IDENTITY) }!!
        assertTrue(map.hasMesh)
        val (status, request) = send(approved = map.approve(true, 7, true, includeMesh = true))
        assertTrue(request.toString().toByteArray().size < 1_000_000)
        assertEquals(snapshot.approve(true, 7, true)!!.document(), request["room"])
        assertTrue(status.room!!.message.contains("Mesh too large"))
    }
}
