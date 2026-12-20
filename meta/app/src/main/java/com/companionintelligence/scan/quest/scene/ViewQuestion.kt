package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.upload.CompanionReply
import com.companionintelligence.scan.quest.vision.NanoDet
import java.util.Locale

/** Local answers only. A nearby tag is a lead, never proof of a grasp.
 * No hand positions, poses, or private names enter the conversation history. */
internal fun viewQuestion(
    question: String, eye: RigidPose?, selection: Long?, anchors: List<SceneAnchor>,
    planes: List<RoomPlane>, hands: () -> List<Vec3>,
): CompanionReply? {
    val query = question.lowercase(Locale.ROOT).trim().trimEnd('.', '?', '!').replace('’', '\'')
    val mode = when (query) {
        "what am i looking at", "what's in front of me", "what is in front of me" -> "View"
        "what am i holding", "what's in my hand", "what is in my hand" -> "Hand"
        "what have i selected", "what did i select", "what's selected" -> "Selection"
        else -> return null
    }
    if (eye == null || !eye.isFinite() || eye.rotation.norm() !in .95..1.05)
        return CompanionReply("Restore tracking and ask again.", guide = true, answered = false)
    val forward = eye.rotation.rotate(Vec3.Z)
    val positions = if (mode == "Hand") hands() else emptyList()
    val tag = anchors.singleOrNull { candidate ->
        val offset = candidate.center - eye.position
        val d = offset.length()
        d in .12..10.0 && !planes.blocks(eye.position, candidate.center) && when (mode) {
            "Selection" -> candidate.id == selection
            "Hand" -> positions.any { (it - candidate.center).length() <= .12 } &&
                candidate.halfSize.length() <= .30
            else -> forward.dot(offset) / d >= .9962
        }
    }
    val noun = tag?.takeUnless { it.uncertain }?.let { NanoDet.knownKind(it.label) }
    val text = when {
        noun == null && mode == "Hand" -> "I can’t verify a grip. Hold one tagged item in view and try again."
        noun == null -> "No clear match. Select one visible tag or scan it from another angle."
        mode == "Selection" -> "Selected tag · $noun"
        mode == "Hand" -> "Possible $noun near a tracked hand. I can’t verify a grip."
        else -> "Tag near the center of your view · $noun"
    }
    return CompanionReply("On this headset  ·  $text", find = noun, guide = noun == null)
}
