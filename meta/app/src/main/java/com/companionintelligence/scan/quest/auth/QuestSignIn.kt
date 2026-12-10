package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.ServerAddress
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicInteger

/**
 * Companion Account sign-in for the Quest app: the phone shells' flow (src/shared/shell-sign-in.ts), in Kotlin, against
 * the same routes (server/portal_auth.ts). ADR 0001: no new route or token type, only the Quest's own return URL.
 *
 *   1. [begin] makes a PKCE pair and a random state, keeps the verifier and the state, and gives the address to open in
 *      the system browser: `GET <server>/authenticate/oidc?shell=quest&challenge=<S256 challenge>&state=<state>`.
 *   2. The server runs the usual Companion Account sign-in, then redirects to
 *      `com.companionintelligence.scan.quest://auth?code=<one-time code, 60 s>&state=<state>` (SignInReturn).
 *   3. [finish] trades the code and the verifier at `POST <server>/authenticate/shell/exchange {code, verifier}` for
 *      `{ token, email, name }`, the reply the phone and desktop shells get, and keeps the token.
 *   4. From then on SessionBearer sends `Authorization: Bearer <token>` on every request to that server's origin.
 *
 * A link to the app's scheme without a code of the server's shape, a code handed over before, a code with no sign-in of
 * this app's waiting for it, or a state other than the one this sign-in sent (A-11), is ignored and leaves a sign-in in
 * progress as it was, as finishShellSignIn() does. A return with this sign-in's state uses the verifier up, whatever the
 * server answers. A return with no state is what a server from before the state sends, and also what a forged link can
 * look like: its code is tried, and the verifier is used up only when the server takes it. A code the server refuses (a
 * 4xx) is then ignored, and a real return that comes after a forged one still finishes. A sign-in that has not come back
 * within [PENDING_TTL_MS] is abandoned.
 *
 * [begin] runs on the main thread, [finish] on a background one: they share a lock only to read and change the sign-in
 * waiting, never across the exchange's HTTPS call, so Use browser never waits on the network.
 *
 * A return that finishes while a scan runs or is saved (finish's hold) is held in memory, not kept and not used, and
 * [keepHeld] keeps it once the scan is saved: the rest of the scan is not sent as an account it never ran under.
 *
 * A token no header can carry (SessionBearer.sendable) fails the sign-in and is never kept, and no exception's message is
 * put in a result: OkHttp's header check quotes the header it refused, which may hold a token.
 *
 * The server half of `shell=quest` is server-core's (wave 14). A server without it treats the request as a web sign-in and
 * never returns to the app. Not yet run on a headset.
 */
