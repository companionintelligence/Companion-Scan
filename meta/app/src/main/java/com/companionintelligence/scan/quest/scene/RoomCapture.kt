package com.companionintelligence.scan.quest.scene

import kotlinx.serialization.json.JsonObject

// Use an allowlist. MRUK can also contain desks, screens, storage, other belongings and user labels.
private val structural = setOf("Floor", "Ceiling", "Wall", "Door", "Door frame", "Window", "Window frame")

/** Keep only local handles at Start. A different room or tracking origin cannot be attached at Stop. */
internal class RoomCapture private constructor(private val epoch: Int, private val ids: Set<Long>) {
    companion object {
        fun begin(epoch: Int, planes: List<RoomPlane>): RoomCapture? {
            val ids = outlineIds(planes)
            if (epoch < 0 || ids.isEmpty()) return null
            return RoomCapture(epoch, ids)
        }

        private fun outlineIds(planes: List<RoomPlane>) =
            planes.filter { it.label == "Floor" || it.label == "Wall" }.map { it.id }.toSet()
    }

    /** Freeze the exact outlines for review. An unapproved snapshot is never passed to the uploader. */
    fun snapshot(currentEpoch: Int, planes: List<RoomPlane>): RoomSnapshot? {
        if (currentEpoch != epoch || outlineIds(planes) != ids) return null
        val surfaces = planes.filter { it.label in structural }
        if (surfaces.size !in 1..96) return null
        return RoomSnapshot(epoch, surfaces)
    }
}

internal class RoomSnapshot(val epoch: Int, surfaces: List<RoomPlane>) {
    private val planes = surfaces.map { it.copy(corners = it.corners.toList()) }
    val count get() = planes.size

    /** A tap approves only the frozen map in the same tracking interval. Never persist a grant. */
    fun approve(add: Boolean, currentEpoch: Int, permitted: Boolean): ApprovedRoom? {
        if (!add || !permitted || currentEpoch != epoch) return null
        return ApprovedRoom(epoch, planes)
    }
}

/** Encoded on the upload worker. The geometry uses the same Z reflection as the submitted camera poses. */
internal class ApprovedRoom(val epoch: Int, private val planes: List<RoomPlane>) {
    val count get() = planes.size
    fun document(): JsonObject = roomDocument(planes, epoch)
}
