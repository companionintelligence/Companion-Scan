package com.companionintelligence.scan.quest.scene

import android.app.Activity
import android.content.pm.PackageManager
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.core.Entity
import com.meta.spatial.core.Vector2
import com.meta.spatial.core.Vector3
import com.meta.spatial.mruk.MRUKAnchor
import com.meta.spatial.mruk.MRUKFeature
import com.meta.spatial.mruk.MRUKLoadDeviceResult
import com.meta.spatial.mruk.MRUKLabel
import com.meta.spatial.mruk.MRUKPlane
import com.meta.spatial.mruk.MRUKRoom
import com.meta.spatial.mruk.getBoundaryAsList
import com.meta.spatial.mruk.getLabelsAsList
import com.meta.spatial.toolkit.Transform
import com.meta.spatial.toolkit.getAbsoluteTransform
import java.util.UUID

/** Local Space Setup data. Sharing structural outlines at Stop requires a separate decision for each scan. */
internal class RoomMapper(private val activity: Activity, private val feature: MRUKFeature) {
    companion object {
        const val REQUEST_ROOM = 823
        private const val USE_SCENE = "com.oculus.permission.USE_SCENE"
    }
    private enum class State { OFF, BUSY, EMPTY, READY, ERROR }
    private var state = State.OFF
    private var currentRoom: MRUKRoom? = null
    private var revision = 0
    private var loadSince: Long? = null
    private var lastRead = -1000L
    private val ids = mutableMapOf<UUID, Long>()
    private var nextId = -1L
    var planes: List<RoomPlane> = emptyList()
        private set
    /** Only a successful containment query may signal a doorway, never invalid tracking or revoked access. */
    var outsideMappedRoom = false
        private set
    var status = "Load room to see mapped planes."
        private set
    val loaded get() = state == State.READY
    val recovery: RoomRecovery
        get() = when (state) {
            State.OFF -> RoomRecovery.LOAD
            State.BUSY -> RoomRecovery.CHECK
            State.EMPTY -> RoomRecovery.SETUP
            State.ERROR -> RoomRecovery.RETRY
            State.READY -> RoomRecovery.RELOAD
        }

    val action: String?
        get() = when (state) {
            State.BUSY -> null
            State.READY -> "Hide room"
            else -> recovery.title
        }

    fun permitted() = activity.checkSelfPermission(USE_SCENE) == PackageManager.PERMISSION_GRANTED

    /** Never call request() here. Its manual behavior can display a system
     * permission dialog, start Space Setup or toggle an already loaded map. */
    fun loadExisting(): Boolean {
        if (state != State.OFF || !permitted()) return false
        state = State.BUSY
        load(setup = false)
        return true
    }

    fun request() {
        if (state == State.BUSY) return
        if (state == State.READY) return clear()
        val setup = state == State.EMPTY
        state = State.BUSY
        status = "Waiting for spatial data…"
        if (!permitted()) {
            activity.requestPermissions(arrayOf(USE_SCENE), REQUEST_ROOM)
        } else load(setup)
    }

    fun permissionResult() {
        if (state != State.BUSY) return
        if (!permitted()) fail("Allow spatial data in Quest settings.")
        else load(false)
    }

    private fun load(setup: Boolean) {
        val token = ++revision
        // An OS permission prompt or a user completing Space Setup has no deadline.
        loadSince = if (setup) null else android.os.SystemClock.uptimeMillis()
        status = if (setup) "Complete Quest Space Setup." else "Loading room…"
        try {
            val result = if (setup) feature.requestSceneCapture().thenCompose {
                if (revision != token) java.util.concurrent.CompletableFuture.completedFuture(MRUKLoadDeviceResult.ERROR_UNKNOWN)
                else feature.loadSceneFromDevice(requestSceneCaptureIfNoDataFound = false)
            } else feature.loadSceneFromDevice(requestSceneCaptureIfNoDataFound = false)
            result.whenComplete { code, _ ->
                activity.runOnUiThread {
                    if (token != revision || activity.isDestroyed) return@runOnUiThread
                    loadSince = null
                    when (code) {
                        MRUKLoadDeviceResult.SUCCESS -> {
                            state = State.READY
                            lastRead = -1000L
                            status = "Looking for mapped planes…"
                        }
                        MRUKLoadDeviceResult.ERROR_NO_ROOMS_FOUND -> {
                            state = State.EMPTY
                            status = "No room mapped. Run Space Setup."
                        }
                        MRUKLoadDeviceResult.ERROR_PERMISSION_INSUFFICIENT -> fail("Allow spatial data in Quest settings.")
                        else -> fail("Room unavailable. Look around and retry.")
                    }
                }
            }
        } catch (_: RuntimeException) {
            fail("Room unavailable. Retry when tracking.")
        }
    }

    private fun fail(text: String) {
        loadSince = null
        invalidate()
        status = text
        state = State.ERROR
    }

