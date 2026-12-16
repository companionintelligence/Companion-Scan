package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.PanelFixtures
import com.companionintelligence.scan.quest.PanelStatus
import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.upload.HttpsTestServer
import com.companionintelligence.scan.quest.upload.KeyframeMeta
import com.companionintelligence.scan.quest.upload.KeyframeUploader
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

class RoomCaptureTest {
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
            assertTrue(uploader.start(https.scanClient()))
            val records = epochs.mapIndexed { index, epoch ->
                KeyframeMeta(index, 10.0 + index, 1797330600000L + index, camera, epoch,
                    PinholeIntrinsics(800.0, 800.0, 640.0, 480.0, 1280, 960), 1280, 960).toJson()
            }
            for (meta in records) assertTrue(uploader.offer(byteArrayOf(1)) { meta })
            uploader.finish(approved)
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
}
