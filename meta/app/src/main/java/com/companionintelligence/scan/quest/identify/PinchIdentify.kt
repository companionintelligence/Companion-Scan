package com.companionintelligence.scan.quest.identify

import com.companionintelligence.scan.quest.capture.CropRefusal

/** What the card by a pinched object says: a title, a line under it, and where it comes from. */
data class ObjectCard(val objectId: Long, val title: String, val body: String? = null, val footer: String? = null)

/**
 * Main thread only. What pinch-identify knows about this walk's objects, by their anchor id, and the one request in
 * flight. A named object is not asked about again. [clear] drops everything at the end of a walk, on a new tracking
 * origin and on a change of server or sign-in, after which a reply to an older ticket changes nothing.
 */
internal class PinchIdentify {
    private sealed interface Entry {
        /** Waiting for the wearer's yes on the menu. */
        object OnMenu : Entry
        /** Waiting for a clear picture, which has not left the headset. */
        data class Looking(val host: String) : Entry
        data class Asking(val host: String) : Entry
        data class Named(val name: String, val fact: String?, val host: String) : Entry
        /** [receivedBy]: the host that answered, so it has the picture; null when none did. */
        data class Failed(val message: String, val receivedBy: String? = null) : Entry
    }

    private class Active(val objectId: Long, val ticket: Int, val startedMs: Long, val waitMs: Long) {
        var sent = false
    }

    private val entries = mutableMapOf<Long, Entry>()
    private var active: Active? = null
    private var tickets = 0

    /** Names by anchor id, for the captions. */
    var names: Map<Long, String> = emptyMap()
        private set

    /** The name and fact of an object the server has named. */
    fun named(objectId: Long): Pair<String, String?>? = (entries[objectId] as? Entry.Named)?.let { it.name to it.fact }

    fun askOnMenu(objectId: Long) {
        if (entries[objectId] !is Entry.Named) entries[objectId] = Entry.OnMenu
    }

    /** "Not now": the object shows nothing more. */
    fun forget(objectId: Long) {
        if (entries[objectId] == Entry.OnMenu) entries.remove(objectId)
    }

    /**
     * The ticket of a new request to name [objectId] with the server at [host], or null when none starts: it is named
     * already, or a request is in flight (another object's pinch then says to wait). [cropWaitNs] is how long its crop
     * request looks for a clear picture.
     */
    fun start(objectId: Long, host: String, nowMs: Long, cropWaitNs: Long = CROP_WAIT_NS): Int? {
        if (entries[objectId] is Entry.Named) return null
        val busy = active
        if (busy != null) {
            if (busy.objectId != objectId) entries[objectId] = Entry.Failed(BUSY)
            return null
        }
        entries[objectId] = Entry.Looking(host)
        active = Active(objectId, ++tickets, nowMs, cropWaitNs / 1_000_000 + PICTURE_GRACE_MS)
        return tickets
    }

    fun current(ticket: Int) = active?.ticket == ticket

    /** The picture is about to leave the headset. False when the request is no longer this one. */
    fun sending(ticket: Int): Boolean {
        val request = active?.takeIf { it.ticket == ticket } ?: return false
        val looking = entries[request.objectId] as? Entry.Looking ?: return false
        request.sent = true
        entries[request.objectId] = Entry.Asking(looking.host)
        return true
    }

    fun refused(ticket: Int, reason: CropRefusal) = failed(ticket, message(reason))

    fun failed(ticket: Int, message: String, receivedBy: String? = null) =
        finish(ticket) { Entry.Failed(message, receivedBy) }

    fun named(ticket: Int, name: String, fact: String?, host: String) = finish(ticket) { Entry.Named(name, fact, host) }

    /** A picture that was never taken, because no frame came to take it from. */
    fun expire(nowMs: Long): Boolean {
        val request = active ?: return false
        if (request.sent || nowMs - request.startedMs < request.waitMs) return false
        refused(request.ticket, CropRefusal.NOT_SEEN)
        return true
    }

    fun clear() {
        entries.clear()
        active = null
        names = emptyMap()
    }

    /** The card for the selected object. */
    fun card(objectId: Long?): ObjectCard? {
        val id = objectId ?: return null
        return when (val entry = entries[id] ?: return null) {
            Entry.OnMenu -> ObjectCard(id, "Identify it?", "Answer on the menu in front of you.")
            is Entry.Looking -> ObjectCard(id, "Identifying…", "Keep looking at it, with your hands off to the side.",
                if (entry.host == LOCAL) "On this headset" else "A picture of it goes to ${entry.host}; its vision model may be on another computer")
            is Entry.Asking -> if (entry.host == LOCAL) ObjectCard(id, "Identifying…", "On this headset") else ObjectCard(id, "Identifying…", "A picture of it was sent.",
                "To ${entry.host}; its vision model may be on another computer")
            is Entry.Named -> ObjectCard(id, entry.name, entry.fact, if (entry.host == LOCAL) "Local suggestion · check the name" else "From your Scan server, ${entry.host}")
            is Entry.Failed -> ObjectCard(id, "Not identified", entry.message,
                entry.receivedBy?.let { "Your Scan server, $it, got the picture." })
        }
    }

    private fun finish(ticket: Int, entry: () -> Entry) {
        val request = active?.takeIf { it.ticket == ticket } ?: return
        active = null
        // The objects pinched meanwhile were told to wait for this one.
        entries.values.removeAll { it == Entry.Failed(BUSY) }
        entries[request.objectId] = entry()
        names = entries.mapNotNull { (id, it) -> (it as? Entry.Named)?.let { named -> id to named.name } }.toMap()
    }

    companion object {
        const val LOCAL = "<device>"
        /** How much longer than its crop request's wait a request with no picture ends, so that the crop speaks first. */
        private const val PICTURE_GRACE_MS = 3_000L

        /** How long a crop request looks for a clear picture. */
        const val CROP_WAIT_NS = 5_000_000_000L

        /** The same for the first picture after a yes, while the wearer is still looking at the menu, hands up. */
        const val CONSENT_CROP_WAIT_NS = 12_000_000_000L

        const val BUSY = "Still asking about another object. Pinch this one again shortly."

        fun message(reason: CropRefusal) = when (reason) {
            CropRefusal.PERSON -> "A person or your hand may be in view, so nothing was sent. " +
                "Pinch, then move your hands aside where you can see them."
            CropRefusal.NOT_SEEN -> "Look straight at it and pinch again."
            CropRefusal.TOO_SMALL -> "Move closer and pinch again."
            CropRefusal.UNCHECKED -> "This headset could not check for people, so nothing was sent."
            CropRefusal.FAILED -> "The picture could not be taken. Pinch again."
        }
    }
}
