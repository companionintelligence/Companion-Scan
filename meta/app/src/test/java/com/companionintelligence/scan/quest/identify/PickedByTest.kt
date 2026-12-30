package com.companionintelligence.scan.quest.identify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PickedByTest {
    @Test
    fun onlyAPinchATriggerOrThePenSendsAPicture() {
        assertEquals(true, PickedBy.of(aButton = false, press = true)?.identifies)
        // A, alone or together with a press, picks where the head points and sends nothing.
        assertEquals(false, PickedBy.of(aButton = true, press = false)?.identifies)
        assertEquals(false, PickedBy.of(aButton = true, press = true)?.identifies)
        assertNull(PickedBy.of(aButton = false, press = false))
    }
}
