package com.companionintelligence.scan.quest.auth

/**
 * A sign-in the app started: its verifier, the server it was started against, when, and the random state its return must
 * carry back (A-11). The state is null for a sign-in kept by a build from before it.
 */
data class PendingSignIn(val verifier: String, val server: String, val startedAtMs: Long, val state: String? = null) {
    /** Never the verifier or the state: this may end up in a log. */
    override fun toString() = "PendingSignIn(server=$server, startedAtMs=$startedAtMs)"
}

/**
 * The session a sign-in ended in: the server's signed session token, valid for seven days, and the server that issued it,
 * as the base address the person saved. The token is sent only to that server's origin (SessionBearer).
 */
data class ShellSession(val token: String, val server: String, val email: String?) {
    /** Never the token: this may end up in a log. */
    override fun toString() = "ShellSession(server=$server, email=$email)"
}

/**
 * Where the sign-in state is kept between launches. The app keeps it in its private preferences (AppSettings), which the
 * manifest leaves out of backup, sealed with a key in the Android Keystore (SecretBox): the verifier and the token are
 * never written in plain text. The tests keep it in memory.
 */
interface SignInStore {
    var pending: PendingSignIn?
    var session: ShellSession?

    /** The latest return codes the app was handed, most recent first, so that none is used twice. */
    var seenCodes: List<String>
}
