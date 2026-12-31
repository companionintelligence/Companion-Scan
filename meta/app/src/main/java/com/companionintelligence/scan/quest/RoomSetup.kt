package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.scene.RoomRecovery

/** Preparing a room can only read an existing, permitted OS map. Permission,
 * Space Setup, per-walk sharing and capture all need a separate user action. */
enum class RoomSetup {
    NONE, LOAD, ACCESS, REFUSED, TRACK, WAIT, SETUP, RETRY;

    companion object {
        internal fun next(main: Boolean, idle: Boolean, cameraReady: Boolean, tracking: Boolean,
                 hidden: Boolean, permitted: Boolean, recovery: RoomRecovery): RoomSetup = when {
            !main || !idle || !cameraReady || hidden -> NONE
            recovery == RoomRecovery.CHECK -> WAIT
            // The last read failed without access: Quest refused it, perhaps without asking again.
            !permitted -> if (recovery == RoomRecovery.RETRY) REFUSED else ACCESS
            recovery == RoomRecovery.SETUP -> SETUP
            recovery == RoomRecovery.RETRY -> RETRY
            recovery != RoomRecovery.LOAD -> NONE
            !tracking -> TRACK
            else -> LOAD
        }
    }
}
