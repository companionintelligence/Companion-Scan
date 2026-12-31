package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.WalkMode
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LocalMapTest {
    /** Exercise the native serializer separately from the full, reviewed Scan to Memory simulation.
     * A single unreviewed low-confidence proposal cannot be a permanent local tag. */
    @Test fun replayAllEnvironmentsWithLiveConfidenceGate() {
        val rows = Json.parseToJsonElement(File(requireNotNull(System.getProperty("scanEnvironments"))).readText()).jsonArray
        val directory = File(requireNotNull(System.getProperty("scanMapOutput")))
        directory.mkdirs()
        assertEquals(15, rows.size)
        var seen = 0
        for (row in rows) {
            val key = row.jsonObject.getValue("name").jsonPrimitive.content
            require(Regex("[a-zA-Z0-9_-]+").matches(key))
            val objects = row.jsonObject.getValue("objects").jsonArray
            seen += objects.size
            val proposals = objects.mapIndexed { index, value ->
                val obj = value.jsonObject
                val pos = obj.getValue("position").jsonArray.map { it.jsonPrimitive.double }
                SceneAnchor(index.toLong(), obj.getValue("label").jsonPrimitive.content,
                    obj.getValue("confidence").jsonPrimitive.float, true, Vec3(pos[0],pos[1],-pos[2]),
                    Quat.IDENTITY, Vec3(.1,.1,.1))
            }
            val kept = proposals.filter { it.confidence >= .65f }
            val file = File(directory, "$key.glb")
            if (kept.isEmpty()) {
                file.delete()
                assertThrows(IllegalArgumentException::class.java) {
                    LocalMap.encode(key, proposals, emptyMap(), emptyList(), 0)
                }
                continue
            }
            val bytes = LocalMap.encode(key, proposals, emptyMap(), emptyList(), 0)
            file.writeBytes(bytes)
            val size = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).getInt(12)
            val nodes = Json.parseToJsonElement(String(bytes,20,size)).jsonObject.getValue("nodes").jsonArray
            assertEquals(kept.size, nodes.size)
            val ids = mutableSetOf<String>()
            for ((node, tag) in nodes.zip(kept)) {
                val e = node.jsonObject.getValue("extras").jsonObject
                assertTrue(ids.add(e.getValue("objectId").jsonPrimitive.content))
                assertEquals(tag.label, e.getValue("label").jsonPrimitive.content)
                val expected = objects[tag.id.toInt()].jsonObject.getValue("position").jsonArray
                val actual = node.jsonObject.getValue("translation").jsonArray
                for (j in 0..2) assertEquals(expected[j].jsonPrimitive.double, actual[j].jsonPrimitive.double, 1e-6)
            }
        }
        assertEquals(55, seen)
    }

    @Test fun deletingClearsEveryMapAndNothingElse() {
        val directory = java.nio.file.Files.createTempDirectory("maps").toFile()
        val folder = File(directory, LocalMap.FOLDER)
        assertEquals(0, LocalMap.count(folder))
        assertEquals(0, LocalMap.deleteAll(folder))
        val tag = SceneAnchor(1L, "cup", .9f, true, Vec3(1.0, 2.0, 3.0), Quat.IDENTITY, Vec3(.1, .2, .1))
        repeat(3) { LocalMap.save(folder, listOf(tag), emptyMap(), emptyList(), 0) }
        File(folder, "unfinished.part").writeText("x")
        val other = File(folder, "note.txt").apply { writeText("x") }
        assertEquals(3, LocalMap.count(folder))
        assertEquals(0, LocalMap.deleteAll(folder))
        assertEquals(listOf(other), folder.listFiles()!!.toList())
        directory.deleteRecursively()
    }

    @Test fun routing() {
        assertFalse(WalkMode.LOCAL.uploads)
        assertTrue(WalkMode.LOCAL.keepsMap)
        assertTrue(WalkMode.HYBRID.uploads && WalkMode.HYBRID.keepsMap)
        assertFalse(WalkMode.SERVER.keepsMap)
        assertTrue(WalkMode.SERVER.uploads)
        assertEquals(WalkMode.LOCAL, WalkMode.read("bad"))
    }

    @Test fun glbIsRightHandedAndOmitsUnresolvedBearings() {
        val tag = SceneAnchor(1L, "cup", .9f, true, Vec3(1.0,2.0,3.0), Quat.IDENTITY, Vec3(.1,.2,.1))
        val room = RoomPlane(34, "Floor", listOf(Vec3.ZERO, Vec3(2.0,0.0,0.0), Vec3(2.0,0.0,2.0)))
        val bytes = LocalMap.encode("walk", listOf(tag, tag.copy(id = 2L, estimated = false),
            tag.copy(id = 3L, confidence = .2f)), mapOf(1L to "mug"), listOf(room), 4)
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x46546c67, buf.int)
        assertEquals(2, buf.int)
        assertEquals(bytes.size, buf.int)
        val json = ByteArray(buf.int)
        assertEquals(0x4e4f534a, buf.int)
        buf.get(json)
        val length = buf.int
        assertEquals(0x004e4942, buf.int)
        assertEquals(length, buf.remaining())
        val nodes = Json.parseToJsonElement(String(json)).jsonObject.getValue("nodes").jsonArray
        assertEquals(2, nodes.size)
        val row = nodes.first().jsonObject
        val extras = row.getValue("extras").jsonObject
        assertEquals("cup", extras.getValue("label").jsonPrimitive.content)
        assertEquals("mug", extras.getValue("suggestedName").jsonPrimitive.content)
        assertFalse(extras.getValue("reviewedByUser").jsonPrimitive.boolean)
        assertEquals(-3.0, row.getValue("translation").jsonArray[2].jsonPrimitive.double, 0.0)
        assertEquals(-3.0, extras.getValue("worldPos").jsonObject.getValue("z").jsonPrimitive.double, 0.0)
    }
}
