package com.companionintelligence.scan.quest.identify

import com.companionintelligence.scan.quest.ControlPanel
import com.companionintelligence.scan.quest.ScanConsent
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.capture.CropRequest
import com.companionintelligence.scan.quest.capture.CropResult
import com.companionintelligence.scan.quest.upload.Described
import okhttp3.HttpUrl.Companion.toHttpUrl

/**
 * Pinch-identify, from a pinched object to its name: the consent question, the picture, the walk's server and the card.
 * A picture is asked for and sent only once the walk's server and account have a yes for it, and both are checked again
 * as it goes. Main thread only; what comes back on another thread is posted to it ([Headset.post]).
 */
internal class IdentifyFlow(private val headset: Headset, private val consent: ScanConsent) {
    /** What the flow needs of the headset, which the tests stand in for. */
    interface Headset {
        val local: Boolean get() = false
        fun nameHere(jpeg: ByteArray, done: (String?) -> Unit): () -> Unit = { }
        val identifyOn: Boolean
        val capturing: Boolean
        val page: ControlPanel.Page
        fun show(page: ControlPanel.Page)
        /** The server and account the walk's frames go to; null when no walk goes to a server. */
        fun walkOwner(): SentAs?
        fun requestCrop(request: CropRequest)
        fun cancelCrop()
        /** Sends the picture to be named, and returns what cancels that. [done] may run on any thread. */
        fun send(owner: SentAs, kind: String, jpeg: ByteArray, done: (Described) -> Unit): () -> Unit
        fun post(task: () -> Unit)
        fun uptimeMs(): Long
        fun elapsedRealtimeNs(): Long
    }

    /** A pinched object waiting for the consent page's answer, and the page the question interrupted. */
    private class Ask(val owner: SentAs, val objectId: Long, val kind: String, val from: ControlPanel.Page)

    private val objects = PinchIdentify()
    private var asking: Ask? = null
    /** "Not now" holds until the app is next opened, or the setting is turned on again. */
    private var declined = false
    private var cancelSend: (() -> Unit)? = null

    /** The server the consent page names while it asks; null otherwise. */
    val askingServer: String? get() = asking?.owner?.server

    /** Names by anchor id, for the captions. */
    val names: Map<Long, String> get() = objects.names

    fun named(objectId: Long) = objects.named(objectId)

    fun card(objectId: Long?) = objects.card(objectId)

    /**
     * A detected object pinched, or picked with a trigger. [kind] is what it was detected as; null for a box with no
     * such kind, such as one made or changed by hand, which keeps the wearer's own words.
     */
    fun pinched(objectId: Long, kind: String?) {
        if (!headset.identifyOn || !headset.capturing || kind == null) return
        // The box editor picks a box to change it, not to ask about it.
        if (headset.page == ControlPanel.Page.EDIT || objects.named(objectId) != null) return
        if (headset.local) {
            val ticket = objects.start(objectId, PinchIdentify.LOCAL, headset.uptimeMs()) ?: return
            headset.requestCrop(CropRequest(objectId, headset.elapsedRealtimeNs() + PinchIdentify.CROP_WAIT_NS) { crop ->
                headset.post {
                    if (!objects.current(ticket) || !headset.capturing || !headset.local) return@post
                    when (crop) {
                        is CropResult.Refused -> objects.refused(ticket, crop.reason)
                        is CropResult.Picture -> if (objects.sending(ticket)) {
                            cancelSend = headset.nameHere(crop.jpeg) { name ->
                                headset.post finish@{
                                    if (!objects.current(ticket) || !headset.capturing || !headset.local) return@finish
                                    cancelSend = null
                                    if (name == null) objects.failed(ticket, "Check the Gemma download and device memory in Settings.")
                                    else objects.named(ticket, name, null, PinchIdentify.LOCAL)
                                }
                            }
                        }
                    }
                }
            })
            return
        }
        val owner = headset.walkOwner() ?: return
        if (consent.isGranted(owner.server, owner.consentAccount)) return begin(owner, objectId, kind)
        if (declined) return
        asking?.let { objects.forget(it.objectId) }
        asking = Ask(owner, objectId, kind, asking?.from ?: headset.page)
        objects.askOnMenu(objectId)
        headset.show(ControlPanel.Page.CONSENT)
    }

    /** The consent page's answer. False when the question on it was not this one's. */
    fun answered(allowed: Boolean): Boolean {
        val ask = asking ?: return false
        asking = null
        headset.show(ask.from)
        if (!allowed) {
            declined = true
            objects.forget(ask.objectId)
            return true
        }
        consent.grant(ask.owner.server, ask.owner.consentAccount)
        // The wearer is still at the menu, hands up, so this first picture has longer.
        begin(ask.owner, ask.objectId, ask.kind, PinchIdentify.CONSENT_CROP_WAIT_NS)
        return true
    }

    /** Once a tick: a question whose page was left is dropped, and a picture that no frame gave ends. */
    fun tick() {
        asking?.let {
            if (headset.page != ControlPanel.Page.CONSENT) {
                asking = null
                objects.forget(it.objectId)
            }
        }
        if (objects.expire(headset.uptimeMs())) headset.cancelCrop()
    }

    /** The end of a walk or a new tracking origin: nothing waits, nothing more goes, and the names go. */
    fun reset() {
        objects.clear()
        headset.cancelCrop()
        cancelSend?.invoke()
        cancelSend = null
        if (asking == null) return
        asking = null
        if (headset.page == ControlPanel.Page.CONSENT) headset.show(ControlPanel.Page.MAIN)
    }

    /** Off forgets every yes, as Withdraw does, so turning it on again asks again. */
    fun settingChanged(on: Boolean) {
        if (on) declined = false else withdrawn()
    }

    /** Withdraw: every yes to sending pictures is forgotten, and anything under way stops. */
    fun withdrawn() {
        consent.forgetAll()
        reset()
    }

    private fun begin(owner: SentAs, objectId: Long, kind: String, waitNs: Long = PinchIdentify.CROP_WAIT_NS) {
        val host = owner.server.toHttpUrl().host
        val ticket = objects.start(objectId, host, headset.uptimeMs(), waitNs) ?: return
        val deadline = headset.elapsedRealtimeNs() + waitNs
        headset.requestCrop(CropRequest(objectId, deadline) { result ->
            headset.post { taken(owner, ticket, host, kind, result) }
        })
    }

    private fun taken(owner: SentAs, ticket: Int, host: String, kind: String, result: CropResult) {
        if (!objects.current(ticket)) return
        val picture = when (result) {
            is CropResult.Picture -> result
            is CropResult.Refused -> return objects.refused(ticket, result.reason)
        }
        // The walk's server, its sign-in and the yes are checked again as the picture goes: any may have changed.
        if (headset.walkOwner() != owner || !consent.isGranted(owner.server, owner.consentAccount)) {
            objects.failed(ticket, "The walk's server changed, so nothing was sent.")
            return
        }
        if (!objects.sending(ticket)) return
        cancelSend = headset.send(owner, kind, picture.jpeg) { reply -> headset.post { replied(ticket, host, reply) } }
    }

    private fun replied(ticket: Int, host: String, reply: Described) {
        if (!objects.current(ticket)) return
        cancelSend = null
        when (reply) {
            is Described.Named -> objects.named(ticket, reply.name, reply.fact, host)
            is Described.Failed -> objects.failed(ticket, reply.message, host.takeIf { reply.received })
        }
    }
}
