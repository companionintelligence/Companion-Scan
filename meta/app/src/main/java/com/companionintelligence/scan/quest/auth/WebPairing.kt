package com.companionintelligence.scan.quest.auth

import com.companionintelligence.scan.quest.upload.ScanServerClient
import com.companionintelligence.scan.quest.upload.ServerAddress
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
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

/** QR fragments, manual codes and app links are untrusted. None is a credential for any other request. */
internal class PairInvite private constructor(val server: HttpUrl, val invite: String) {
    companion object {
        private val qr = Regex("""https://([^/?#@\\\s]+)/pair\.html#([A-Za-z0-9_-]{43})""")
        private val app = Regex("""com\.companionintelligence\.scan\.quest://pair#([A-Za-z0-9_-]{43})""")
        private val manual = Regex("[ABCDEFGHJKMNPQRSTVWXYZ]{4}-?[ABCDEFGHJKMNPQRSTVWXYZ]{4}")

        fun fromQr(text: String): PairInvite? {
            val (_, host, code) = qr.matchEntire(text)?.groupValues ?: return null
            val url = "https://$host/".toHttpUrlOrNull() ?: return null
            if (url.toString() != "https://$host/") return null
            return PairInvite(url, code)
        }

        /** An app link carries no destination. It cannot set one on a blank headset. */
        fun fromAppLink(text: String, configured: HttpUrl?): PairInvite? {
            val code = app.matchEntire(text)?.groupValues?.get(1) ?: return null
            return if (configured?.isHttps == true) PairInvite(configured, code) else null
        }

        fun fromCode(address: String, text: String): PairInvite? {
            val code = text.trim().uppercase()
            if (!manual.matches(code)) return null
            val server = (ServerAddress.parse(address) as? ServerAddress.Parsed.Ok)?.baseUrl ?: return null
            return PairInvite(server, code.replace("-", ""))
        }
    }
}

