package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.Vec3
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.put
import kotlin.math.atan2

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

/** Keep local handles for the reviewed room. A different room or tracking origin cannot be attached at Stop. */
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

    /** Show the same eligibility check during capture that guards the attachment at Stop. */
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
internal class ApprovedRoom(
    val epoch: Int, private val planes: List<RoomPlane>, private val mesh: RoomMesh? = null,
    val sync: SyncPoint? = null, private val boxes: List<SceneAnchor> = emptyList(),
) {
    val fittingMesh get() = mesh
    val boxCount get() = boxes.size

    /** Freeze only the final, explicit edits. Raw detector guesses and deleted markers stay out. */
    fun withBoxes(edited: List<SceneAnchor>) = ApprovedRoom(epoch, planes, mesh, sync, edited.toList())

    private fun reviewedBoxes() = buildJsonArray {
        for (box in boxes) add(buildJsonObject {
            val forward = box.rotation.rotate(Vec3.Z)
            put("id", "quest-${box.id}")
            put("label", box.label)
            put("epoch", epoch)
            put("reviewedByUser", true)
            put("center", buildJsonArray { add(box.center.x); add(box.center.y); add(-box.center.z) })
            put("size", buildJsonArray { add(2 * box.halfSize.x); add(2 * box.halfSize.y); add(2 * box.halfSize.z) })
            // Reflect both the world and the local basis (Z), so yaw changes sign.
            put("yaw", -atan2(forward.x, forward.z))
        })
    }

    val hasMesh get() = mesh != null
    val count get() = planes.size
    val planeLabels get() = planes.map { it.label }
    fun covers(camera: Vec3) = planes.any {
        it.label == "Floor" && intersection(it.corners, camera, -Vec3.Y) != null
    }

    fun acceptsMark(id: Long, p: Vec3) = planes.any { it.containsSyncMark(id, p) }

    fun withPoint(point: SyncPoint): ApprovedRoom? =
        if (point.valid(epoch, planes)) ApprovedRoom(epoch, planes, mesh, point, boxes) else null

    fun document(includeMesh: Boolean = true): JsonObject {
        val room = roomDocument(planes, epoch)
        val base = if (sync != null && sync.valid(epoch, planes)) JsonObject(room + ("syncAnchor" to sync.document())) else room
        val annotated = if (boxes.isEmpty()) base else JsonObject(base + ("boxes" to reviewedBoxes()))
        return if (includeMesh && mesh != null) JsonObject(annotated + ("mesh" to mesh.document(epoch))) else annotated
    }
}

internal enum class RoomRecovery(val title: String) {
    LOAD("Load room"), CHECK("Check room"), SETUP("Space Setup"), RETRY("Retry room"), RELOAD("Reload room")
}

private fun hasOneFloor(planes: List<RoomPlane>) =
    (planes.singleOrNull { it.label == "Floor" }?.corners?.size ?: 0) >= 3

/** An offer expires when dismissed, paused or used. The account key is local and never serialized. */
internal class RoomOffer(
    val server: String,
    private val identity: Pair<String?, String?>,
    private val epoch: Int,
    planes: List<RoomPlane>,
    val recovery: RoomRecovery = RoomRecovery.CHECK,
    mesh: () -> RoomMesh? = { null },
) {
    private val source = RoomCapture.begin(epoch, planes)?.takeIf { hasOneFloor(planes) }
    val snapshot = source?.snapshot(epoch, planes, mesh)

    // A pending request can finish while the question is visible. Never turn a
    // check into Space Setup or discard a floor that became tracked meanwhile.
    fun mayRequest(current: RoomRecovery, planes: List<RoomPlane>) =
        snapshot == null && recovery == current && recovery != RoomRecovery.CHECK &&
            (current != RoomRecovery.RELOAD || !hasOneFloor(planes))

    /** Replace an unavailable preview, never an approval. Releasing and selecting
     * again on the newly rendered review is required to include the map. */
    fun refresh(server: String, identity: Pair<String?, String?>, current: Int, planes: List<RoomPlane>,
                recovery: RoomRecovery, mesh: () -> RoomMesh?): RoomOffer? {
        if (snapshot != null || current != epoch || !matches(server, identity) || !hasOneFloor(planes)) return null
        return RoomOffer(server, identity, current, planes, recovery, mesh).takeIf { it.snapshot != null }
    }

    fun matches(server: String, identity: Pair<String?, String?>) =
        server == this.server && identity == this.identity

    fun approve(current: Int, planes: List<RoomPlane>, permitted: Boolean, includeMesh: Boolean): RoomWalk? {
        if (source == null || snapshot == null || (includeMesh && !snapshot.hasMesh)) return null
        if (source.mismatch(current, planes) != null) return null
        val approved = snapshot.approve(true, current, permitted, includeMesh) ?: return null
        return RoomWalk(source, approved)
    }
}

/** One immutable map, even when focus or the current pose is lost just before Stop.
 * Never substitute later MRUK geometry for the outlines and optional mesh the person reviewed. */
internal class RoomWalk(private val source: RoomCapture, private val approved: ApprovedRoom) {
    val epoch get() = approved.epoch
    val fittingMesh get() = approved.fittingMesh
    fun acceptsMark(id: Long, p: Vec3) = approved.acceptsMark(id, p)
    fun mismatch(current: Int, planes: List<RoomPlane>) = source.mismatch(current, planes)

    /** Camera coverage of the actual reviewed contour, not the bounding rectangle or
     * the current MRUK room. Never stretch or extend the measured floor to fit a walk. */
    fun guidance(current: Int, planes: List<RoomPlane>, camera: Vec3?): String? = when {
        current != epoch -> "Tracking reset. Reload room and rescan."
        camera == null -> "Waiting for tracking. Look around."
        !approved.covers(camera) -> OUTSIDE
        else -> mismatch(current, planes)
    }

    companion object {
        const val OUTSIDE = "Outside mapped floor. Step back in."
    }

    data class Save(val room: ApprovedRoom?, val notice: String? = null)

    fun finish(current: Int, permitted: Boolean, planes: List<RoomPlane>, point: SyncPoint?, incomplete: Boolean): Save {
        if (!permitted) return Save(null, "Room skipped. Spatial access removed.")
        if (approved.epoch != current) return Save(null, "Room skipped. Tracking changed.")
        if (planes.isNotEmpty() && mismatch(current, planes) != null) return Save(null, "Room skipped. Map changed.")
        if (point == null) return Save(approved, if (incomplete) "Sync point incomplete" else null)
        val marked = approved.withPoint(point)
        if (marked == null || (planes.isNotEmpty() && !point.valid(current, planes))) {
            return Save(approved, "Sync point skipped. Floor changed.")
        }
        return Save(marked)
    }
}
