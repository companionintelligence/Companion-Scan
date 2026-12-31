package com.companionintelligence.scan.quest.auth

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.security.MessageDigest

/** A walk that began signed in must never fall back to an anonymous upload. */
internal class ScanSignInRequired : IOException("The scan's sign-in is unavailable.")

/**
 * The same account is still signed in, but its token ran out or was refused, and could not be renewed yet. A later try can work.
 * [received]: the server got this request and refused the token.
 */
internal class ScanSignInNotRenewed(val received: Boolean) : IOException("Your sign-in could not be renewed yet")

/**
 * The Companion Account sign-in that goes with each request to a Scan server, as `Authorization: Bearer <token>`: the
 * uploads, the finalize, the deletes and the splat downloads alike. Two kinds, in this order:
 *
 * 1. The browser sign-in's session (QuestSignIn), on every request to the server that issued it, as installShellSession()
 *    does for the phone shells.
 * 2. Otherwise the CI Portal's access token ([portal], PortalSignIn), on requests to the Scan server the Portal found for
 *    the account, and to no other origin. The token is addressed to the appliance the person picked when approving (its
 *    Memory and its Scan server share it), and a Memory accepts it, so it must not reach a server the person typed in:
 *    that server could replay it against the Memory. PortalSignIn sends it with the GET /health that finds the server,
 *    too. A 401 renews it once and sends the request again; a second 401 means the server does not take Portal tokens (an
 *    older server, or one that knows no appliance: neither on a Companion Hub nor paired with the account), so that origin
 *    is noted as refusing them for the rest of the run and the account page offers the browser sign-in for it. A 401 that
 *    a route gives everyone, because the server's sign-in is off ([signInOff]), refuses no token, so it does neither: with
 *    a Companion Hub's login in front, a scan sent without the token from then on would not be saved.
 *
 * A request to any other origin never gets a token: the splat viewer also fetches https:// URLs on other hosts. An untagged
 * request that sets its own Authorization keeps it. Only this interceptor may authenticate a tagged request.
 *
 * A scan's own requests (its session's open, frames and finalize) carry the server and the sign-in its consent was given
 * for ([SentAs], ScanStarts): they get a sign-in only on that server's origin, and only the one that signs that account in,
 * as sentAs in ImmersiveActivity names it (the browser sign-in's email for its server, else the Companion Account's), or,
 * for a sign-in that named no one, that same sign-in ([unnamed], [PortalBearer.unnamed]). A request that loses its
 * signed-in owner stops here, before its body leaves the headset. While that owner's Portal token only waits for its
 * renewal, the request fails as one that got no answer, so the walk goes on and keeps its photos ([ScanSignInNotRenewed]).
 * A scan begun signed out remains anonymous.
 *
 * A token no header can carry ([sendable]) is never sent: the sign-ins refuse one where it arrives and AppSettings drops a
 * kept one, so only a store that skipped both could hand one over, and the same rule applies there.
 *
 * An application interceptor, so it sees each call once, before redirects; OkHttp drops the Authorization header on a
 * redirect to another host, and the client follows no redirect that changes scheme (ScanServerClient).
 *
 * A 401 to a request that carried the browser session means the server no longer accepts it (expired after seven days,
 * or signed with an earlier session secret). The token is then forgotten, so the panel asks for a sign-in instead of
 * sending it again, but only that token: a sign-in that finished meanwhile stored a newer one. A 403 keeps either kind:
 * the account is known and not allowed, and signing in again would not change that.
 */
class SessionBearer(private val store: SignInStore, private val portal: PortalBearer? = null) : Interceptor {

    /** The Portal sign-in as the interceptor needs it; PortalSignIn is one. Blocking calls: never on the main thread. */
    interface PortalBearer {
        /** The base address of the Scan server the Portal found for the account, or null. */
        fun foundScanServer(): String?

        fun refuses(server: String): Boolean

        fun markRefused(server: String)

        fun accessToken(): String?

        /** True while the sign-in is kept and its token, run out, about to or refused, could not be renewed but still may be. */
        fun awaitsRenewal(): Boolean = false

        fun renewAfterUnauthorized(refused: String): Boolean

        /** Who the token signs in, as consent names an account (the email); null when signed out or unnamed. */
        fun account(): String?

        /**
         * Which sign-in the token is when it names no one ([account] null while signed in): the same for the sign-in's
         * life, renewals and all, and another for the next; null when it names someone, or when signed out.
         */
        fun unnamed(): String?
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val pin = request.tag(SentAs::class.java)
        if (request.header("Authorization") != null) {
            if (pin != null) throw ScanSignInRequired()
            return chain.proceed(request)
        }
        if (pin != null && !sameOrigin(request.url, pin.server)) throw ScanSignInRequired()
        val session = store.session?.takeIf { sendable(it.token) }
        // A guest recovery cannot cross into a signed-in session, even on the same server.
        if (pin?.guest != null && (session != null || portal?.foundScanServer() != null ||
                portal?.account() != null || portal?.unnamed() != null)) throw ScanSignInRequired()
        // The browser sign-in comes first for its server, unless the scan was given for another sign-in.
        if (session != null && sameOrigin(request.url, session.server) && (pin == null || pin.allows(session.email, unnamed(session)))) {
            return withSession(chain, request, session)
        }
        return withPortalToken(chain, request, pin)
    }

    private fun withSession(chain: Interceptor.Chain, request: Request, session: ShellSession): Response {
        val response = chain.proceed(request.bearer(session.token))
        if (response.code == 401) {
            synchronized(store) {
                if (store.session?.token == session.token) store.session = null
            }
        }
        return response
    }

