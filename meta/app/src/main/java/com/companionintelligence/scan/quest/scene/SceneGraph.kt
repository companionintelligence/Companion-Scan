package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.CoordinateConversions
import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag
import java.util.Collections
import kotlin.math.abs

private fun <T> frozen(items: Collection<T>): List<T> = Collections.unmodifiableList(ArrayList(items))

private fun Vec3.unit(): Vec3? {
    val n = length()
    return if (n.isFinite() && n > 1e-12) this * (1.0 / n) else null
}

private fun RigidPose.valid() = isFinite() && rotation.norm() in 0.5..1.5

/**
 * One bearing observation. Rays are unit directions in Spatial scene axes, all originating at
 * SceneSnapshot.cameraPose.position. Corners go clockwise from image top left. The tracker ID
 * is a local selection handle only. There is no implied distance, volume or persistent object.
 */
data class SceneNode(
    val id: Long,
    val label: String,
    val confidence: Float,
    val bbox: List<Float>,
    val centerRay: Vec3,
    val cornerRays: List<Vec3>,
) {
    /** Intersect all four rays with a display plane parallel to the sensor, never with a guessed surface. */
    fun projectToPlane(cameraPose: RigidPose, displayDistance: Double): List<Vec3> {
        if (!cameraPose.valid() || !displayDistance.isFinite() || displayDistance <= 0 || cornerRays.size != 4) {
            return emptyList()
        }
        val forward = cameraPose.rotation.normalized().rotate(Vec3.Z)
        return cornerRays.map { ray ->
            val cosine = ray.dot(forward)
            if (!cosine.isFinite() || cosine <= 1e-8) return emptyList()
            val point = cameraPose.position + ray * (displayDistance / cosine)
            if (!point.isFinite()) return emptyList()
            point
        }
    }
}

/** Calibrated at the camera frame's boot-clock timestamp, never at detector completion or render time. */
data class SceneSnapshot(
    val timestampNs: Long,
    val epoch: Int,
    val headPose: RigidPose,
    val cameraPose: RigidPose,
    val intrinsics: PinholeIntrinsics,
    val nodes: List<SceneNode>,
    /** Separate from this photo's detections. Live-only, confirmed markers in the current STAGE. */
    val anchors: List<SceneAnchor> = emptyList(),
) {
    /** Current photo only. A renamed or hidden object must match the scene list and overlay. */
    internal fun liveLabels(editor: BoxEditor?): List<String> =
        (editor?.merged(anchors) ?: anchors).filter { anchor -> nodes.any { it.id == anchor.id } }.map { it.label }

    /**
     * A direction from the optical centre in Spatial scene axes. Reproject into the same photo
     * to test the four sides of each viewing frustum. For overlap take the closest bearing.
     */
    fun hitTest(direction: Vec3): SceneNode? {
        val ray = direction.unit() ?: return null
        if (!cameraPose.valid()) return null
        val local = cameraPose.rotation.inverse().rotate(ray)
        if (local.z <= 1e-8) return null
        val u = (intrinsics.cx + intrinsics.fx * local.x / local.z) / intrinsics.width
        val v = (intrinsics.cy - intrinsics.fy * local.y / local.z) / intrinsics.height
        return nodes.asSequence().filter {
            val (l, t, r, b) = it.bbox
            u >= l - 1e-7 && u <= r + 1e-7 && v >= t - 1e-7 && v <= b + 1e-7
        }.maxByOrNull { it.centerRay.dot(ray) }
    }
}

/**
 * One bounded, image-free scene per capture. The vision worker publishes whole frames so
 * the renderer can never combine one photo's boxes with another photo's calibration.
 */