    fun invalidate() {
        currentRoom = null
        outsideMappedRoom = false
        planes = emptyList()
        lastRead = -1000L
    }

    fun clear() {
        loadSince = null
        ++revision
        invalidate()
        ids.clear()
        if (state != State.OFF) runCatching { feature.clearRooms() }
        state = State.OFF
        status = "Load room to see mapped planes."
    }

    /** getCurrentRoom can fall back to the first known room, so check containment explicitly. */
    fun update(nowMs: Long, head: Vec3, force: Boolean = false) {
        if (state == State.BUSY && loadSince?.let { nowMs - it >= 15_000L } == true) {
            revision++
            return fail("Quest did not return a map. Choose Retry room.")
        }
        if (state != State.READY || (!force && nowMs - lastRead < 750L)) return
        lastRead = nowMs
        if (!permitted()) return fail("Spatial data access was removed.")
        try {
            val point = Vector3(head.x.toFloat(), head.y.toFloat(), head.z.toFloat())
            val rooms = feature.rooms
            val room = rooms.firstOrNull { it.isPositionInRoom(point) }
            currentRoom = room
            outsideMappedRoom = room == null && rooms.isNotEmpty()
            if (room == null) {
                planes = emptyList()
                status = "Move inside the mapped room."
                return
            }
            val surfaces = (room.floors + room.ceilings + room.walls + room.anchors).distinctBy { it.id }
            planes = surfaces.mapNotNull { entity ->
                try { plane(entity) } catch (_: RuntimeException) { null }
            }.take(96)
            status = if (planes.isEmpty()) "No tracked planes. Look around." else
                "${planes.size} mapped planes · private until shared"
        } catch (_: RuntimeException) {
            fail("Room changed. Load it again.")
        }
    }

    /** Called only for the pre-scan review after containment and outline IDs have just been checked. MRUK 0.15
     * AnchorProceduralMesh parents the raw global mesh to the GLOBAL_MESH anchor, not the room.
     * If this relationship is ambiguous, share only the reviewed structural planes. */
    fun freezeMesh(): RoomMesh? {
        val room = currentRoom ?: return null
        if (planes.isEmpty() || !permitted()) return null
        return try {
            val mesh = room.globalMesh ?: return null
            val entity = room.anchors.singleOrNull {
                it.tryGetComponent<MRUKAnchor>()?.getLabelsAsList()?.contains(MRUKLabel.GLOBAL_MESH) == true
            } ?: return null
            val owner = entity.tryGetComponent<MRUKAnchor>()?.roomUuid ?: return null
            val structural = room.floors + room.walls
            if (structural.isEmpty() || structural.any { it.tryGetComponent<MRUKAnchor>()?.roomUuid != owner }) return null
            entity.tryGetComponent<Transform>() ?: return null
            val pose = getAbsoluteTransform(entity)
            val stageFromAnchor = RigidPose(
                Vec3(pose.t.x.toDouble(), pose.t.y.toDouble(), pose.t.z.toDouble()),
                Quat(pose.q.x.toDouble(), pose.q.y.toDouble(), pose.q.z.toDouble(), pose.q.w.toDouble()),
            )
            RoomMesh.freeze(mesh.positions, mesh.indices, stageFromAnchor)
        } catch (_: RuntimeException) {
            null // Losing access to the mesh must not discard the photos.
        }
    }

    private fun plane(entity: Entity): RoomPlane? {
        val shape = entity.tryGetComponent<MRUKPlane>() ?: return null
        val anchor = entity.tryGetComponent<MRUKAnchor>() ?: return null
        entity.tryGetComponent<Transform>() ?: return null
        val pose = getAbsoluteTransform(entity)
        val boundary = shape.getBoundaryAsList()
        val contour = boundary.ifEmpty {
            val lo = shape.min
            val hi = shape.max
            if (lo.x >= hi.x || lo.y >= hi.y) return null
            listOf(lo, Vector2(hi.x, lo.y), hi, Vector2(lo.x, hi.y))
        }
        if (contour.size !in 3..129) return null
        val vertices = contour.map {
            val p = pose.t + pose.q * Vector3(it.x, it.y, 0f)
            Vec3(p.x.toDouble(), p.y.toDouble(), p.z.toDouble())
        }
        if (vertices.any { !it.isFinite() }) return null
        val label = when (val name = anchor.getLabelsAsList().firstOrNull()?.name) {
            "WALL_FACE", "INNER_WALL_FACE" -> "Wall"
            "INVISIBLE_WALL_FACE" -> return null
            null, "UNKNOWN", "OTHER" -> "Plane"
            else -> name.lowercase().replace('_', ' ').replaceFirstChar { it.uppercaseChar() }
        }
        val id = ids.getOrPut(anchor.uuid) { nextId-- }
        return RoomPlane(id, label, vertices, extentOnly = boundary.isEmpty())
    }
}
