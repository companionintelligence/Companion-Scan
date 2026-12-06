package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.upload.ServerAddress
import okhttp3.HttpUrl

/**
 * The Scan server the app sends scans to, and where its address came from, chosen as Unity's ScanApp.CurrentServer does:
 * the Scan server the signed-in Companion Account lists (PortalSignIn.discover), once it answers from this headset; else
 * the address typed in Settings, usable or not; else none.
 *
 * The account's server comes first: it is the person's own, found by their sign-in, and the one the Portal's token goes to
 * (SessionBearer). The typed address is the way to a server the account does not list (one on the home network, a test
 * server), so it is used while the account lists no Scan server, or none that answers, and is kept for then: Settings says
 * which is in use and why, and can clear it. A typed address that cannot be used is still the choice when there is no
 * account server, and the panel says to fix it. A scan keeps the server it began with (the uploader holds its client),
 * whatever the choice is by the time it is saved, and consent is given per server (ScanConsent), so a scan to the other
 * server asks again. The Portal's token never goes to a typed address, so a typed server gets the browser sign-in.
 */
internal data class ServerChoice(
    /** The address chosen, parsed; null when there is none. */
    val parsed: ServerAddress.Parsed?,
    /** True when it is the Scan server the Companion Account lists, not an address typed in Settings. */
    val found: Boolean,
) {
    /** The chosen server's base address, or null when none is chosen or it cannot be used. */
    val baseUrl: HttpUrl? get() = (parsed as? ServerAddress.Parsed.Ok)?.baseUrl

    companion object {
        val NONE = ServerChoice(null, found = false)

        /**
         * [typed] is Settings' saved address ("" when none is saved); [found] the base address of the Scan server the account
         * lists, once it has answered from this headset (PortalSignIn.foundScanServer), or null.
         */
        fun of(typed: String, found: String?): ServerChoice = when {
            found != null -> ServerChoice(ServerAddress.parse(found), found = true)
            typed.isNotBlank() -> ServerChoice(ServerAddress.parse(typed), found = false)
            else -> NONE
        }
    }
}
