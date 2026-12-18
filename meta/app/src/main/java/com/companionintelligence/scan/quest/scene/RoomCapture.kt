package com.companionintelligence.scan.quest.scene

import kotlinx.serialization.json.JsonObject

// Use an allowlist. MRUK can also contain desks, screens, storage, other belongings and user labels.
private val structural = setOf("Floor", "Ceiling", "Wall", "Door", "Door frame", "Window", "Window frame")

internal fun List<RoomPlane>.structure() = filter { it.label in structural }

/** The Quest map reports local surfaces, independent of keyframes and the eventual server plan. */
internal class RoomSummary(planes: List<RoomPlane>) {
    private val floors = planes.filter { it.label == "Floor" }
    private val ceilings = planes.count { it.label == "Ceiling" }
    private val walls = planes.count { it.label == "Wall" }
    private val doors = planes.count { it.label == "Door" || it.label == "Door frame" }
    private val windows = planes.count { it.label == "Window" || it.label == "Window frame" }

    private fun count(n: Int, noun: String) = if (n == 1) "1 $noun" else "$n ${noun}s"

    private val floor = when {
        floors.isEmpty() -> "No floor"
        floors.size > 1 -> count(floors.size, "floor")
        floors.single().extentOnly -> "Floor bounds"
        else -> "Floor"
    }
    private val ceiling = when (ceilings) {
        0 -> "no ceiling"
        1 -> "ceiling"
        else -> count(ceilings, "ceiling")
    }
    val short = "$floor · ${count(walls, "wall")} · $ceiling · ${count(doors + windows, "opening")}"
    val review = "$floor · ${count(walls, "wall")} · $ceiling\n${count(doors, "door")} · ${count(windows, "window")}"
    val guidance = when {
        floors.isEmpty() && walls == 0 -> "No floor or walls. Check Quest Space Setup."
        floors.isEmpty() -> "Floor missing. Check Space Setup."
        floors.size > 1 -> "Multiple floors. Check the outlines."
        walls < 3 -> "Wall outlines missing. Check Space Setup."
        ceilings == 0 -> "Ceiling missing. Check Space Setup."
        floors.single().extentOnly -> "Floor bounds only. Check the wall outline."
        else -> "Check the outline and any doors or windows."
    }
}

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

    /** Show the same eligibility check during capture that will guard the review at Stop. */
    fun mismatch(currentEpoch: Int, planes: List<RoomPlane>): String? = when {
        currentEpoch != epoch -> "Tracking reset. Reload the room and rescan."
        planes.isEmpty() -> "Map lost. Return to the starting room."
        outlineIds(planes) != ids -> "Map changed. Return to the starting room."
        else -> null
    }

    /** Freeze the exact outlines for review. An unapproved snapshot is never passed to the uploader. */
    fun snapshot(currentEpoch: Int, planes: List<RoomPlane>, mesh: () -> RoomMesh? = { null }) =
        snapshotWithPoint(currentEpoch, planes, null, mesh)

    fun snapshotWithPoint(currentEpoch: Int, planes: List<RoomPlane>, sync: SyncPoint?, mesh: () -> RoomMesh?): RoomSnapshot? {
        if (mismatch(currentEpoch, planes) != null) return null
        val surfaces = planes.structure()
        if (surfaces.size !in 1..96) return null
        return RoomSnapshot(epoch, surfaces, mesh(), sync?.takeIf { it.valid(epoch, surfaces) })
    }
}

internal class RoomSnapshot(val epoch: Int, surfaces: List<RoomPlane>, private val mesh: RoomMesh? = null, val sync: SyncPoint? = null) {
    val hasMesh get() = mesh != null
    private val planes = surfaces.map { it.copy(corners = it.corners.toList()) }
    val count get() = planes.size

    val summary = RoomSummary(planes)

    // A view never receives a mutable reference to the frozen payload.
    fun preview(): List<RoomPlane> = planes.map { it.copy(corners = it.corners.toList()) }

    /** A tap approves only the frozen map in the same tracking interval. Never persist a grant. */
    fun approve(add: Boolean, currentEpoch: Int, permitted: Boolean, includeMesh: Boolean = false): ApprovedRoom? {
        if (!add || !permitted || currentEpoch != epoch) return null
        return ApprovedRoom(epoch, planes, if (includeMesh) mesh else null, sync)
    }
}

/** Encoded on the upload worker. The geometry uses the same Z reflection as the submitted camera poses. */
internal class ApprovedRoom(val epoch: Int, private val planes: List<RoomPlane>, private val mesh: RoomMesh? = null, val sync: SyncPoint? = null) {
    val hasMesh get() = mesh != null
    val count get() = planes.size
    fun document(includeMesh: Boolean = true): JsonObject {
        val room = roomDocument(planes, epoch)
        val base = if (sync != null && sync.valid(epoch, planes)) JsonObject(room + ("syncAnchor" to sync.document())) else room
        return if (includeMesh && mesh != null) JsonObject(base + ("mesh" to mesh.document(epoch))) else base
    }
}
