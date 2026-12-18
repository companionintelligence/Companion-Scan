package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.FrameTag

/**
 * Only queued keyframes (or written local frames) leave a mark. This is a short, in-memory
 * record of capture, independent of the preview detector and of server acknowledgement.
 * No photos, labels, or spatial data from Space Setup cross this thread boundary.
 */
internal class CaptureTrail {
    private var generation: Int? = null
    private var epoch = -1
    private var frames: List<TrailFrame> = emptyList()

    @Synchronized
    fun begin(generation: Int) {
        stop()
        this.generation = generation
    }

    @Synchronized
    fun stop() {
        generation = null
        epoch = -1
        frames = emptyList()
    }

    @Synchronized
    fun snapshot(currentEpoch: Int): List<TrailFrame> {
        if (currentEpoch > epoch) {
            epoch = currentEpoch
            frames = emptyList()
        }
        return if (currentEpoch == epoch) frames else emptyList()
    }

    @Synchronized
    fun accept(
        generation: Int, timestampNs: Long, epoch: Int, camera: RigidPose,
        lens: PinholeIntrinsics?, tags: List<FrameTag>, hasLensPose: Boolean,
    ) {
        if (this.generation != generation || timestampNs < 0 || epoch < 0 || epoch < this.epoch) return
        val previous = snapshot(epoch)
        if (timestampNs <= (previous.lastOrNull()?.timestampNs ?: -1L) ||
            !camera.isFinite() || camera.position.length() >= 1000 || camera.rotation.norm() !in 0.5..1.5) return
        val pose = camera.copy(rotation = camera.rotation.normalized())
        val frame = miniature(timestampNs, pose, lens?.takeIf { hasLensPose }, tags)
        frames = previous.takeLast(MAX_FRAMES - 1) + frame
    }

    companion object {
        const val MAX_FRAMES = 64
    }
}

/** STAGE coordinates. Image dots lie *on the miniature image*, never at an invented distance. */
internal class TrailFrame(
    val timestampNs: Long,
    val origin: Vec3,
    val outline: List<Vec3>,
    val imageDots: List<Vec3>,
    val rays: List<Vec3>,
)

private fun miniature(time: Long, pose: RigidPose, lens: PinholeIntrinsics?, tags: List<FrameTag>): TrailFrame {
    val p = pose.position
    // A small diamond marks the head position if the extrinsics or image calibration are unavailable.
    if (lens == null || lens.width <= 0 || lens.height <= 0 ||
        lens.cx !in 0.0..lens.width.toDouble() || lens.cy !in 0.0..lens.height.toDouble() ||
        lens.fx / lens.width !in 0.1..10.0 || lens.fy / lens.height !in 0.1..10.0) {
        val x = pose.rotation.rotate(Vec3.X) * .014
        val y = pose.rotation.rotate(Vec3.Y) * .014
        return TrailFrame(time, p, listOf(p, p + x, p + x + y, p + y, p), emptyList(), emptyList())
    }
    // Preserve the actual image aspect and optical centre. Keep width and height under eight cm.
    val scale = minOf(.055, .08 * lens.fx / lens.width, .08 * lens.fy / lens.height)
    fun point(u: Double, v: Double) = pose.transformPoint(Vec3(
        (u * lens.width - lens.cx) / lens.fx, (lens.cy - v * lens.height) / lens.fy, 1.0,
    ) * scale)
    val a = point(0.0, 0.0)
    val b = point(1.0, 0.0)
    val c = point(1.0, 1.0)
    val d = point(0.0, 1.0)
    // Walk all eight edges in one stroke and return to the optical centre for the next connector.
    val outline = listOf(p, a, b, c, d, a, b, p, c, d, p)
    val dots = tags.take(2).map { tag ->
        val (l, t, r, bottom) = tag.bbox
        point((l + r) * .5, (t + bottom) * .5)
    }
    val rays = if (dots.isEmpty()) listOf(pose.rotation.rotate(Vec3.Z))
        else dots.map { val delta = it - p; delta * (1.0 / delta.length()) }
    return TrailFrame(time, p, outline, dots, rays)
}

internal data class TrailDrawing(
    val paths: List<List<Vec3>>,
    val imageDots: List<Vec3>,
    val surfaceDots: List<Vec3>,
)

/**
 * Render thread only. A surface dot means that the centre ray of a tag (or an untagged
 * camera's optical axis) intersected a mapped polygon. It does not measure the distance to an object.
 * Intersect each newly observed frame once, never at the display refresh rate.
 */
internal class TrailView {
    private data class Hit(val plane: Long, val at: Vec3)
    private val hits = LinkedHashMap<TrailFrame, List<Hit>>()

    fun clear() = hits.clear()

    private fun intersections(frame: TrailFrame, planes: List<RoomPlane>): List<Hit> =
        frame.rays.mapNotNull { ray ->
            var nearest = 12.0
            var hit: Hit? = null
            for (plane in planes) {
                if (plane.extentOnly) continue
                val distance = intersection(plane.corners, frame.origin, ray) ?: continue
                if (distance < nearest) {
                    nearest = distance
                    hit = Hit(plane.id, frame.origin + ray * distance)
                }
            }
            hit
        }

    fun draw(frames: List<TrailFrame>, planes: List<RoomPlane>, eye: Vec3): TrailDrawing {
        // Forget mapped points immediately when room access goes away. A new epoch or
        // recording supplies fresh frame objects even when it starts at the same position.
        val planeIds = planes.filterNot { it.extentOnly }.mapTo(HashSet()) { it.id }
        hits.keys.retainAll(frames.toHashSet())
        hits.entries.removeAll { (_, dots) -> dots.any { it.plane !in planeIds } }
        if (planeIds.isNotEmpty()) {
            for (frame in frames.takeLast(2)) hits.getOrPut(frame) { intersections(frame, planes) }
        }

        val paths = mutableListOf<MutableList<Vec3>>()
        val imageDots = mutableListOf<Vec3>()
        var last: TrailFrame? = null
        for (frame in frames.asReversed()) {
            // Leave a clear bubble around the wearer, including when walking back through the trail.
            if ((frame.origin - eye).length() < .45) {
                last = null
                continue
            }
            val prior = last
            if (prior != null && (prior.origin - frame.origin).length() < .075 &&
                (prior.outline[1] - prior.origin - (frame.outline[1] - frame.origin)).length() < .025) continue

            val link = if (prior == null) Vec3.ZERO else prior.origin - frame.origin
            val length = link.length()
            val connect = prior != null && length in .002..1.25 &&
                prior.timestampNs - frame.timestampNs <= 3_000_000_000L &&
                (frame.origin + link * ((eye - frame.origin).dot(link) / link.dot(link)).coerceIn(0.0, 1.0) - eye).length() >= .35
            if (!connect) {
                if (paths.size >= MAX_PATHS) break
                paths.add(mutableListOf())
            }
            paths.last().addAll(frame.outline)
            if (imageDots.size < MAX_DOTS) imageDots.addAll(frame.imageDots.take(MAX_DOTS - imageDots.size))
            last = frame
        }
        val surfaceDots = mutableListOf<Vec3>()
        for (frame in frames.asReversed()) {
            for (hit in hits[frame].orEmpty()) {
                if (surfaceDots.size >= MAX_DOTS) break
                if ((hit.at - eye).length() >= .45 && surfaceDots.none { (it - hit.at).length() < .08 }) {
                    surfaceDots.add(hit.at)
                }
            }
        }
        return TrailDrawing(paths, imageDots, surfaceDots)
    }

    companion object {
        const val MAX_PATHS = 6
        const val MAX_DOTS = 16
    }
}
