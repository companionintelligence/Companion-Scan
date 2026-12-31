package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.WalkMode

/** How a walk ended, or one stretch of its tracking. A withdrawal and a sign-out are not here: they keep no map. */
internal enum class WalkEnd(private val why: String? = null) {
    STOP,

    /** Android paused the activity: the headset came off, or the wearer left the app. */
    PAUSED("The walk ended when Scan was paused."),

    /** A new stage origin ended a walk with a reviewed room. The panel's headline says so. */
    TRACKING,

    /** A new stage origin in any other walk, which goes on: what follows cannot share a map with what came before. */
    NEW_ORIGIN("Tracking was reset, so a new map begins.");

    fun says(outcome: String) = listOfNotNull(why, outcome).joinToString(" ")

    /**
     * What becomes of the map, for the panel. Null when there is nothing to say: the mode keeps no map.
     * [earlier] when a tracking reset during this walk left a map of the part before it.
     */
    fun outcome(mode: WalkMode, map: WalkMap, earlier: Boolean): MapOutcome? = when {
        !mode.keepsMap -> null
        map.boxes.isNotEmpty() || map.planes.isNotEmpty() -> MapOutcome(true, says("Saving local map…"))
        this == NEW_ORIGIN -> null
        earlier -> MapOutcome(false, says("Nothing was found after tracking was reset. The map from before the reset is kept."))
        else -> MapOutcome(false, says("No local map saved. Move around objects or load a room first."))
    }
}

internal data class MapOutcome(val save: Boolean, val text: String)

/** The maps that tracking resets have split off the walk that is on, less those that could not be written. Main thread only. */
internal class SplitMaps {
    private var count = 0
    val any get() = count > 0

    /** A new walk begins, or the wearer deletes the maps. */
    fun clear() { count = 0 }

    fun writing(end: WalkEnd) { if (end == WalkEnd.NEW_ORIGIN) count++ }

    /** Whether to say what became of the map. A walk that has ended since a reset keeps its own message, unless the file failed. */
    fun written(end: WalkEnd, saved: Boolean, capturing: Boolean): Boolean {
        if (end != WalkEnd.NEW_ORIGIN) return true
        if (!saved && count > 0) count--
        return capturing || !saved
    }
}

/** What one local map holds: boxes and suggested names by box id, the last room outline read, all from stage origin [epoch]. */
internal class WalkMap(
    val boxes: List<SceneAnchor>, val names: Map<Long, String>, val planes: List<RoomPlane>, val epoch: Int,
)

/** A located thing. [ids] are the trackers that found it, newest first. A name or a hand edit belongs to one of them. */
internal data class FoundThing(val anchor: SceneAnchor, val ids: List<Long>)

internal class FoundThings(private val things: List<FoundThing>, private val planes: List<RoomPlane>, private val epoch: Int) {
    /** Hand edits come first and replace the thing they were made from, under whichever id that was. */
    fun map(editor: BoxEditor?, names: Map<Long, String>, roomAllowed: Boolean): WalkMap {
        val edited = editor?.originals.orEmpty()
        val detected = things.filter { thing -> thing.ids.none { it in edited } }.map { it.anchor }
        val named = things.mapNotNull { thing ->
            thing.ids.firstNotNullOfOrNull { names[it] }?.let { thing.anchor.id to it }
        }
        return WalkMap(
            (editor?.merged(detected) ?: detected).filterNot { it.uncertain },
            names + named, if (roomAllowed) planes else emptyList(), epoch,
        )
    }
}

/**
 * What the live tracker has let go of. The overlay shows the [SceneGraph.MAX_ANCHORS] things seen last, and only those of the
 * room the wearer is in, but the map of a walk is for all of it. These are never matched against a photo or drawn, and a new
 * stage origin starts over. SceneGraph's lock guards every call.
 */
internal class EarlierThings {
    /** [next] is the first tracker id given out after this was let go: nothing older can be another look at it. */
    private class Left(val thing: FoundThing, val next: Long, val held: Boolean = false)

    private var epoch = -1
    private var left = emptyList<Left>()
    private var planes = emptyList<RoomPlane>()

    fun clear() {
        epoch = -1
        left = emptyList()
        planes = emptyList()
    }

    /** False for a late result from an earlier origin. It must not bring that one back. */
    private fun reached(epoch: Int): Boolean {
        if (epoch > this.epoch) {
            clear()
            this.epoch = epoch
        }
        return epoch == this.epoch
    }

    /** Losing tracking empties the room map, often just before a pause. The last outline stays good for this origin. */
    fun room(epoch: Int, outline: List<RoomPlane>) {
        if (reached(epoch) && outline.isNotEmpty()) planes = outline
    }

    fun leave(epoch: Int, anchor: SceneAnchor, next: Long) {
        if (reached(epoch)) left = left.adding(anchor, next).takeLast(MAX_THINGS)
    }

    /** The tracker holds [id] again, or has just refused it. From here on only the tracker's word counts. */
    fun back(id: Long) {
        left = left.map { if (id in it.thing.ids) Left(it.thing, it.next, held = true) else it }
    }

    fun found(epoch: Int, live: List<SceneAnchor>, next: Long): FoundThings {
        if (!reached(epoch)) return FoundThings(emptyList(), emptyList(), epoch)
        val all = live.fold(left) { things, anchor -> things.adding(anchor, next) }
        return FoundThings(all.filterNot { it.held }.map { it.thing }, planes, epoch)
    }

    /** Adds [anchor], or updates the thing it is another look at. A weaker look never replaces a certain one. */
    private fun List<Left>.adding(anchor: SceneAnchor, next: Long): List<Left> {
        val was = firstOrNull { anchor.id in it.thing.ids } ?: filter {
            !it.held && anchor.id >= it.next && it.thing.anchor.label == anchor.label && it.off(anchor) <= SAME_THING_M
        }.minByOrNull { it.off(anchor) }
        val best = was?.thing?.anchor?.takeIf { anchor.uncertain && !it.uncertain } ?: anchor
        val ids = (listOf(anchor.id) + was?.thing?.ids.orEmpty()).distinct()
        return filterNot { it === was } + Left(FoundThing(best, ids), next)
    }

    private fun Left.off(anchor: SceneAnchor) = (thing.anchor.center - anchor.center).length()

    private companion object {
        /** DEDUP_RADIUS_M of the web scanner (src/spatial/resolver.ts): two sightings of one kind this close are one thing. */
        const val SAME_THING_M = .4
        const val MAX_THINGS = 1_000
    }
}