class QuestSignIn(
    private val store: SignInStore,
    private val http: OkHttpClient,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val random: SecureRandom = SecureRandom(),
) {
    sealed interface Finished {
        /** Not a return for a sign-in this app started: nothing changed. */
        data object Ignored : Finished

        data class SignedIn(val email: String?) : Finished

        /** Signed in while a scan ran or was saved: held until [keepHeld] keeps it. */
        data class Held(val email: String?) : Finished

        data class Failed(val reason: String) : Finished
    }

    private val lock = Any()
    private val exchanges = AtomicInteger()

    /** A session a return finished with while a scan ran or was saved; guarded by lock. */
    private var held: ShellSession? = null

    /**
     * Starts a sign-in to [server], the saved base address, and returns the address to open in the system browser; null
     * when the sign-in could not be kept (the Android Keystore failed), since the server's return could then never finish.
     */
    fun begin(server: HttpUrl): HttpUrl? {
        val pkce = Pkce.create(random)
        // 32 random bytes in base64url, the shape the server hands back (server/portal_auth.ts, PKCE_SHAPE).
        val state = Pkce.create(random).verifier
        val pending = PendingSignIn(pkce.verifier, server.toString(), clockMs(), state)
        synchronized(lock) {
            store.pending = pending
            if (store.pending != pending) return null
        }
        return signInUrl(server, pkce.challenge, state)
    }

    /** True while a return is being traded for a session (the HTTPS call is out). */
    fun exchanging(): Boolean = exchanges.get() > 0

    /** True while a sign-in this app started is waiting for the browser to hand back. */
    fun waiting(): Boolean {
        val pending = store.pending ?: return false
        return clockMs() - pending.startedAtMs <= PENDING_TTL_MS
    }

    /** True while a sign-in that finished during a scan waits for the scan to be saved ([keepHeld]). */
    fun holding(): Boolean = synchronized(lock) { held != null }

    /**
     * Keeps the sign-in held while a scan ran ([Finished.Held]), now that it is saved: what it came to, or null when none
     * was held, or when [hold] says a scan runs again (it began before this was called): the sign-in then stays held for
     * that scan to be saved. Blocking (the Keystore), so off the main thread.
     */
    fun keepHeld(hold: () -> Boolean = { false }): Finished? {
        if (hold()) return null
        val session = synchronized(lock) { held.also { held = null } } ?: return null
        return keep(session)
    }

    /** Forgets a sign-in held while a scan ran, unkept: signing out drops it with the rest. */
    fun dropHeld() {
        synchronized(lock) { held = null }
    }

    /**
     * Finishes the sign-in that came back through [url]. Blocking (one HTTPS call), so it runs off the main thread. When
     * [hold] says a scan runs or is saved as the exchange comes back, the session is held ([Finished.Held]), not kept.
     */
    fun finish(url: String, hold: () -> Boolean = { false }): Finished {
        val code = SignInReturn.codeOf(url) ?: return Finished.Ignored
        val state = SignInReturn.stateOf(url)
        val pending: PendingSignIn
        val server: HttpUrl
        synchronized(lock) {
            if (seenBefore(code)) return Finished.Ignored
            pending = store.pending ?: return Finished.Ignored
            if (clockMs() - pending.startedAtMs > PENDING_TTL_MS) {
                store.pending = null
                return Finished.Ignored
            }
            if (state != null && state != pending.state) return Finished.Ignored
            server = pending.server.toHttpUrlOrNull() ?: run {
                store.pending = null
                return Finished.Failed("The sign-in was started against an address that is not valid; sign in again")
            }
            // This sign-in's own return uses the verifier up, whatever the server answers.
            if (state != null) store.pending = null
            exchanges.incrementAndGet()
        }
        try {
            val exchanged = exchange(server, code, pending.verifier, hold)
            if (state != null) return exchanged.finished
            // No state: a server from before it, or a forged link. The verifier is used up only when the server takes the
            // code, and only if no other sign-in was begun meanwhile.
            if (exchanged.refused) return Finished.Ignored
            if (exchanged.finished is Finished.SignedIn || exchanged.finished is Finished.Held) {
                synchronized(lock) { if (store.pending == pending) store.pending = null }
            }
            return exchanged.finished
        } finally {
            exchanges.decrementAndGet()
        }
    }

    /** An exchange's result, and whether the server refused the code itself (a 4xx): a forged or lapsed one. */
    private class Exchanged(val finished: Finished, val refused: Boolean = false)

    private fun exchange(server: HttpUrl, code: String, verifier: String, hold: () -> Boolean): Exchanged {
        val body = buildJsonObject {
            put("code", code)
            put("verifier", verifier)
        }.toString()
        val request = Request.Builder()
            .url(ServerAddress.route(server, "authenticate", "shell", "exchange"))
            .post(body.toRequestBody(JSON))
            .build()
        return try {
            http.newCall(request).execute().use { response ->
                val reply = runCatching { Json.parseToJsonElement(response.body?.string().orEmpty()) }.getOrNull() as? JsonObject
                val token = text(reply, "token")
                if (response.isSuccessful && !token.isNullOrBlank() && !SessionBearer.sendable(token)) {
                    // OkHttp would refuse it in a header, quoting it: it is not kept, and not said.
                    Exchanged(Finished.Failed("The sign-in did not finish: the server's token was not usable. Sign in again."))
                } else if (!response.isSuccessful || token.isNullOrBlank()) {
                    val why = text(reply, "error")?.take(200)
                    Exchanged(
                        Finished.Failed("The sign-in did not finish (HTTP ${response.code})${why?.let { ": $it" } ?: ""}"),
                        refused = response.code in 400..499,
                    )
                } else {
                    val session = ShellSession(token, server.toString(), text(reply, "email"))
                    if (hold()) {
                        synchronized(lock) { held = session }
                        Exchanged(Finished.Held(session.email))
                    } else {
                        Exchanged(keep(session))
                    }
                }
            }
        } catch (e: IOException) {
            Exchanged(Finished.Failed("The sign-in did not finish: ${e.message ?: e.javaClass.simpleName}"))
        } catch (e: RuntimeException) {
            // Its class alone, never its message: OkHttp's header check quotes the header it refused.
            Exchanged(Finished.Failed("The sign-in did not finish (${e.javaClass.simpleName})"))
        }
    }

    /** Signed in only once the token is kept: without it the app has no session to use. */
    private fun keep(session: ShellSession): Finished {
        store.session = session
        return if (store.session?.token == session.token) {
            Finished.SignedIn(session.email)
        } else {
            Finished.Failed("The sign-in finished, but this headset could not keep it (Android Keystore); sign in again")
        }
    }

    /**
     * Notes [code] as handed to the app, and says whether it was handed over before. The latest [CODES_KEPT] are kept, the
     * most recent first, so a launch intent handed back again (an activity re-created with the same intent) is known.
     */
    private fun seenBefore(code: String): Boolean {
        val seen = store.seenCodes
        store.seenCodes = (listOf(code) + seen.filter { it != code }).take(CODES_KEPT)
        return code in seen
    }

    companion object {
        /** As src/shared/shell-sign-in.ts: a sign-in that has not come back to the app in this long is abandoned. */
        const val PENDING_TTL_MS = 10 * 60_000L

        /** As src/shared/shell-sign-in.ts: how many of the latest return codes the app remembers. */
        const val CODES_KEPT = 10

        private val JSON = "application/json; charset=utf-8".toMediaType()

        /** The server path that starts a Quest sign-in, with the app's PKCE challenge and its state (A-11). */
        fun signInUrl(server: HttpUrl, challenge: String, state: String? = null): HttpUrl =
            ServerAddress.route(server, "authenticate", "oidc").newBuilder()
                .addQueryParameter("shell", SignInReturn.SHELL)
                .addQueryParameter("challenge", challenge)
                .apply { if (state != null) addQueryParameter("state", state) }
                .build()

        private fun text(reply: JsonObject?, key: String): String? =
            (reply?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
}
