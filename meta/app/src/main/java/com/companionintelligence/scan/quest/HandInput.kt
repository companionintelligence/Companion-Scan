package com.companionintelligence.scan.quest

import android.util.Log
import com.meta.spatial.core.SpatialSDKExperimentalAPI
import com.meta.spatial.runtime.Scene

/**
 * The Spatial SDK owns the ray and the primary select signal. Only while
 * placing a floor mark, request a second index-pinch signal on the same
 * operating hand, session and display time. Never associate a pose by name
 * or let a joint, stale session or untracked finger supply a ray.
 */
@OptIn(SpatialSDKExperimentalAPI::class)
internal class HandInput {
    private external fun nativeOpen(instance: Long, session: Long, loader: Long, right: Boolean): Long
    private external fun nativeIndex(handle: Long, time: Long): Int
    private external fun nativeClose(handle: Long, sameSession: Boolean)

    private var ownerInstance = 0L
    private var ownerSession = 0L
    private var side: Hand? = null
    private var handle = 0L
    private var failed = false
    private var loaded = false
    private var active = false

    @Synchronized fun resume() {
        active = true
    }

    @Synchronized fun close(scene: Scene?) {
        active = false
        val same = handle != 0L && scene != null && try {
            scene.getOpenXrInstanceHandle() == ownerInstance && scene.getOpenXrSessionHandle() == ownerSession
        } catch (_: RuntimeException) { false }
        release(same)
    }

    private fun release(sameSession: Boolean) {
        if (handle != 0L) nativeClose(handle, sameSession)
        handle = 0L
        ownerInstance = 0L
        ownerSession = 0L
        side = null
    }

    @Synchronized fun index(scene: Scene, hand: Hand, displayTimeNs: Long): Int {
        if (!active || failed || displayTimeNs <= 0L) return HandPinch.UNAVAILABLE
        try {
            val instance = scene.getOpenXrInstanceHandle()
            val session = scene.getOpenXrSessionHandle()
            if (instance == 0L || session == 0L) return HandPinch.UNAVAILABLE
            val same = instance == ownerInstance && session == ownerSession
            if (!same || hand != side) {
                release(same)
                val loader = scene.getOpenXrGetInstanceProcAddrHandle()
                if (loader == 0L) return HandPinch.UNAVAILABLE
                if (!loaded) {
                    System.loadLibrary("ci_hand_input")
                    loaded = true
                }
                ownerInstance = instance
                ownerSession = session
                side = hand
                handle = nativeOpen(instance, session, loader, hand == Hand.RIGHT)
                Log.i("ImmersiveActivity", if (handle != 0L) "input: index tracker available" else "input: index SDK only")
            }
            return if (handle != 0L) nativeIndex(handle, displayTimeNs) else HandPinch.UNAVAILABLE
        } catch (_: LinkageError) {
            failed = true
        } catch (_: RuntimeException) {
            failed = true
        }
        Log.w("ImmersiveActivity", "input: index SDK fallback")
        return HandPinch.UNAVAILABLE
    }
}