    private fun withPortalToken(chain: Interceptor.Chain, request: Request, pin: SentAs?): Response {
        fun withoutToken(): Response {
            if (pin?.account != null || pin?.unnamed != null) throw ScanSignInRequired()
            return chain.proceed(request)
        }
        val portal = portal ?: return withoutToken()
        val found = portal.foundScanServer() ?: return withoutToken()
        fun stillAllowed(): Boolean = portal.foundScanServer() == found && !portal.refuses(found) &&
            (pin == null || pin.allows(portal.account(), portal.unnamed()))

        if (!sameOrigin(request.url, found) || !stillAllowed()) return withoutToken()
        fun notRenewed(): Boolean = (pin?.account != null || pin?.unnamed != null) && portal.awaitsRenewal() && stillAllowed()
        // Both token lookup and a 401 refresh may wait for I/O. The owner or destination can change during either.
        val token = portal.accessToken()?.takeIf(::sendable)
            ?: if (notRenewed()) throw ScanSignInNotRenewed(received = false) else return withoutToken()
        if (!stillAllowed()) return withoutToken()
        val response = chain.proceed(request.bearer(token))
        if (response.code != 401 || signInOff(response)) return response
        // Renewed (or another token by now): sent once more. Not renewed: the Portal could not be reached or ended the
        // sign-in, which says nothing about this server, so it is not marked.
        if (!portal.renewAfterUnauthorized(token) || !stillAllowed()) {
            // It ran out on the way, by the server's clock, or the server cannot check it while the Portal is away.
            if (notRenewed()) response.use { throw ScanSignInNotRenewed(received = true) }
            return response
        }
        val fresh = portal.accessToken()?.takeIf(::sendable) ?: return response
        if (!stillAllowed()) return response
        response.close()
        val again = chain.proceed(request.bearer(fresh))
        // The route's own answer may come only now, when a login in front of the server refused the first token.
        if (again.code == 401 && !signInOff(again)) portal.markRefused(found)
        return again
    }

    private fun Request.bearer(token: String) = newBuilder().header("Authorization", "Bearer $token").build()

    companion object {
        /** True when [url] is on the origin (scheme, host and port) of the server address [server]. */
        fun sameOrigin(url: HttpUrl, server: String): Boolean {
            val base = server.toHttpUrlOrNull() ?: return false
            return url.isHttps && url.scheme == base.scheme && url.host == base.host && url.port == base.port
        }

        /**
         * True when [token] can go in an Authorization header as it is: not empty, and only visible ASCII (0x21 to 0x7e),
         * as a Bearer token is. OkHttp 4.9 refuses any other character with an IllegalArgumentException whose message
         * quotes the whole header, token and all, so a token with one is refused where it arrives (PortalSignIn,
         * QuestSignIn), a kept one is dropped when it is read (AppSettings), and none is ever sent.
         */
        fun sendable(token: String?): Boolean = !token.isNullOrEmpty() && token.all { it in '!'..'~' }

        /**
         * True when [response] is the 401 a room code gets from a server with sign-in off, whatever token came with it:
         * `code: "sign-in"` (server/capture_rooms.ts). With sign-in on, the session guard in front of that route refuses a
         * token first, as `needs-session` (server/portal_auth.ts), and a Companion Hub's login sends no body. Read ahead,
         * so the caller can still read the body.
         */
        internal fun signInOff(response: Response): Boolean = response.code == 401 &&
            PortalSignIn.text(
                runCatching { Json.parseToJsonElement(response.peekBody(REFUSAL_BYTES).string()) }.getOrNull() as? JsonObject,
                "code",
            ) == "sign-in"

        private const val REFUSAL_BYTES = 4_096L

        /**
         * Which browser sign-in [session] is when it names no one, for [SentAs.unnamed]: the first eight bytes of its
         * token's SHA-256 in hex, never the token, the same for the session's life and another for the next sign-in's;
         * null when it names someone.
         */
        fun unnamed(session: ShellSession): String? {
            if (session.email != null) return null
            val digest = MessageDigest.getInstance("SHA-256").digest(session.token.toByteArray(Charsets.UTF_8))
            return "browser:" + digest.take(8).joinToString("") { "%02x".format(it) }
        }
    }
}

/**
 * The server and the sign-in a scan's consent was given for (ScanStarts.Grant), on each of the scan's requests as their
 * tag: SessionBearer sends them with a sign-in only to that server's origin, and only the same sign-in. [account] names
 * whom the sign-in signs in, when it names someone (an email); [unnamed] says which sign-in it was when it
 * named no one (SessionBearer.unnamed, PortalBearer.unnamed), never its token. A scan begun with no sign-in for the server
 * has neither, so no sign-in ever goes with it; one begun with a sign-in that named no one goes with that one only.
 */
data class SentAs(
    val server: String,
    val account: String?,
    val unnamed: String? = null,
    val guest: GuestKey? = null,
) {
    init { require(guest == null || (guest.server == server && account == null && unnamed == null)) }
    internal val recoverable get() = guest != null || !account.isNullOrBlank() || !unnamed.isNullOrBlank()

    /** Keep approvals for an unidentified sign-in separate from public scans and from each other. */
    internal val consentAccount: String? get() = guest?.let { "guest:" + it.id } ?: account ?: unnamed?.let { "session:$it" }

    /** True when a sign-in that names [account], or that names no one and is [unnamed], is the one the scan was given for. */
    fun allows(account: String?, unnamed: String?): Boolean = when {
        this.account != null -> account == this.account
        this.unnamed != null -> account == null && unnamed == this.unnamed
        else -> false
    }
}
