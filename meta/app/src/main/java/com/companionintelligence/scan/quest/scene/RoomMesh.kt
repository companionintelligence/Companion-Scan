package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** A frozen MRUK global mesh in Scan stage metres. No anchor IDs, normals, materials or user labels. */
internal class RoomMesh private constructor(private val positions: FloatArray, private val indices: IntArray) {
    private val rays by lazy { MeshRays(positions, indices) }

    /** Input rays are in STAGE, the stored vertices already have Scan's Z reflection. */
    fun hit(origin: Vec3, direction: Vec3) =
        rays.hit(CoordinateConversions.mirrorZ(origin), CoordinateConversions.mirrorZ(direction))

    companion object {
        fun freeze(local: FloatArray, triangles: IntArray, stageFromAnchor: RigidPose): RoomMesh? {
            if (local.size !in 9..60_000 || local.size % 3 != 0 ||
                triangles.size !in 3..90_000 || triangles.size % 3 != 0 ||
                !stageFromAnchor.isFinite() || stageFromAnchor.rotation.norm() !in .999..1.001) return null
            val indices = triangles.copyOf()
            if (indices.any { it !in 0 until local.size / 3 }) return null
            val pose = RigidPose(stageFromAnchor.position, stageFromAnchor.rotation.normalized())
            val positions = FloatArray(local.size)
            for (i in local.indices step 3) {
                val point = Vec3(local[i].toDouble(), local[i + 1].toDouble(), local[i + 2].toDouble())
                val p = CoordinateConversions.mirrorZ(pose.transformPoint(point))
                if (p.x !in -50.0..50.0 || p.y !in -50.0..50.0 || p.z !in -50.0..50.0) return null
                positions[i] = p.x.toFloat()
                positions[i + 1] = p.y.toFloat()
                positions[i + 2] = p.z.toFloat()
            }
            fun vertex(index: Int): Vec3 {
                val i = 3 * index
                return Vec3(positions[i].toDouble(), positions[i + 1].toDouble(), positions[i + 2].toDouble())
            }
            // The server requires at least one triangle with nonzero area.
            var hasSurface = false
            // A single Z reflection reverses handedness. Preserve the face orientation.
            for (i in indices.indices step 3) {
                if (!hasSurface) {
                    val a = vertex(indices[i])
                    val normal = (vertex(indices[i + 1]) - a).cross(vertex(indices[i + 2]) - a)
                    hasSurface = normal.length() > 2e-8
                }
                val b = indices[i + 1]
                indices[i + 1] = indices[i + 2]
                indices[i + 2] = b
            }
            return if (hasSurface) RoomMesh(positions, indices) else null
        }
    }

    /** Called only on the upload worker, after the wearer chose the mesh action. */
    fun document(epoch: Int) = buildJsonObject {
        put("epoch", epoch)
        putJsonArray("positions") { positions.forEach { add(it) } }
        putJsonArray("indices") { indices.forEach { add(it) } }
    }
}
