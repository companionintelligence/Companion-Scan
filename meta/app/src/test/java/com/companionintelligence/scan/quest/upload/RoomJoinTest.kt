package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.PendingSignIn
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.auth.SignInStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

class RoomJoinTest {
    private val code = "01234567"
    private val user = SentAs("https://scan.example.org/team/", "person@example.org")
    private val result = """{"projectId":"place-1","areaId":"area-3","projectName":"House","areaName":"Kitchen","sessionLabel":"Morning walk"}"""
    private val onlyPlace = result.replace("\"area-3\"", "null").replace("\"Kitchen\"", "null")
    private val room = JoinedRoom.parse(result, user)!!

    @Test
    fun onlyEightAsciiDigitsAndAnAuthenticatedPrincipalCanJoin() {
        val join = RoomJoin()
        for (bad in listOf("", "1234567", "000000000", "111x2222", "１２３４５６７８", "1234 5678", "1234567\n")) {
            assertNull(join.begin(user, bad))
            assertEquals(RoomJoin.CHECK_DIGITS, join.error)
        }
        assertNull(join.begin(null, code))
        assertNull(join.begin(user.copy(account = null), code))
        assertEquals(RoomJoin.SIGN_IN, join.error)
        assertFalse(join.busy)
        assertEquals("House / Kitchen", room.place)
        assertEquals("Morning walk", room.sessionLabel)
        assertEquals("House", JoinedRoom.parse(onlyPlace, user)?.place)
        for (bad in listOf("{}", result.replace("\"place-1\"", "123"), result.replace("place-1", "../missing"),
            result.replace("\"area-3\"", "null"), result.replace("Morning walk", " "),
            result.replace("Kitchen", "Kitchen\\nOther"), result.replace("Kitchen", "Kitchen\\u202eOther"))) {
            assertNull(JoinedRoom.parse(bad, user))
        }
    }

    @Test
    fun backingOutAndChangingServerAccountOrUnnamedSessionCannotReuseAResult() {
        val state = RoomJoin()
        val first = state.begin(user, code)!!
        assertNull(state.begin(user, code))
        state.cancelRequest()
        val second = state.begin(user, code)!!
        state.answer(first, user, JoinResult.Joined(room))
        assertNull(state.destination)
        assertTrue(state.busy)
        state.answer(second, user.copy(server = "https://scan.example.org/elsewhere/"), JoinResult.Joined(room))
        assertEquals(RoomJoin.CHANGED, state.error)
        assertNull(state.destination)
        val correct = state.begin(user, code)!!
        state.answer(correct, user, JoinResult.Joined(room))
        state.cancelRequest() // Done or a cancelled preflight, no scan yet.
        assertFalse(state.invalidateIfChanged(user))
        assertEquals(room, state.destination)
        assertTrue(state.invalidateIfChanged(user.copy(account = "other@example.org")))
        assertNull(state.destination)
        val unnamed = user.copy(account = null, unnamed = "session-a")
        val request = state.begin(unnamed, code)!!
        state.answer(request, unnamed, JoinResult.Joined(JoinedRoom.parse(result, unnamed)!!))
        assertTrue(state.invalidateIfChanged(unnamed.copy(unnamed = "session-b")))
        assertNull(state.consume())
        state.answer(state.begin(user, code)!!, user, JoinResult.Joined(room))
        assertEquals(room, state.consume())
        assertNull(state.consume())
    }

    private class Store : SignInStore {
        override var session: ShellSession? = null
        override var pending: PendingSignIn? = null
        override var seenCodes = emptyList<String>()
    }

