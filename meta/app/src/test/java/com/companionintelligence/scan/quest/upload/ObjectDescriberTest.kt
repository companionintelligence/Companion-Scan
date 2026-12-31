package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.MemoryStore
import com.companionintelligence.scan.quest.auth.PendingSignIn
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.auth.SessionBearer
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.auth.SignInStore
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/** One pinched object's picture: what is sent, to whom, and what the wearer reads of the reply. */
class ObjectDescriberTest {
    private fun named(json: String, kind: String = "cup") = ObjectDescriber.reply(200, json, kind)

    @Test
    fun theNameAndTheFirstSentenceOfTheDescriptionAreShown() {
        assertEquals(Described.Named("Blue mug", "A blue ceramic mug"), named(
            """[{"label":"mug","bbox":[0,0,1,1],"confidence":0.9,"description":"A blue ceramic mug. It has a chip.",
            "attributes":{"name":"Blue mug","colors":["blue"]}}]"""))
    }

    @Test
    fun aStockDescriptionGivesWayToTheBrandTheMaterialsOrTheColours() {
        val stock = """"label":"mug","description":"A mug""""
        assertEquals(Described.Named("mug", "Brand: Acme"), named("""[{$stock,"attributes":{"brand":"Acme","materials":["clay"]}}]"""))
        assertEquals(Described.Named("mug", "Materials: clay, glaze"), named("""[{$stock,"attributes":{"materials":["clay","glaze"]}}]"""))
        assertEquals(Described.Named("mug", "Colours: red"), named("""[{$stock,"attributes":{"colors":["red",3]}}]"""))
        assertEquals(Described.Named("mug", null), named("""[{$stock,"attributes":{"brand":null}}]"""))
        assertEquals(Described.Named("cup", null), named("""[{}]"""))
    }

    @Test
    fun theModelsWordsAreOneShortLine() {
        val long = named("""[{"label":"mug","description":"${"d".repeat(300)}","attributes":{"name":"${"n".repeat(60)}\u202E\n  x"}}]""") as Described.Named
        assertEquals(48, long.name.length)
        assertTrue(long.name.endsWith("…"))
        assertEquals(120, long.fact!!.length)
        val control = named("""[{"attributes":{"name":"Red\u0007\u202E cup\n\tset"}}]""") as Described.Named
        assertEquals("Red cup set", control.name)
    }

    @Test
    fun aRefusalOrAnUnreadableReplySaysWhy() {
        fun said(code: Int, raw: String? = "{}") = (ObjectDescriber.reply(code, raw, "cup") as Described.Failed).message
        assertEquals("Your server could not name it.", said(200, "[]"))
        assertEquals(ObjectDescriber.UNREADABLE, ObjectDescriber.reply(200, "{}", "cup"))
        assertEquals(ObjectDescriber.UNREADABLE, ObjectDescriber.reply(200, null, "cup"))
        // Neither asks for a sign-in during the walk, when the account controls are off.
        assertEquals("Sign-in expired. Finish this scan, then sign in again.", said(401, null))
        assertEquals("Your server refused this account.", said(403, null))
        assertEquals("Your server's vision model runs in the cloud, so it was not asked.", said(501, """{"code":"cloud-model"}"""))
        assertEquals("Your server cannot describe pictures.", said(501, """{"code":"describe-unsupported"}"""))
        assertEquals("Your server is busy. Pinch it again shortly.", said(503, """{"code":"busy"}"""))
        assertEquals("Your server is busy. Pinch it again shortly.", said(503, """{"code":"model-loading"}"""))
        assertEquals("Your server's vision model is not available. Check the server.", said(503, """{"code":"model-failed"}"""))
        assertEquals("Your server took too long. Pinch it again.", said(504))
        assertEquals("Your server would not take the picture.", said(413))
        assertEquals("Your server would not take the picture.", said(400, """{"error":"Missing image field"}"""))
        assertEquals(ObjectDescriber.OLD_SERVER, ObjectDescriber.reply(404, "404 Not Found", "cup"))
        assertEquals(ObjectDescriber.OLD_SERVER, ObjectDescriber.reply(405, null, "cup"))
        assertEquals("Your server could not describe it.", said(500, "<html>"))
    }

    @Test
    fun everyFailureTheServerAnsweredWithSaysItHasThePicture() {
        for (code in listOf(200, 307, 400, 401, 403, 404, 405, 413, 500, 501, 503, 504)) {
            val failed = ObjectDescriber.reply(code, "{}", "cup") as Described.Failed
            assertTrue("$code: ${failed.message}", failed.received)
        }
        assertTrue((ObjectDescriber.reply(200, "[]", "cup") as Described.Failed).received)
    }

