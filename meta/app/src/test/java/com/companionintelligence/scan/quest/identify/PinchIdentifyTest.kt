package com.companionintelligence.scan.quest.identify

import com.companionintelligence.scan.quest.capture.CropRefusal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One request at a time, a named object is not asked about again, and a stale reply changes nothing. */
class PinchIdentifyTest {
    private val identify = PinchIdentify()
    private val host = "scan.example.org"

    @Test
    fun aNamedObjectKeepsItsNameAndIsNotAskedAgain() {
        val ticket = identify.start(3, host, 0)!!
        assertEquals(ObjectCard(3, "Identifying…", "Keep looking at it, with your hands off to the side.",
            "A picture of it goes to $host; its vision model may be on another computer"), identify.card(3))
        assertTrue(identify.sending(ticket))
        assertEquals("To $host; its vision model may be on another computer", identify.card(3)!!.footer)
        identify.named(ticket, "Blue mug", "A ceramic mug", host)
        assertEquals(ObjectCard(3, "Blue mug", "A ceramic mug", "From your Scan server, $host"), identify.card(3))
        assertEquals(mapOf(3L to "Blue mug"), identify.names)
        assertEquals("Blue mug" to "A ceramic mug", identify.named(3))
        assertNull(identify.start(3, host, 100))
        assertNull(identify.card(4))
        assertNull(identify.card(null))
    }

    @Test
    fun oneRequestAtATimeAndAFailedOneCanBeAskedAgain() {
        val ticket = identify.start(3, host, 0)!!
        assertNull("the same object is already being asked about", identify.start(3, host, 10))
        assertEquals("Identifying…", identify.card(3)!!.title)
        assertNull(identify.start(4, host, 20))
        assertEquals(PinchIdentify.BUSY, identify.card(4)!!.body)
        identify.refused(ticket, CropRefusal.PERSON)
        assertEquals(PinchIdentify.message(CropRefusal.PERSON), identify.card(3)!!.body)
        assertNotNull(identify.start(4, host, 30))
    }

    @Test
    fun clearingDropsEverythingAndAReplyToAnOlderTicketDoesNothing() {
        val ticket = identify.start(3, host, 0)!!
        identify.sending(ticket)
        identify.clear()
        assertFalse(identify.current(ticket))
        assertFalse(identify.sending(ticket))
        identify.named(ticket, "Mug", null, host)
        assertNull(identify.card(3))
        assertTrue(identify.names.isEmpty())
        val next = identify.start(3, host, 1)!!
        assertFalse(ticket == next)
    }

    @Test
    fun aPictureThatIsNeverTakenTimesOutButOneThatWasSentDoesNot() {
        identify.start(3, host, 1_000)
        assertFalse(identify.expire(8_000))
        assertTrue(identify.expire(9_000))
        assertEquals(PinchIdentify.message(CropRefusal.NOT_SEEN), identify.card(3)!!.body)
        val ticket = identify.start(3, host, 10_000)!!
        identify.sending(ticket)
        assertFalse(identify.expire(60_000))
        assertTrue(identify.current(ticket))
    }

    @Test
    fun aLongerCropWaitHoldsTheTimeoutBackAsFar() {
        identify.start(3, host, 1_000, PinchIdentify.CONSENT_CROP_WAIT_NS)
        assertFalse(identify.expire(15_999))
        assertTrue(identify.expire(16_000))
    }

    @Test
    fun onlyAFailureWithAServerAnswerNamesTheServerThatGotThePicture() {
        val ticket = identify.start(3, host, 0)!!
        identify.failed(ticket, "No", host)
        assertEquals(ObjectCard(3, "Not identified", "No", "Your Scan server, $host, got the picture."), identify.card(3))
        identify.failed(identify.start(3, host, 10)!!, "No")
        assertNull(identify.card(3)!!.footer)
    }

    @Test
    fun theNoteThatAnotherRequestIsRunningGoesWhenItEnds() {
        val ticket = identify.start(1, host, 0)!!
        assertNull(identify.start(2, host, 10))
        assertEquals(PinchIdentify.BUSY, identify.card(2)!!.body)
        identify.named(ticket, "Blue mug", null, host)
        assertNull(identify.card(2))
        assertEquals("Blue mug", identify.card(1)!!.title)
    }

    @Test
    fun askingOnTheMenuAndNotNowLeaveNoCard() {
        identify.askOnMenu(3)
        assertEquals("Answer on the menu in front of you.", identify.card(3)!!.body)
        identify.forget(3)
        assertNull(identify.card(3))
        val ticket = identify.start(3, host, 0)!!
        identify.forget(3)
        assertEquals("forget only takes back a question not yet answered", "Identifying…", identify.card(3)!!.title)
        identify.failed(ticket, "No")
        identify.forget(3)
        assertEquals("No", identify.card(3)!!.body)
    }
}