    @Test
    fun joinPostsOnlyTheCodeToThePinnedServerAndNeverRedirectsOrEchoesErrors() {
        val https = HttpsTestServer()
        try {
            val base = https.server.url("/team/")
            val store = Store()
            val client = ScanServerClient(base, https.client.newBuilder().addInterceptor(SessionBearer(store)).build())
            val asUser = client.scanAs(user.account)
            val session = ShellSession("test-session", base.toString(), user.account)
            store.session = session
            assertTrue(client.joinRoom(code) is JoinResult.Error)
            assertTrue(asUser.joinRoom("123") is JoinResult.Error)
            assertTrue(client.scanAs("other@example.org").joinRoom(code) is JoinResult.Error)
            val cancelled = RoomJoin()
            val attempt = cancelled.begin(asUser.sentAs, code)!!
            cancelled.cancelRequest()
            assertTrue(asUser.joinRoom(code, attempt) is JoinResult.Error)
            assertTrue(asUser.joinRoom(code, RoomJoin.Attempt(user)) is JoinResult.Error)
            assertEquals(0, https.server.requestCount)
            https.server.enqueue(MockResponse().setBody(result))
            val fresh = RoomJoin.Attempt(requireNotNull(asUser.sentAs))
            val reply = asUser.joinRoom(code, fresh) as JoinResult.Joined
            assertTrue(asUser.joinRoom(code, fresh) is JoinResult.Error)
            assertEquals(room.place, reply.room.place)
            val request = https.server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/team/capture/rooms/join", request.path)
            assertEquals("Bearer test-session", request.getHeader("Authorization"))
            assertEquals("""{"code":"01234567"}""", request.body.readUtf8())
            val errors = mapOf(400 to "8 digits", 401 to "Sign in", 403 to "cannot join",
                404 to "not found", 410 to "expired", 429 to "Too many", 503 to "Could not",
                307 to "Could not", 200 to "verify")
            for ((status, word) in errors) {
                store.session = session
                https.server.enqueue(MockResponse().setResponseCode(status)
                    .setHeader("Location", https.server.url("/never")).setBody("private detail $code"))
                val failed = asUser.joinRoom(code) as JoinResult.Error
                assertTrue(failed.message, failed.message.contains(word))
                assertFalse(failed.message.contains(code))
                assertFalse(failed.message.contains("private"))
                assertEquals("/team/capture/rooms/join", https.server.takeRequest().path)
            }
            assertEquals(errors.size + 1, https.server.requestCount)
        } finally {
            https.close()
        }
    }

    @Test
    fun aServerWithSignInOffIsNotAnsweredWithAnotherSignIn() {
        val https = HttpsTestServer()
        try {
            val base = https.server.url("/")
            val store = Store().apply { session = ShellSession("test-session", base.toString(), user.account) }
            val client = ScanServerClient(base, https.client.newBuilder().addInterceptor(SessionBearer(store)).build())
            // server/capture_rooms.ts, whatever token comes.
            https.server.enqueue(MockResponse().setResponseCode(401)
                .setBody("""{"error":"Sign in on both devices.","code":"sign-in"}"""))
            val failed = client.scanAs(user.account).joinRoom(code) as JoinResult.Error
            assertEquals("Shared rooms need a server with sign-in enabled.", failed.message)
        } finally {
            https.close()
        }
    }

    @Test
    fun photosOnlyAndRetriesKeepExactlyTheJoinedPlaceIncludingOptionalArea() {
        val https = HttpsTestServer()
        try {
            val client = https.scanClient().scanAs(user.account)
            val owner = requireNotNull(client.sentAs)
            for (data in listOf(result, onlyPlace)) {
                val joined = JoinedRoom.parse(data, owner)!!
                val uploader = KeyframeUploader(sleeper = {})
                try {
                    val area = joined.areaId?.let { ""","areaId":"$it" """ }.orEmpty()
                    https.server.enqueue(MockResponse().setBody("""{"sessionId":"walk"}"""))
                    https.server.enqueue(MockResponse().setResponseCode(503))
                    https.server.enqueue(MockResponse().setBody(
                        """{"sessionId":"walk","keyframeCount":0,"finalizedAt":"now","projectId":"place-1"$area}"""))
                    assertTrue(uploader.start(client))
                    uploader.finish(null, destination = joined)
                    uploader.finish()
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(6)
                    while (uploader.busy() && System.nanoTime() < deadline) Thread.sleep(10)
                    assertTrue(uploader.status().finalized)
                    assertTrue(uploader.status().room!!.complete)
                    assertEquals("/sessions", https.server.takeRequest().path)
                    val request = https.server.takeRequest()
                    val body = request.body.readUtf8()
                    assertEquals(body, https.server.takeRequest().body.readUtf8())
                    val json = Json.parseToJsonElement(body).jsonObject
                    assertEquals(JsonPrimitive("place-1"), json["projectId"])
                    assertEquals(joined.areaId?.let(::JsonPrimitive), json["areaId"])
                    assertFalse(json.containsKey("room"))
                    assertFalse(body.contains("Kitchen") || body.contains(code) || body.contains("Morning walk"))
                } finally {
                    uploader.close()
                }
            }
            val joined = JoinedRoom.parse(result, owner)!!
            for (other in listOf(https.scanClient().scanAs("another"), https.scanClient("/other/").scanAs(user.account))) {
                assertTrue(other.finalizeCapture("walk", null, 1, null, 7, joined) is CallResult.Fail)
            }
            assertEquals(6, https.server.requestCount)
            https.server.enqueue(https.finalized("walk", 1))
            val unconfirmed = client.finalizeCapture("walk", null, 1, null, 7, joined) as CallResult.Ok
            assertFalse(unconfirmed.value!!.complete)
            assertTrue(unconfirmed.value!!.message.contains("Check Place"))
            assertFalse(joined.confirmed(Json.parseToJsonElement(onlyPlace).jsonObject))
        } finally {
            https.close()
        }
    }
}
