package com.companionintelligence.scan.quest.capture

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.vision.PixelRegion
import kotlin.math.abs

/**
 * Where the wearer's hands were over the last few seconds, on the camera frames' clock, so that a frame can be checked
 * against where they were when it was taken ([CropRequest]). A hand that tracking loses stays where it was last seen
 * until it is tracked again: lost in front of the camera, it may well still be there. Written on the main thread, read
 * on the vision thread.
 */
internal class HandTrace {
    /** A hand's place at one moment; [lost] when it was last tracked there and has not been since. */
    private data class Place(val at: Vec3, val lost: Boolean)

    private val samples = ArrayDeque<Pair<Long, List<Place>>>()
    private var origin = -1
    private val last = arrayOfNulls<Vec3>(2)
    private val lostSinceNs = arrayOfNulls<Long>(2)

    /** One moment's hands, in the scene of tracking origin [epoch]; null for a side that is not tracked then. */
    @Synchronized
    fun add(epoch: Int, timeNs: Long, left: Vec3?, right: Vec3?) {
        // A new origin moves the scene, so earlier places mean nothing in it.
        if (epoch != origin) {
            clear()
            origin = epoch
        }
        val places = listOf(left, right).mapIndexedNotNull { side, at ->
            if (at != null) {
                last[side] = at
                lostSinceNs[side] = null
                return@mapIndexedNotNull Place(at, lost = false)
            }
            val place = last[side] ?: return@mapIndexedNotNull null
            val since = lostSinceNs[side] ?: timeNs.also { lostSinceNs[side] = it }
            if (timeNs - since > LOST_KEEP_NS) {
                last[side] = null
                return@mapIndexedNotNull null
            }
            Place(place, lost = true)
        }
        samples.addLast(timeNs to places)
        while (samples.first().first < timeNs - KEEP_NS) samples.removeFirst()
    }

    /**
     * Whether a hand may show in [region] of a frame taken at [timeNs] from [camera] through [lens]. A hand that was
     * lost counts against the whole frame while its last place is in it, since it may have moved; one carried along
     * after the wearer has turned from that place is not covered. Null when nothing was recorded around [timeNs].
     */
    @Synchronized
    fun shows(timeNs: Long, camera: RigidPose, lens: PinholeIntrinsics, region: PixelRegion): Boolean? {
        val near = samples.filter { abs(it.first - timeNs) <= WINDOW_NS }
        if (near.isEmpty()) return null
        val whole = PixelRegion(0, 0, lens.width, lens.height)
        return near.any { (_, places) ->
            places.any { ObjectCrop.handShows(it.at, camera, lens, if (it.lost) whole else region) }
        }
    }

    @Synchronized
    fun clear() {
        samples.clear()
        last.fill(null)
        lostSinceNs.fill(null)
    }

    internal companion object {
        private const val WINDOW_NS = 250_000_000L
        private const val KEEP_NS = 3_000_000_000L
        /** Long past a crop request's wait; a hand lost for longer is taken to be gone. */
        private const val LOST_KEEP_NS = 30_000_000_000L
    }
}