/** A short-lived sign-in shown only on the pairing page. Never include an invite or a session token in the view. */
internal class WebPairing(
    http: OkHttpClient,
    private val io: Executor,
    private val post: (() -> Unit) -> Unit,
    private val now: () -> Long,
    private val keep: (ShellSession) -> Boolean,
    private val render: (View) -> Unit,
    private val portal: PortalSignIn? = null,
    private val keepPortal: (PortalSignIn.PairedAccount) -> Boolean = { false },
) {
    enum class Step { ENTRY, READING, CONFIRM, JOINING, MATCH, DONE }
    data class View(val step: Step, val message: String, val match: String? = null, val approvalUrl: String? = null)

    // Use the bare client. A redirect must never take a code, verifier or credential to another server.
    private val client = http.newBuilder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(10, TimeUnit.SECONDS).build()
    private class Joined(val server: HttpUrl, val code: String, val expires: Long) {
        var grant: Grant? = null
    }
    private var pending: PairInvite? = null
    @Volatile private var joined: Joined? = null
    private var generation = 0
    private var due = Long.MAX_VALUE
    private var interval = POLL_MS
    var step = Step.ENTRY
        private set

    private fun show(next: Step, message: String, match: String? = null, approvalUrl: String? = null) {
        step = next
        render(View(next, message, match, approvalUrl))
    }

    fun enter(message: String = "On your computer, open Companion Scan and choose “Sign in another device”. Keep the QR code on screen.") {
        cancel()
        show(Step.ENTRY, message)
    }

    fun reading() {
        if (step == Step.ENTRY) show(Step.READING, "Look at the QR on your computer. Keep the code in view above this panel. Images stay on this headset and are never saved.")
    }

    fun review(invitation: PairInvite?) {
        if (step != Step.ENTRY && step != Step.READING) return
        if (invitation == null) {
            enter("Use a Companion Scan QR or enter a valid HTTPS address and the eight letters shown on your computer.")
            return
        }
        pending = invitation
        // Always confirm, even if already configured. A scanned or external link must never start an HTTP request.
        val target = invitation.server.toString().removeSuffix("/")
        show(Step.CONFIRM, "Sign in to this Scan server?\n\n$target\n\nContinue only if this is the address on your computer. Approval saves it on this headset.")
    }

    fun confirm() {
        val invite = pending ?: return
        pending = null
        val id = generation
        show(Step.JOINING, "Connecting to the Scan server…")
        io.execute {
            val body = buildJsonObject {
                put("invite", invite.invite)
                put("client", "quest")
                put("deviceName", "Scan for Quest")
                put("routes", true)
            }
            val answer = send(invite.server, "join", body)
            val code = answer.text("deviceCode")?.takeIf(DEVICE_CODE::matches)
            val match = answer.text("match")
            val expires = answer.number("expiresIn")
            val direct = answer.text("mode") in setOf("server", "portal")
            val validRoute = if (direct) !answer.has("match") else !answer.has("mode") && match != null && MATCH.matches(match)
            post {
                if (id != generation) {
                    if (answer.status == 200 && code != null) abort(invite.server, code)
                } else if (answer.status == 410) {
                    enter(EXPIRED)
                } else if (answer.status == 409) {
                    enter("Another device used this code. Get a new QR on the computer for this headset.")
                } else if (answer.status == 429) {
                    enter("Too many attempts. Wait a minute, then try again.")
                } else if (answer.status == 0) {
                    enter("The Scan server did not answer. Check the network and try again.")
                } else if (answer.status in 300..399) {
                    enter(LOGIN_IN_FRONT)
                } else if (answer.status != 200 || code.isNullOrBlank() || !validRoute ||
                    expires == null || expires <= 0
                ) {
                    if (answer.status == 200 && code != null) abort(invite.server, code)
                    enter("That sign-in could not be opened. Ask for a new QR or code on the computer.")
                } else {
                    val start = now()
                    val session = Joined(invite.server, code, start + expires * 1000L)
                    joined = session
                    if (direct) requestGrant(session, answer)
                    else {
                        interval = POLL_MS
                        due = start + interval
                        show(Step.MATCH, "Compare all six digits with your computer. Approve there only if they match.", match)
                    }
                }
            }
        }
    }

    /** Driven by the foreground activity. At most one poll is in flight. */
    fun tick() {
        val session = joined ?: return
        val grant = session.grant
        if (now() >= (grant?.expires ?: session.expires)) {
            enter(EXPIRED)
            return
        }
        if (now() < due) return
        due = Long.MAX_VALUE
        io.execute {
            val reply = send(session.server, "token", deviceBody(session.code))
            if (grant != null) {
                pollGrant(session, grant, reply)
                return@execute
            }
            post {
                if (session !== joined) return@post
                if (now() >= session.expires) {
                    enter(EXPIRED)
                    return@post
                }
                when (reply.status) {
                    200 -> {
                        joined = null
                        val token = reply.text("token")
                        val email = reply.text("email")
                        if (token == null || !SessionBearer.sendable(token) || email.isNullOrBlank() || email.any { it.isISOControl() }) {
                            enter("The server did not confirm an account. Start again on the computer.")
                        } else if (!keep(ShellSession(token, session.server.toString(), email))) {
                            enter("Could not save this sign-in. Check your account in Settings and try again.")
                        } else {
                            show(Step.DONE, "Signed in")
                        }
                    }
                    410 -> {
                        joined = null
                        enter(EXPIRED)
                    }
                    429 -> {
                        interval = (interval * 2).coerceAtMost(15_000L)
                        due = now() + maxOf(interval, reply.retryAfterMs)
                    }
                    0, 202, in 500..599 -> due = now() + interval
                    else -> enter("The sign-in was refused. Start again on the computer.")
                }
            }
        }
    }

    /** The bridge only learns the public user code. Its secret is never used as an OAuth device code. */
    private class Grant(
        val tokenUrl: HttpUrl,
        val deviceCode: String,
        val audience: String?,
        val expires: Long,
        val intervalMs: Long,
    )

    private fun requestGrant(session: Joined, join: Reply) {
        val portalRoute = join.text("mode") == "portal"
        val audience = if (portalRoute) join.text("audience") else null
        val base = if (portalRoute) {
            val issuer = portal?.pairIssuer(join.text("portal"))
            if (issuer == null || audience == null || !AUDIENCE.matches(audience)) {
                enter("This code does not match your CI Portal. Start again on the computer.")
                return
            }
            issuer
        } else session.server
        val issuer = if (portalRoute) ServerAddress.route(base, "api", "auth", "device")
            else ServerAddress.route(base, "authenticate", "device")
        val approval = if (portalRoute) ServerAddress.route(base, "device") else issuer
        val label = if (portalRoute) "CI-Portal" else "the Scan server"
        due = Long.MAX_VALUE
        show(Step.JOINING, "Getting a code from $label…")
        io.execute {
            val body = buildJsonObject {
                put("client_id", PortalSignIn.CLIENT_ID)
                put("scope", PortalSignIn.SCOPE)
                put("device_name", "Scan for Quest")
                put("device_platform", "Horizon OS")
            }
            val reply = request(ServerAddress.route(issuer, "code"), body)
            val privateCode = reply.text("device_code")
            val user = reply.text("user_code")
            val seconds = reply.number("expires_in")
            val poll = if (reply.has("interval")) reply.number("interval") else PortalSignIn.DEFAULT_INTERVAL_SECONDS
            val grantedAt = now()
            if (session !== joined) return@execute
            if (reply.status != 200 || privateCode == null || !DEVICE_CODE.matches(privateCode) ||
                user == null || !PUBLIC_CODE.matches(user) || seconds == null || seconds !in 1..86400 ||
                poll == null || poll !in 1..3600 || reply.text("verification_uri") != approval.toString()
            ) {
                post {
                    if (session === joined) {
                        if (reply.status == 429) enter("Too many codes requested. Wait a few minutes, then try again.")
                        else enter("Could not get a code from $label. Start again on the computer.")
                    }
                }
                return@execute
            }
            val grant = Grant(
                ServerAddress.route(issuer, "token"), privateCode, audience,
                minOf(session.expires, grantedAt + seconds * 1000L), maxOf(poll, 5) * 1000L,
            )
            val linked = send(session.server, "link", buildJsonObject {
                put("deviceCode", session.code)
                put("userCode", user)
            })
            post {
                if (session !== joined) return@post
                if (linked.status != 204 || now() >= grant.expires) {
                    enter(EXPIRED)
                    return@post
                }
                session.grant = grant
                interval = grant.intervalMs
                due = now() + interval
                // Build the approval URL locally. A supplied QR or verification_uri_complete cannot change its host.
                val url = approval.newBuilder().addQueryParameter("user_code", user).build()
                val message = if (portalRoute)
                    "Open CI-Portal on the computer and choose this Scan server. Compare the code before approving."
                else "Open Scan server on the computer. Compare the code before approving."
                show(Step.MATCH, "$message Or scan this QR with your phone.", PortalSignIn.groupCode(user), url.toString())
            }
        }
    }

    /** One bridge status check immediately precedes each direct RFC 8628 poll. */
    private fun pollGrant(session: Joined, grant: Grant, bridge: Reply) {
        if (session !== joined) return
        if (bridge.status != 202 || now() >= grant.expires) {
            post {
                if (session !== joined) return@post
                when {
                    now() >= grant.expires || bridge.status == 410 -> {
                        if (bridge.status == 410) joined = null
                        enter(EXPIRED)
                    }
                    bridge.status == 429 || bridge.status == 0 || bridge.status >= 500 ->
                        due = now() + maxOf(interval, bridge.retryAfterMs)
                    else -> enter("The computer did not confirm this request. Start again.")
                }
            }
            return
        }
        val result = request(grant.tokenUrl, buildJsonObject {
            put("grant_type", PortalSignIn.DEVICE_CODE_GRANT)
            put("client_id", PortalSignIn.CLIENT_ID)
            put("device_code", grant.deviceCode)
        })
        if (result.status == 200) {
            finishGrant(session, grant, result)
            return
        }
        post {
            if (session !== joined) return@post
            val error = result.text("error")
            when {
                now() >= grant.expires || error == "expired_token" || error == "invalid_grant" -> enter(EXPIRED)
                error == "access_denied" -> enter("Sign-in declined. Start again on the computer.")
                error == "slow_down" || result.status == 429 -> {
                    interval += PortalSignIn.SLOW_DOWN_SECONDS * 1000L
                    due = now() + maxOf(interval, result.retryAfterMs)
                }
                error == "authorization_pending" || result.status == 0 || result.status == 408 || result.status >= 500 ->
                    due = now() + maxOf(interval, result.retryAfterMs)
                else -> enter("The device sign-in failed. Start again on the computer.")
            }
        }
    }

    private fun finishGrant(session: Joined, grant: Grant, result: Reply) {
        val token = result.text("access_token")?.takeIf(SessionBearer::sendable)
        val isPortal = grant.audience != null
        fun active() = session === joined && now() < grant.expires
        val account = if (active() && token != null && grant.audience != null)
            portal?.checkPair(result.json, grant.audience, session.server) else null
        val email = if (isPortal) account?.account?.email else result.text("email")
        // The Portal listed the server for this account and its /health answered (checkPair above). No other gets the token.
        val identity = if (active() && token != null && !email.isNullOrBlank() && email.none { it.isISOControl() } &&
            result.text("token_type").equals("Bearer", ignoreCase = true)
        ) request(ServerAddress.route(session.server, "authenticate", "whoami"), bearer = token) else null
        val via = if (isPortal) "portal-device" else "shell-token"
        val verified = identity?.status == 200 && identity.text("via") == via && identity.text("email").equals(email, true)
        val finished = verified && active() && send(session.server, "finish", deviceBody(session.code)).status == 204
        fun revoke() {
            if (isPortal) {
                val refresh = result.text("refresh_token")?.takeIf(SessionBearer::sendable)
                if (refresh != null) portal?.revoke(refresh)
                else if (token != null) portal?.revoke(token, accessToken = true)
            } else if (token != null) ScanServerClient(session.server, client).logout(token)
        }
        if (!finished || !active()) {
            revoke()
            post {
                if (session === joined) enter(if (verified) EXPIRED else
                    "This account could not use the selected Scan server. Check your choice and start again.")
            }
            return
        }
        post {
            val saved = active() && if (account != null) keepPortal(account)
                else token != null && email != null && keep(ShellSession(token, session.server.toString(), email))
            if (!saved) cleanup { revoke() }
            if (session !== joined) return@post
            joined = null
            if (saved) show(Step.DONE, "Signed in")
            else enter("Could not save the sign-in. Check your account in Settings and try again.")
        }
    }

    fun cancel() {
        generation++
        pending = null
        val session = joined
        joined = null
        step = Step.ENTRY
        if (session != null) abort(session.server, session.code)
    }

    private fun abort(server: HttpUrl, code: String) = cleanup { send(server, "cancel", deviceBody(code)) }

    private fun cleanup(task: () -> Unit) {
        try {
            io.execute(task)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // The activity may have been destroyed after the token arrived but before the panel processed it.
            client.dispatcher.executorService.execute(task)
        }
    }

    private fun deviceBody(code: String) = buildJsonObject { put("deviceCode", code) }

    private class Reply(val status: Int, val json: JsonObject? = null, val retryAfterMs: Long = 0) {
        fun text(key: String) = (json?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
        fun number(key: String) = (json?.get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toIntOrNull()
        fun has(key: String) = json?.containsKey(key) == true
    }

    private fun send(server: HttpUrl, path: String, body: JsonObject) =
        request(ServerAddress.route(server, "authenticate", "pair", path), body)

    private fun request(url: HttpUrl, body: JsonObject? = null, bearer: String? = null): Reply {
        return try {
            val request = Request.Builder().url(url).apply {
                if (body != null) post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
                if (bearer != null) header("Authorization", "Bearer $bearer")
            }.build()
            client.newCall(request).execute().use { response ->
                val json = if (response.code == 200 || response.code in 400..499) {
                    val text = response.peekBody(32_768).string()
                    runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()
                } else null
                val retry = response.header("Retry-After")?.toLongOrNull()?.coerceIn(0L, 600L) ?: 0L
                Reply(response.code, json, retry * 1000L)
            }
        } catch (_: Exception) {
            // Never echo a URL, token, raw server response or exception to the panel or logs.
            Reply(0)
        }
    }

    companion object {
        /**
         * What the panel says when a redirect answers the join. A Companion Hub's login answers so when a request brings no
         * sign-in, and a pairing has none to bring. A new QR would end the same way, so this names the button that gets through.
         */
        const val LOGIN_IN_FRONT =
            "This server has a login in front of it, as on a Companion Hub. A QR or code cannot get through. Choose “Use phone” below."

        private const val POLL_MS = 2000L
        private const val EXPIRED = "Code expired or cancelled. Check the server, then get a new QR on your computer. Keep that tab open."
        private val AUDIENCE = Regex("""urn:ci:device:[^,\s]{1,256}""")
        private val PUBLIC_CODE = Regex("[ABCDEFGHJKMNPQRSTVWXYZ]{8}")
        private val DEVICE_CODE = Regex("[A-Za-z0-9_-]{43}")
        private val MATCH = Regex("[0-9]{6}")
    }
}
