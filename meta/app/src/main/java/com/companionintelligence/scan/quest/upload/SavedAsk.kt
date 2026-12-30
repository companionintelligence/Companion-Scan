package com.companionintelligence.scan.quest.upload

import com.companionintelligence.scan.quest.auth.SentAs

/** A voluntary Stop can retain counts in memory until the receipt arrives. Never rehydrate
 * them from a recovered upload, consult the current camera, or retain a mesh or a photo. */
internal class SavedAsk(
    val owner: SentAs, private val grant: String, private val session: String,
    private val generation: Long, private val epoch: Int, private val roomPlanes: Int,
    val counts: WalkCounts,
) {
    /** Check both on Send and on delivery. A new sign-in or grant cannot adopt this walk. */
    fun sameWalk(user: SentAs?, grantId: String?, walk: Long, origin: Int,
                 upload: KeyframeUploader.Status, roomAllowed: Boolean) =
        owner.signedIn() && owner == user && grant.isNotBlank() && grantId == grant &&
            session.isNotBlank() && upload.sessionId == session && upload.server?.isHttps == true &&
            upload.server.toString() == owner.server && walk == generation && origin == epoch &&
            !upload.signInRequired && (roomPlanes == 0 || roomAllowed)

    fun verified(upload: KeyframeUploader.Status) =
        upload.state == KeyframeUploader.State.FINISHED && upload.finalized && upload.sent > 0 &&
            upload.queued == 0 && upload.failed == 0 && upload.room?.complete != false &&
            (roomPlanes == 0 || upload.room?.count == roomPlanes)
}
