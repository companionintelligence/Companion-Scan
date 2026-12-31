package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.scene.RoomRecovery
import org.junit.Assert.*
import org.junit.Test

class RoomSetupTest {
    private fun setup(main: Boolean = true, idle: Boolean = true, ready: Boolean = true,
                      tracking: Boolean = true, hidden: Boolean = false, permission: Boolean = true,
                      state: RoomRecovery = RoomRecovery.LOAD) =
        RoomSetup.next(main, idle, ready, tracking, hidden, permission, state)

    @Test fun onlyLoadAnAuthorizedMapFromTheIdleScanner() {
        assertEquals(RoomSetup.LOAD, setup())
        assertEquals(RoomSetup.NONE, setup(main = false))
        assertEquals(RoomSetup.NONE, setup(idle = false))
        assertEquals(RoomSetup.NONE, setup(ready = false))
        assertEquals(RoomSetup.NONE, setup(hidden = true))
        assertEquals(RoomSetup.TRACK, setup(tracking = false))
        assertEquals(RoomSetup.ACCESS, setup(permission = false))
        assertEquals(RoomSetup.WAIT, setup(state = RoomRecovery.CHECK))
        assertEquals(RoomSetup.SETUP, setup(state = RoomRecovery.SETUP))
        assertEquals(RoomSetup.NONE, setup(state = RoomRecovery.RELOAD))
        assertEquals(RoomSetup.RETRY, setup(state = RoomRecovery.RETRY))
        assertEquals(RoomSetup.REFUSED, setup(state = RoomRecovery.RETRY, permission = false))
        assertEquals(RoomSetup.WAIT, setup(state = RoomRecovery.CHECK, permission = false))
    }

    @Test fun neverAutoCaptureSpaceOrReloadAfterAnExplicitHideOrFailure() {
        for (recovery in RoomRecovery.entries) {
            assertNotEquals(RoomSetup.LOAD, setup(state = recovery, hidden = true))
            assertNotEquals(RoomSetup.LOAD, setup(state = recovery, permission = false))
            if (recovery != RoomRecovery.LOAD) assertNotEquals(RoomSetup.LOAD, setup(state = recovery))
        }
    }
}