class SceneGraph {
    @Volatile private var generation: Int? = null
    private var nextId = 1L
    private var live: SceneSnapshot? = null
    private var saved: List<SceneSnapshot> = emptyList()
    private data class Track(
        val node: SceneNode,
        val time: Long,
        val origin: Vec3,
        val reference: Bearing,
        val anchor: SceneAnchor?,
        val hits: Int,
        val best: Float,
        val measured: Boolean,
    )
    private val tracks = mutableMapOf<Long, Track>()

    @Volatile private var evidence: RoomEvidence? = null

    // Aggregate diagnostics only. No rays, locations, images or object names leave this tracker.
    internal data class FitCounts(val surfaces: Int, val rejected: Int, val duplicates: Int)
    private var refitNeeded = false
    private var surfaces = 0
    private var rejected = 0
    private var duplicates = 0

    @Synchronized
    internal fun fitCounts() = FitCounts(surfaces, rejected, duplicates)

    @Synchronized
    internal fun room(epoch: Int, planes: List<RoomPlane>, mesh: RoomMesh?) {
        if (generation == null) return
        val old = evidence
        if (old == null && planes.isEmpty()) return
        if (old?.epoch == epoch && old.planes == planes && old.mesh === mesh) return
        val next = if (planes.isEmpty()) null else RoomEvidence(epoch, planes, mesh)
        if (old?.footprint != next?.footprint || old?.epoch != next?.epoch || old?.mesh !== next?.mesh) {
            tracks.clear()
            live = null
        }
        // The same MRUK handles can get more accurate outlines while the user walks.
        refitNeeded = tracks.isNotEmpty()
        evidence = next
    }

    @Synchronized
    internal fun begin(generation: Int) {
        clear()
        this.generation = generation
    }

    @Synchronized
    internal fun stop() {
        generation = null
        evidence = null
        refitNeeded = false
        surfaces = 0
        rejected = 0
        duplicates = 0
        tracks.clear()
        live = null
    }

    /** Call on withdrawal or account change. Results still in flight cannot repopulate the history. */
    @Synchronized
    fun clear() {
        stop()
        saved = emptyList()
    }

    /** Newest first. Only tagged frames are retained and only in this process. */
    @Synchronized
    fun history(): List<SceneSnapshot> = saved

    @Synchronized
    fun snapshot(nowNs: Long): SceneSnapshot? =
        live?.let { frame ->
            if (nowNs < frame.timestampNs) return@let null
            if (nowNs - frame.timestampNs <= LIVE_NS) return@let frame
            // Inference stalls do not invalidate a triangulated STAGE point.
            // Never advertise a stale photo or a single-bearing guide as live.
            val fixed = frame.anchors.filter { it.estimated }
            if (fixed.isEmpty()) null else frame.copy(nodes = emptyList(), anchors = frozen(fixed))
        }

