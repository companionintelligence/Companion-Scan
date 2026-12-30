package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.PanelFixtures
import com.companionintelligence.scan.quest.auth.GuestKey
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.pose.Quat
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.scene.SceneAnchor
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SavedAskTest {
    private val owner = SentAs("https://example.org/scan/", "first")
    private val receipt = PanelFixtures.upload(KeyframeUploader.State.FINISHED, sessionId = "walk-a",
        sent = 7, server = owner.server)
    private fun stop(asUser: SentAs = owner, room: List<String>? = null) =
        SavedAsk(asUser, "grant", "walk-a", 2L, 3, room?.size ?: 0, WalkCounts(emptyList(), true, room))

    @Test fun requireTheOriginalGrantOwnerWalkOriginAndSession() {
        val saved = stop()
        assertTrue(saved.sameWalk(owner, "grant", 2L, 3, receipt, false))
        for (user in listOf(null, owner.copy(account = "second"), owner.copy(server = "https://other.example/"))) {
            assertFalse(saved.sameWalk(user, "grant", 2L, 3, receipt, true))
        }
        for (grant in listOf(null, "", "renewed")) assertFalse(saved.sameWalk(owner, grant, 2L, 3, receipt, true))
        assertFalse(saved.sameWalk(owner, "grant", 4L, 3, receipt, true))
        assertFalse(saved.sameWalk(owner, "grant", 2L, 4, receipt, true))
        for (other in listOf(receipt.copy(server = null), receipt.copy(sessionId = null), receipt.copy(sessionId = "walk-b"),
                receipt.copy(server = "https://example.org/different/".toHttpUrl()), receipt.copy(signInRequired = true))) {
            assertFalse(saved.sameWalk(owner, "grant", 2L, 3, other, true))
        }
        val clear = owner.copy(server = "http://example.org/scan/")
        assertFalse(stop(clear).sameWalk(clear, "grant", 2L, 3, receipt.copy(server = clear.server.toHttpUrl()), true))
    }

    @Test fun guestRecoveryIsNotAuthenticationAndANamelessSignInStaysBoundToItsSession() {
        val key = GuestKey.derive(owner.server, "123456789123", SecretKeySpec(ByteArray(32), "HmacSHA256"))
        val guest = SentAs(owner.server, null, guest = key)
        val anonymous = SentAs(owner.server, null)
        val session = SentAs(owner.server, null, unnamed = "one")
        for (user in listOf(guest, anonymous)) {
            assertFalse(stop(user).sameWalk(user, "grant", 2L, 3, receipt, true))
            assertFalse(stop(user).sameWalk(owner, "grant", 2L, 3, receipt, true))
        }
        assertTrue(stop(session).sameWalk(session, "grant", 2L, 3, receipt, true))
        assertFalse(stop(session).sameWalk(session.copy(unnamed = "two"), "grant", 2L, 3, receipt, true))
    }

    @Test fun onlyACompleteVerifiedReceiptEnablesSavedQuestions() {
        val saved = stop()
        assertTrue(saved.verified(receipt))
        for (state in KeyframeUploader.State.entries.filterNot { it == KeyframeUploader.State.FINISHED }) {
            assertFalse(saved.verified(receipt.copy(state = state)))
        }
        for (incomplete in listOf(receipt.copy(finalized = false), receipt.copy(sent = 0), receipt.copy(queued = 1),
                receipt.copy(failed = 1), receipt.copy(room = RoomResult(0, "Check Place", complete = false)))) {
            assertFalse(saved.verified(incomplete))
        }
        val room = stop(room = listOf("Floor", "Wall"))
        val confirmed = receipt.copy(room = RoomResult(2, "saved"))
        assertTrue(room.verified(confirmed))
        assertFalse(room.verified(receipt))
        assertFalse(room.verified(receipt.copy(room = RoomResult(1, "incomplete"))))
        assertFalse(room.verified(receipt.copy(room = RoomResult(2, "check mesh", complete = false))))
        assertFalse(room.sameWalk(owner, "grant", 2L, 3, confirmed, false))
        assertTrue(room.sameWalk(owner, "grant", 2L, 3, confirmed, true))
    }

    @Test fun askingAfterStopUsesFrozenCountsAndNeverRawLabelsOrLiveGeometry() {
        val chair = SceneAnchor(329831L, "Chair", .9f, true, Vec3.ZERO, Quat.IDENTITY, Vec3.X)
        val tags = mutableListOf(chair, chair.copy(label = "private nickname"))
        val planes = mutableListOf("Wall", "Wall", "Floor")
        val frozen = WalkCounts(tags, true, planes)
        tags.clear()
        planes.clear()
        val body = LiveCompanion.summary("Inventory", frozen, 7, emptyList(), "my-model")
        assertFalse(body.toString().contains("private nickname"))
        assertFalse(body.toString().contains("329831"))
        assertEquals(JsonPrimitive("my-model"), body["modelId"])
        val live = body.getValue("live").jsonObject
        assertEquals(JsonPrimitive(7), live["photos"])
        assertEquals(2, live.getValue("observations").jsonArray.size)
        assertEquals(JsonPrimitive(2), live.getValue("planes").jsonObject["walls"])
        val stale = WalkCounts(listOf(chair), false, listOf("Wall")).live(2)
        assertTrue(stale.getValue("observations").jsonArray.isEmpty())
        assertEquals(JsonNull, stale["planes"])
        assertEquals(JsonNull, WalkCounts(listOf(chair), true, null).live(3)["planes"])
    }
}
