package com.companionintelligence.scan.quest

import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup

/**
 * A real fingertip selection from Interaction SDK can be lost before PanelInputListener
 * produces a MotionEvent. Android always owns the gesture if it receives any part of it.
 * Never turn proximity, a ray, a hover or a single edge into a click.
 */
internal class PanelContact(
    private val clockMs: () -> Long,
    private val log: (String) -> Unit,
) {
    enum class Edge { SELECT, MOVE, RELEASE, LEAVE, CANCEL }

    private class Press(val source: Long, val button: View, val label: CharSequence?, val time: Long) {
        var released = false
    }

    private var pending: Press? = null
    private val bounds = Rect()
    private var lastAndroid: Long? = null
    private var recoveredAt = Long.MIN_VALUE
    private var lateGesture = false
    val active: Boolean get() = pending?.let { clockMs() - it.time in 0..MAX_CONTACT_MS } == true

    fun reset() { pending = null }

    /** The virtual display may deliver an entire gesture after a recovered press
     * has changed pages. Compare the originating event's uptime, not arrival time. */
    fun consumeLateEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) lateGesture = event.eventTime <= recoveredAt
        if (lateGesture) {
            if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
                lateGesture = false
            }
            return true
        }
        lastAndroid = clockMs()
        reset()
        return false
    }

    private fun hit(root: ViewGroup, view: View, u: Float, v: Float): Boolean {
        if (!view.isShown || !view.isEnabled || !view.isClickable || view.isPressed ||
            !root.isAttachedToWindow || root.isLayoutRequested || view.rootView !== root.rootView ||
            !(u in 0f..1f && v in 0f..1f)) return false
        bounds.set(0, 0, view.width, view.height)
        root.offsetDescendantRectToMyCoords(view, bounds)
        return bounds.contains((u * root.width).toInt(), (v * root.height).toInt())
    }

    /** Only fixed, explicitly opted-in buttons are passed here. Never scrollable rows. */
    fun event(
        root: ViewGroup, source: Long, edge: Edge, u: Float, v: Float,
        buttons: () -> List<View>,
    ) {
        val now = clockMs()
        val tap = pending
        if (edge == Edge.SELECT) {
            reset()
            if ((tap != null && !tap.released && now - tap.time in 0..MAX_CONTACT_MS) ||
                lastAndroid?.let { now - it in 0..DELIVERY_MS } == true) return
            val button = buttons().singleOrNull { hit(root, it, u, v) } ?: return
            pending = Press(source, button, button.contentDescription, now)
            return
        }
        if (tap == null || tap.source != source) return
        if (edge == Edge.CANCEL) return reset()
        if (tap.released) return // The normal unhover after lifting is not a cancellation.
        if (edge == Edge.LEAVE || now - tap.time !in 0..MAX_CONTACT_MS ||
            tap.label != tap.button.contentDescription || !hit(root, tap.button, u, v)) return reset()
        if (edge != Edge.RELEASE) return
        tap.released = true
        // Let queued Android DOWN/UP or CANCEL invalidate this contact before acting.
        root.postDelayed({
            if (pending !== tap) return@postDelayed
            reset()
            if (clockMs() - now !in 0..MAX_DELIVERY_MS || tap.label != tap.button.contentDescription ||
                !hit(root, tap.button, u, v) || tap.button !in buttons()) return@postDelayed
            recoveredAt = clockMs()
            if (tap.button.performClick()) log("finger recovered")
        }, DELIVERY_MS)
    }

    private companion object {
        const val MAX_CONTACT_MS = 900L
        const val DELIVERY_MS = 96L
        const val MAX_DELIVERY_MS = 210L
    }
}