    internal fun observe(
        generation: Int,
        timestampNs: Long,
        epoch: Int,
        headPose: RigidPose,
        headFromCamera: RigidPose,
        intrinsics: PinholeIntrinsics,
        tags: List<FrameTag>,
    ) {
        if (this.generation != generation || timestampNs < 0 || epoch < 0) return
        val room = evidence
        if (room != null && room.epoch > epoch) return
        if (!headPose.valid() || !headFromCamera.valid() ||
            intrinsics.width <= 0 || intrinsics.height <= 0 ||
            !intrinsics.fx.isFinite() || !intrinsics.fy.isFinite() || intrinsics.fx <= 0 || intrinsics.fy <= 0 ||
            !intrinsics.cx.isFinite() || !intrinsics.cy.isFinite()) return

        val head = headPose.copy(rotation = headPose.rotation.normalized())
        val camera = CoordinateConversions.cameraPoseInScene(head, headFromCamera)
        if (!camera.valid()) return
        // Camera2 pixels increase down the sensor. Spatial scene Y increases upwards.
        fun ray(x: Double, y: Double) = camera.rotation.rotate(
            Vec3((x * intrinsics.width - intrinsics.cx) / intrinsics.fx,
                (intrinsics.cy - y * intrinsics.height) / intrinsics.fy, 1.0),
        ).unit()

        val observed = tags.take(8).mapNotNull { tag ->
            val box = frozen(tag.bbox)
            if (box.size != 4 || !box.all { it in 0f..1f }) return@mapNotNull null
            val (l, t, r, b) = box.map { it.toDouble() }
            if (l >= r || t >= b) return@mapNotNull null
            val center = ray((l + r) / 2, (t + b) / 2) ?: return@mapNotNull null
            val corners = listOfNotNull(ray(l, t), ray(r, t), ray(r, b), ray(l, b))
            if (corners.size != 4) return@mapNotNull null
            SceneNode(0L, tag.label, tag.confidence, box, center, frozen(corners))
        }
        // In particular, never hold the renderer's snapshot lock while building or querying a mesh.
        val geometry = room?.takeIf { it.epoch == epoch }
        val samples = observed.map {
            if (it.confidence < MIN_SIGHTING || geometry == null) SurfaceSample() else geometry.sample(it, camera)
        }
        synchronized(this) {
            val previous = live
            if (this.generation != generation || room !== evidence ||
                (previous != null && (previous.timestampNs >= timestampNs || previous.epoch > epoch))) return
            if (previous == null || previous.epoch != epoch) {
                tracks.clear()
            } else if (timestampNs - previous.timestampNs > LIVE_NS) {
                tracks.values.removeAll { it.anchor?.estimated != true }
            }
            val nodes = associate(observed, timestampNs, camera, geometry, samples)
            val frame = SceneSnapshot(timestampNs, epoch, head, camera, intrinsics, frozen(nodes))
            live = frame.copy(anchors = frozen(tracks.values.mapNotNull { it.anchor }))
            val last = saved.firstOrNull()
            if (nodes.isNotEmpty() && (last == null || timestampNs - last.timestampNs >= HISTORY_STEP_NS)) {
                saved = frozen(listOf(frame) + saved.take(19))
            }
        }
    }

