package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.angleBetween

/**
 * Picks keyframes the way the web client's KeyframeStreamer does (src/capture/keyframes.ts), with its numbers: no more
 * often than [minIntervalNs] (1200 ms), and only once the camera has moved [minTranslationM] (0.30 m) or turned
 * [minRotationDeg] (20°) since the last keyframe, by the same rotation measure (angleBetween, 2·acos|q1·q2|).
 *
 * Room walks use tighter spacing for the first 1,200 queued images, matching DENSE_KEYFRAME_CADENCE and
 * DENSE_KEYFRAMES_PER_SESSION in src/capture/keyframes.ts: the whole of an ordinary walk. Afterwards use the slower
 * defaults to conserve the 2,000-frame session budget.
 * Queue pressure and the minimum interval still gate both passes.
 *
 * Two web gates have no counterpart here. The web skips frames while its AR runtime says tracking is unusable; the
 * Spatial SDK gives the app no tracking state, only the viewer pose. The web scales a frame down to a 1280-pixel long
 * edge; the passthrough stream is chosen at 1280×960 (PassthroughCamera.WANTED_WIDTH), so a frame already is that, and a
 * camera that offers only a larger size sends it as it is, with the warning the panel shows.
 *
 * Thread-safe: the camera thread asks [shouldCopy] before copying a frame, and the processing thread makes
 * the decision with the frame's own interpolated pose.
 */
class KeyframeSelector(
    private val minIntervalNs: Long = 1_200_000_000L,
    private val minTranslationM: Double = 0.30,
    private val minRotationDeg: Double = 20.0,
) {
    private var lastTimeNs: Long? = null
    private var lastPose: RigidPose? = null
    private var lastProbeNs: Long? = null

    @Synchronized
    fun intervalElapsed(realtimeNs: Long, dense: Boolean = false): Boolean {
        val last = lastTimeNs ?: return true
        return realtimeNs - last >= (if (dense) 450_000_000L else minIntervalNs)
    }

    /** Skip the multi-MB YUV copy when this frame's own pose already rules it out.
     * If tracking lags behind the camera, let one worker wait for a pose per wait
     * window. A frame with a known pose never waits for that probe interval. */
    @Synchronized
    fun shouldCopy(realtimeNs: Long, pose: RigidPose?, dense: Boolean = false): Boolean {
        if (!intervalElapsed(realtimeNs, dense)) return false
        if (pose != null) return qualifies(pose, dense)
        lastProbeNs?.let { if (realtimeNs - it < POSE_WAIT_NS) return false }
        lastProbeNs = realtimeNs
        return true
    }

    private fun qualifies(pose: RigidPose, dense: Boolean): Boolean =
        pose.isFinite() && pose.rotation.norm() in 0.5..1.5 && (lastPose?.let { moved(it, pose, dense) } ?: true)

    /** True, and remembered as the last keyframe, when a frame at [realtimeNs] with camera pose [pose] qualifies. */
    @Synchronized
    fun take(realtimeNs: Long, pose: RigidPose, dense: Boolean = false): Boolean {
        if (!intervalElapsed(realtimeNs, dense) || !qualifies(pose, dense)) return false
        lastTimeNs = realtimeNs
        lastPose = pose
        return true
    }

    /** Retry a failed encoding even if the wearer holds still. Keep the interval to avoid retrying on every frame. */
    @Synchronized
    fun retryAfterEncodingFailure(realtimeNs: Long) {
        if (lastTimeNs == realtimeNs) lastPose = null
    }

    @Synchronized
    fun reset() {
        lastTimeNs = null
        lastPose = null
        lastProbeNs = null
    }

    companion object {
        internal const val POSE_WAIT_NS = 120_000_000L
        fun denseForRoom(queued: Int): Boolean = queued in 0 until 1_200
    }

    private fun moved(a: RigidPose, b: RigidPose, dense: Boolean): Boolean {
        if ((b.position - a.position).length() >= (if (dense) .15 else minTranslationM)) return true
        return Math.toDegrees(angleBetween(a.rotation, b.rotation)) >= (if (dense) 10.0 else minRotationDeg)
    }
}

/** Lets one frame through every [periodNs] (the local dataset records at a fixed rate, like OpenQuestCapture). */
class RateGate(private val periodNs: Long) {
    private var nextNs: Long? = null

    @Synchronized
    fun due(realtimeNs: Long): Boolean {
        val next = nextNs
        if (next != null && realtimeNs < next) return false
        nextNs = realtimeNs + periodNs
        return true
    }

    @Synchronized
    fun reset() {
        nextNs = null
    }
}
