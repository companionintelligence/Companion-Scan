package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions.mirrorZ
import com.companionintelligence.scan.quest.pose.Vec3
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import kotlinx.serialization.json.*

/** A local-stage drawing, in metres. No camera images, account or persistent headset anchor IDs. */
internal object LocalMap {
    /** In the app's external files directory. */
    const val FOLDER = "local-maps"

    fun count(dir: File) = dir.listFiles { file -> file.extension == "glb" }.orEmpty().size

    /** Also what an app that ended while it wrote a map left. Returns how many maps the storage refused to delete. */
    fun deleteAll(dir: File): Int {
        dir.listFiles { file -> file.extension == "glb" || file.extension == "part" }.orEmpty().forEach { it.delete() }
        return count(dir)
    }

    fun save(dir: File, anchors: List<SceneAnchor>, names: Map<Long,String>, planes: List<RoomPlane>, epoch: Int): File {
        val id = UUID.randomUUID().toString()
        val bytes = encode(id, anchors, names, planes, epoch)
        check(dir.isDirectory || dir.mkdirs())
        val file = File(dir, "$id.glb")
        val temp = File(dir, "$id.part")
        try {
            temp.writeBytes(bytes)
            check(temp.renameTo(file))
            return file
        } finally { temp.delete() }
    }

    fun encode(id: String, anchors: List<SceneAnchor>, names: Map<Long,String>, planes: List<RoomPlane>, epoch: Int): ByteArray {
        val room = if (planes.isEmpty()) null else roomDocument(planes, epoch)
        val nodes = mutableListOf<JsonObject>()
        val accessors = mutableListOf<JsonObject>()
        val meshes = mutableListOf<JsonObject>()
        val points = mutableListOf<Vec3>()
        fun lineMesh(vertices: List<Vec3>, mode: Int): Int {
            val index = meshes.size
            require(vertices.all { it.isFinite() && it.length() < 1000 })
            accessors += buildJsonObject {
                put("bufferView", 0); put("byteOffset", points.size * 12)
                put("type", "VEC3"); put("componentType", 5126); put("count", vertices.size)
                putJsonArray("min") { add(vertices.minOf { it.x }); add(vertices.minOf { it.y }); add(vertices.minOf { it.z }) }
                putJsonArray("max") { add(vertices.maxOf { it.x }); add(vertices.maxOf { it.y }); add(vertices.maxOf { it.z }) }
            }
            points.addAll(vertices)
            meshes += buildJsonObject {
                putJsonArray("primitives") { addJsonObject {
                    putJsonObject("attributes") { put("POSITION", index) }; put("mode", mode)
                } }
            }
            return index
        }
        val stable = anchors.filterNot { it.uncertain }.distinctBy { it.id }
        if (stable.isNotEmpty()) {
            // One reusable, unlit wire box. Scale denotes illustrative half-extents.
            fun corner(i: Int) = Vec3(if (i and 1 == 0) -1.0 else 1.0,
                if (i and 2 == 0) -1.0 else 1.0, if (i and 4 == 0) -1.0 else 1.0)
            lineMesh(buildList {
                for (i in 0..7) for (axis in listOf(1, 2, 4)) if (i and axis == 0) {
                    add(corner(i)); add(corner(i or axis))
                }
            }, 1)
        }
        for (a in stable) {
            val v = mirrorZ(a.center)
            val q = mirrorZ(a.rotation).normalized()
            val h = a.halfSize
            require(v.isFinite() && v.length() < 1000 && h.isFinite() && minOf(h.x, h.y, h.z) > 0)
            nodes += buildJsonObject {
                put("name", a.label); put("mesh", 0)
                putJsonArray("translation") { add(v.x); add(v.y); add(v.z) }
                putJsonArray("rotation") { add(q.x); add(q.y); add(q.z); add(q.w) }
                putJsonArray("scale") { add(h.x); add(h.y); add(h.z) }
                putJsonObject("extras") {
                    put("scanId", id); put("objectId", UUID.nameUUIDFromBytes("$id:${a.id}".toByteArray()).toString())
                    put("objectType", "detection"); put("label", a.label); put("tag", a.label.lowercase().replace(' ', '_'))
                    put("confidence", a.confidence); put("placement", "estimated"); put("origin", "quest-local")
                    put("dimensionsEstimated", true); put("dimensionsBasis", "marker"); put("reviewedByUser", false)
                    putJsonObject("worldPos") { put("x", v.x); put("y", v.y); put("z", v.z) }
                    names[a.id]?.let { put("suggestedName", it); put("suggestionSource", "gemma-4-e2b") }
                }
            }
        }
        for (plane in planes) nodes += buildJsonObject {
            put("name", plane.label)
            put("mesh", lineMesh(plane.corners.map { mirrorZ(it) }, 2))
            putJsonObject("extras") { put("objectType", "surface"); put("label", plane.label) }
        }
        require(nodes.isNotEmpty())
        val json = buildJsonObject {
            putJsonObject("asset") { put("version","2.0"); put("generator","Companion Scan Quest") }
            putJsonObject("extras") {
                put("scanId", id); put("units", "m"); put("coordinates","local-stage-right-handed-y-up")
                if (room != null) put("room", room)
            }
            put("scene", 0)
            putJsonArray("scenes") { addJsonObject { putJsonArray("nodes") { nodes.indices.forEach { add(it) } } } }
            put("nodes", JsonArray(nodes)); put("meshes", JsonArray(meshes)); put("accessors", JsonArray(accessors))
            putJsonArray("bufferViews") { addJsonObject {
                put("buffer", 0); put("byteLength", points.size * 12); put("target", 34962)
            } }
            putJsonArray("buffers") { addJsonObject { put("byteLength", points.size * 12) } }
        }.toString().toByteArray()
        val length = (json.size + 3) and -4
        val bin = points.size * 12
        return ByteBuffer.allocate(28 + length + bin).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(0x46546C67); putInt(2); putInt(capacity())
            putInt(length); putInt(0x4E4F534A); put(json)
            while (position() % 4 != 0) put(32.toByte())
            putInt(bin); putInt(0x004E4942)
            for (v in points) { putFloat(v.x.toFloat()); putFloat(v.y.toFloat()); putFloat(v.z.toFloat()) }
        }.array()
    }
}