    @Test
    fun onlyThePictureAndItsKindGoToTheWalksServerAndNeverElsewhere() {
        val https = HttpsTestServer()
        try {
            val owner = SentAs(https.server.url("/team/").toString(), "me@example.org")
            val store = object : SignInStore {
                override var pending: PendingSignIn? = null
                override var session: ShellSession? = ShellSession("sample", owner.server, owner.account)
                override var seenCodes = emptyList<String>()
            }
            val describer = ObjectDescriber(https.client.newBuilder().addInterceptor(SessionBearer(store)).build())
            fun ask(who: SentAs = owner): Described {
                val q = ArrayBlockingQueue<Described>(1)
                describer.describe(who, "cup", "JPEG".toByteArray()) { q.offer(it) }
                return requireNotNull(q.poll(4, TimeUnit.SECONDS))
            }
            https.server.enqueue(MockResponse().setBody("""[{"label":"mug","description":"Blue","attributes":{}}]"""))
            assertEquals(Described.Named("mug", "Blue"), ask())
            val sent = https.server.takeRequest()
            assertEquals("POST", sent.method)
            assertEquals("/team/infer/describe-local", sent.path)
            assertEquals("Bearer sample", sent.getHeader("Authorization"))
            val body = sent.body.readUtf8()
            val parts = Regex("form-data; name=\"([^\"]+)\"").findAll(body).map { it.groupValues[1] }.toList()
            assertEquals(listOf("image", "label"), parts)
            assertTrue(body, body.contains("filename=\"object.jpg\""))
            for (value in listOf("JPEG", "\r\ncup\r\n")) assertTrue(value, body.contains(value))

            https.server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", https.server.url("/elsewhere")))
            assertEquals(Described.Failed("Your server could not describe it.", received = true), ask())
            https.server.enqueue(MockResponse().setBody("x".repeat(70_000)))
            assertEquals(ObjectDescriber.UNREADABLE, ask())

            // The walk's account signed out: nothing is sent, not even without its sign-in.
            store.session = ShellSession("other", owner.server, "someone@example.org")
            assertEquals(Described.Failed("Sign-in ended. Finish this scan, then sign in again.", received = false), ask())
            assertEquals(3, https.server.requestCount)

            // A server with sign-in off: the walk has no account, and no header goes.
            https.server.enqueue(MockResponse().setBody("[]"))
            ask(SentAs(owner.server, null))
            repeat(2) { https.server.takeRequest() }
            assertEquals(null, https.server.takeRequest().getHeader("Authorization"))

            // An older server has no such route: the picture reaches no model there, and the wearer is told to update.
            https.server.enqueue(MockResponse().setResponseCode(404).setBody("404 Not Found"))
            assertEquals(ObjectDescriber.OLD_SERVER, ask(SentAs(owner.server, null)))
            assertEquals("/team/infer/describe-local", https.server.takeRequest().path)

            // A server that drops the connection: said, and asked once.
            val before = https.server.requestCount
            https.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            assertEquals(Described.Failed("Could not reach your Scan server.", received = false), ask(SentAs(owner.server, null)))
            assertEquals(before + 1, https.server.requestCount)
        } finally {
            https.close()
        }
    }

    @Test
    fun aSignInThatWaitsForItsRenewalSaysSoAndWhetherTheServerHasThePicture() {
        val https = HttpsTestServer()
        try {
            val owner = SentAs(https.server.url("/").toString(), "me@example.org")
            var token: String? = "portal-1"
            val portal = object : SessionBearer.PortalBearer {
                override fun foundScanServer() = owner.server
                override fun refuses(server: String) = false
                override fun markRefused(server: String) = Unit
                override fun accessToken() = token
                override fun awaitsRenewal() = true
                override fun renewAfterUnauthorized(refused: String) = false
                override fun account() = owner.account
                override fun unnamed(): String? = null
            }
            val describer = ObjectDescriber(https.client.newBuilder().addInterceptor(SessionBearer(MemoryStore(), portal)).build())
            fun ask(): Described {
                val q = ArrayBlockingQueue<Described>(1)
                describer.describe(owner, "cup", "JPEG".toByteArray()) { q.offer(it) }
                return requireNotNull(q.poll(4, TimeUnit.SECONDS))
            }
            val words = "Your sign-in could not be renewed yet. Pinch it again shortly."
            // The token ran out on the way: the server refused it, and has the picture.
            https.server.enqueue(MockResponse().setResponseCode(401))
            assertEquals(Described.Failed(words, received = true), ask())
            token = null
            assertEquals(Described.Failed(words, received = false), ask())
            assertEquals(1, https.server.requestCount)
        } finally {
            https.close()
        }
    }
}