    /**
     * Compare unit bearings, so head rotation alone leaves the match unchanged. Chord length
     * approximates the angle for small differences. Use the apparent box radius for the gate,
     * reject large translation and size changes, then match each track and detection at most once.
     * Only a second sighting can create a visible marker. A confirmed multi-view centre
     * can be re-identified from another viewpoint, even after turning away and coming back.
     */
    private fun associate(
        observed: List<SceneNode>, now: Long, camera: RigidPose, room: RoomEvidence?, samples: List<SurfaceSample>,
    ): List<SceneNode> {
        val origin = camera.position
        tracks.values.removeAll {
            when {
                it.anchor == null -> now - it.time > TRACK_NS || (origin - it.origin).length() > .8
                !it.anchor.estimated -> now - it.time > GUIDE_NS || (origin - it.origin).length() > .8
                else -> false
            }
        }
        if (refitNeeded && room != null) {
            // Revalidate on the vision worker, even when the newest photo has no hits.
            for (entry in tracks.entries) {
                val track = entry.value
                val held = track.anchor ?: continue
                val refit = room.fit(held, track.origin, track.measured)?.takeIf { it.plausible() }
                if (refit == null) rejected++
                entry.setValue(track.copy(anchor = refit))
            }
            refitNeeded = false
        }
        fun radius(node: SceneNode) = node.cornerRays.maxOf { (it - node.centerRay).length() }
        data class Match(val index: Int, val id: Long, val cost: Double)
        val matches = mutableListOf<Match>()
        for ((index, node) in observed.withIndex()) {
            if (node.confidence < MIN_SIGHTING) continue
            val size = radius(node)
            for ((id, track) in tracks) {
                val old = track.node
                if (old.label != node.label) continue
                val anchor = track.anchor?.takeIf { it.estimated }
                val expected = if (anchor != null) (anchor.center - origin).unit() ?: continue else old.centerRay
                val before = if (anchor == null) radius(old) else {
                    val distance = (anchor.center - origin).length()
                    radius(old) * (anchor.center - track.origin).length() / distance.coerceAtLeast(.1)
                }
                if (minOf(size, before) < 0.4 * maxOf(size, before)) continue
                val offset = (expected - node.centerRay).length()
                val gate = if (anchor != null) (0.4 * (size + before)).coerceIn(.04, .16)
                    else (0.6 * (size + before)).coerceIn(.035, .24)
                if (offset <= gate) matches += Match(index, id, offset + 0.25 * abs(size - before))
            }
        }
        val matched = LongArray(observed.size)
        val used = mutableSetOf<Long>()
        for (match in matches.sortedBy { it.cost }) {
            if (matched[match.index] == 0L && used.add(match.id)) matched[match.index] = match.id
        }
        val nodes = observed.mapIndexed { i, node ->
            val id = if (matched[i] == 0L) nextId++ else matched[i]
            node.copy(id = id)
        }
        for ((index, node) in nodes.withIndex()) {
            if (node.confidence < MIN_SIGHTING) continue
            val track = tracks[node.id]
            val sample = samples[index]
            if (sample.contradicted) {
                rejected++
                tracks.remove(node.id)
                continue
            }
            val reference = track?.reference ?: Bearing(origin, node.centerRay)
            val hits = (track?.hits ?: 0) + 1
            val best = maxOf(track?.best ?: 0f, node.confidence)
            // Repeated weak hits are still weak. Never promote a single photo, even with mesh support.
            val confirmed = hits >= 2 && when {
                sample.front != null -> best >= .50f || (hits >= 3 && best >= .45f)
                else -> best >= .65f || (hits >= 3 && best >= .50f)
            }
            val candidate = if (!confirmed) null else reference.resolve(node, camera, track?.anchor, sample.front)
            val measured = if (candidate === track?.anchor) track?.measured == true else sample.front != null
            val anchor = when {
                candidate == null || !candidate.plausible() -> null
                room == null -> candidate
                else -> room.fit(candidate, origin, measured)?.takeIf { it.plausible() }
            }
            if (candidate != null && anchor == null) rejected++
            if (anchor?.estimated == true) {
                if (tracks.values.any { it.anchor?.duplicates(anchor) == true }) {
                    duplicates++
                    tracks.remove(node.id)
                    continue
                }
                if (sample.front != null && candidate !== track?.anchor) surfaces++
            }
            tracks[node.id] = Track(node, now, origin, reference, anchor, hits, best, measured)
        }
        // Cap both scene geometry and candidate memory. A flood of single-frame false
        // positives cannot evict a confirmed box or reshuffle the other render slots.
        if (tracks.size > MAX_ANCHORS) {
            val confirmed = tracks.values.filter { it.anchor != null }
            if (confirmed.size > MAX_ANCHORS) {
                confirmed.sortedWith(compareBy<Track> { it.anchor?.estimated == true }.thenBy { it.time }).take(confirmed.size - MAX_ANCHORS).forEach { tracks.remove(it.node.id) }
            }
        }
        if (tracks.size > 32) {
            tracks.values.filter { it.anchor == null }.sortedBy { it.time }
                .take(tracks.size - 32).forEach { tracks.remove(it.node.id) }
        }
        return nodes
    }

    private fun SceneAnchor.duplicates(other: SceneAnchor) =
        estimated && id != other.id && label == other.label &&
            (center - other.center).length() < minOf(.18, halfSize.x, other.halfSize.x)

    internal companion object {
        const val MAX_ANCHORS = 12
        private const val MIN_SIGHTING = .40f
        private const val GUIDE_NS = 5_000_000_000L
        private const val LIVE_NS = 1_200_000_000L
        private const val TRACK_NS = 2_500_000_000L
        private const val HISTORY_STEP_NS = 1_000_000_000L
    }
}
