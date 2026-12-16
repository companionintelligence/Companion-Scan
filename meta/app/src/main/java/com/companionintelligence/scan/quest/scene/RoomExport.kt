package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonArray
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Standalone boundary export, detached from capture, server uploads, anchor identifiers and camera paths. */
internal fun roomJson(planes: List<RoomPlane>): String = roomDocument(planes, null).toString()

/** Only an approved capture can supply the shared camera / room tracking epoch. */
internal fun roomDocument(planes: List<RoomPlane>, epoch: Int?): JsonObject {
    require(planes.size in 1..96)
    return buildJsonObject {
        put("schema", "companion-scan-room-v1")
        put("source", "quest-space-setup")
        put("units", "m")
        put("coordinates", "local-stage-right-handed-y-up")
        put("alignedToScan", epoch != null)
        if (epoch != null) put("epoch", epoch)
        putJsonArray("planes") {
            planes.forEach { plane ->
                val outline = plane.corners.let { if (it.isNotEmpty() && it.first() == it.last()) it.dropLast(1) else it }
                require(outline.size in 3..128 && outline.all { it.isFinite() && it.length() < 1000 })
                addJsonObject {
                    put("label", plane.label)
                    put("boundary", if (plane.extentOnly) "extent" else "contour")
                    putJsonArray("corners") {
                        // Convert the SDK's +Z-forward stage to Scan's -Z-forward convention.
                        for (point in outline) {
                            val p = CoordinateConversions.mirrorZ(point)
                            addJsonArray { add(p.x); add(p.y); add(p.z) }
                        }
                    }
                }
            }
        }
    }
}
