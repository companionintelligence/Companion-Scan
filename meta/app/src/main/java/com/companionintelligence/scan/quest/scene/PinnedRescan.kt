package com.companionintelligence.scan.quest.scene

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.pose.Vec3
import com.companionintelligence.scan.quest.upload.CompanionReply
import com.companionintelligence.scan.quest.vision.NanoDet
import java.util.Locale

internal sealed interface RescanCommand {
    data class Pin(val subject: String? = null) : RescanCommand
    data class Status(val subject: String? = null, val pointed: Boolean = false) : RescanCommand
    data object Stop : RescanCommand
    data object Retry : RescanCommand
    data object Clarify : RescanCommand
}

// Also used at the outgoing request boundary. Compile once, outside panel updates.
private val whitespace = Regex("""[\s\p{Z}]+""")
private const val SEPARATOR = """(?:[,:.] ?| )"""
private val requestPrefix = Regex("""^(?:(?:please|(?:can|could|would) you)$SEPARATOR)+""")
private val requestEnd = Regex(""",? please$""")
private val stopGuide = Regex("""stop guiding(?: me)?|(?:stop|dismiss|cancel|close) (?:the )?(?:guide|rescan)""")
private val statusQuery = Regex(
    """(?:did that work|how about now|what about now|rescan (?:status|help)|check this rescan|what (?:else )?do you (?:still )?need|where (?:do|should) i (?:aim|point|look)(?: the camera)?|why (?:isn['’]t it|is it not) (?:confirmed|verified|working))(?: yet| now)?""")
private val retryGuide = Regex(
    """(?:re[- ]?scan (?:it|the same (?:spot|one|tag|object))(?: again)?|try the same (?:spot|one) again|retry (?:the )?rescan)""")
private val namedStatus = Regex(
    """(?:did (?:you|we) (?:get|capture|verify) (.+?)|is (.+?) (?:done|verified|confirmed|enough))(?: yet| now)?""")
private val pinRequest = Regex(
    """(?:help me |guide me (?:to |through )?)?(?:re[- ]?scan|check again|take another look at)$SEPARATOR(?:please$SEPARATOR)?(.+)""")
private val selection = Regex(
    """(?:the )?selected(?: one| tag| object)?|the selection|it|(?:this|that)(?: one| tag| object)?""")
private val article = Regex("""^(?:this|that|the|my|a) """)

/** A name can constrain the current selection, never substitute for one. Unknown
 * rescan subjects stay on the headset and are not retained in a command. */
internal fun rescanCommand(text: String): RescanCommand? {
    if (text.isBlank()) return null
    val words = text.trim().lowercase(Locale.ROOT).replace(whitespace, " ").trimEnd('.', '?', '!', ' ')
        .replaceFirst(requestPrefix, "").replaceFirst(requestEnd, "")
    if (stopGuide.matches(words)) return RescanCommand.Stop
    if (retryGuide.matches(words)) return RescanCommand.Retry
    if (statusQuery.matches(words)) return RescanCommand.Status()
    fun subject(raw: String): String? {
        val kind = raw.replaceFirst(article, "")
        return when (kind) {
            "wall", "floor", "ceiling", "cabinet", "box" -> kind
            else -> NanoDet.knownKind(kind)
        }
    }
    pinRequest.matchEntire(words)?.let {
        val raw = it.groupValues[1]
        if (raw == "it") return RescanCommand.Retry
        if (selection.matches(raw)) return RescanCommand.Pin()
        return RescanCommand.Pin(subject(raw) ?: return RescanCommand.Clarify)
    }
    val status = namedStatus.matchEntire(words) ?: return null
    val raw = status.groupValues[1].ifEmpty { status.groupValues[2] }
    if (raw == "it") return RescanCommand.Status()
    if (selection.matches(raw)) return RescanCommand.Status(pointed = true)
    val pointed = raw.startsWith("this ") || raw.startsWith("that ")
    subject(raw)?.let { return RescanCommand.Status(it, pointed) }
    return if (raw.startsWith("my ") || pointed) RescanCommand.Clarify else null
}

/** One temporary selection for the current walk. Never place this in outgoing chat history. */
internal class PinnedRescan {
    private class Target(
        val id: Long, val name: String, val point: Vec3, val epoch: Int, val after: Long,
        val origin: Vec3, val map: List<RoomPlane>,
    ) {
        var saved = false
        var firstShownNs: Long? = null
    }

    private var target: Target? = null
    val active: Boolean @Synchronized get() = target != null
    @Synchronized fun clear() { target = null }

    private fun name(tag: SceneAnchor) = NanoDet.knownKind(tag.label)
        ?: if (tag.label.trim().equals("cabinet", ignoreCase = true)) "cabinet" else "box"

    private fun matches(pin: Target, tags: List<SceneAnchor>) = pin.id < 0 ||
        tags.singleOrNull { it.id == pin.id }?.let {
            !it.uncertain && name(it) == pin.name && (it.center - pin.point).length() <= .10
        } == true

    // Camera-relative X is also the direction used by the lens projection below.
    // Preserve a side the wearer has started toward. A map can veto a direction,
    // but cannot establish that the wearer's path is clear.
    private fun sideCue(pin: Target, camera: RigidPose): String {
        val axis = camera.rotation.rotate(Vec3.X)
        val source = pin.point - pin.origin
        val right = axis - source * (source.dot(axis) / source.dot(source))
        val length = right.length()
        if (length < .6) return "Face the pin before changing angle."
        val lateral = right * (1 / length)
        val shift = (camera.position - pin.origin).dot(lateral)
        val preferred = if (shift < -.025) -1 else 1
        // Keep the turn beyond five degrees even for distant subjects or
        // when the wearer has moved away. Test the full proposed sightline.
        val baseline = maxOf(.15, .10 * (pin.point - camera.position).length())
        for (attempt in 0..1) {
            val offset = baseline * (if (attempt == 0) preferred else -preferred) - shift
            val candidate = camera.position + lateral * offset
            if (pin.map.blocks(camera.position, candidate) || pin.map.blocks(candidate, pin.point)) continue
            return if (offset > 0) "If clear, shift sideways to your right."
                else "If clear, shift sideways to your left."
        }
        return "No clear side in view. Stop the guide or reframe."
    }

    private fun direction(pin: Target, camera: RigidPose): String {
        val ray = pin.point - camera.position
        val local = camera.rotation.inverse().rotate(ray)
        return when {
            local.z <= 0 -> "Turn slowly until it comes back into view."
            kotlin.math.abs(local.x) > .25 * local.z -> if (local.x > 0) "Turn right slowly." else "Turn left slowly."
            kotlin.math.abs(local.y) > .2 * local.z -> if (local.y > 0) "Tilt up slowly." else "Tilt down slowly."
            pin.map.blocks(camera.position, pin.point) -> "The room map blocks this view. Find a clear angle."
            !changedBearing(pin, ray) -> sideCue(pin, camera)
            else -> "Hold steady for a new photo."
        }
    }

    /** Keep directing a local pin after leaving Ask. Never transmit a tag label, or substitute
     * room geometry or the camera frustum for an actual depth observation. */
    @Synchronized
    fun liveCue(nowNs: Long, epoch: Int, camera: RigidPose?, tags: List<SceneAnchor>, planes: List<RoomPlane>): String? {
        val pin = target ?: return null
        if (pin.epoch != epoch || pin.map != planes) {
            clear()
            return "Room changed. Select the target again."
        }
        if (pin.firstShownNs?.let { nowNs - it > 4_000_000_000L } == true) return null
        if (camera == null || !camera.isFinite() || camera.rotation.norm() !in .95..1.05)
            return "Waiting for camera tracking."
        if (!matches(pin, tags)) return "Bring the pinned box back into view."
        if (!pin.saved) return "Rescan · " + direction(pin, camera)
        if (pin.firstShownNs == null) pin.firstShownNs = nowNs
        return "Side photo saved · Depth unverified"
    }

    @Synchronized
    fun answer(command: RescanCommand, nowNs: Long, epoch: Int, camera: RigidPose?, selected: Long?,
               tags: List<SceneAnchor>, planes: List<RoomPlane>): CompanionReply {
        fun say(words: String, answered: Boolean = true) = CompanionReply("On this headset  ·  $words", answered = answered)
        if (target?.epoch != epoch) clear()
        if (command == RescanCommand.Stop) {
            clear()
            return say("Guide closed. Your scan is still running.")
        }
        if (command == RescanCommand.Clarify)
            return say("I can’t identify that by name. Select one box or surface and tap Rescan.", answered = false)
        if (camera == null || !camera.isFinite() || camera.rotation.norm() !in .95..1.05)
            return say("I need camera calibration and tracking. Check the live view and ask again.")
        if (command is RescanCommand.Status || command == RescanCommand.Retry) {
            val pin = target ?: return say("No active rescan. Select one box or surface and tap Rescan.")
            if (pin.map != planes) {
                clear()
                return say("The room map changed. Select the original target again.")
            }
            // “It” follows the pin. “This one” also requires the current selection,
            // since the wearer may have switched to another box with the same name.
            if (command is RescanCommand.Status && command.pointed && selected == null)
                return say("Select a box or surface first. Ask “Did you get it?” to check the pinned target.")
            // Keep the Rescan control available instead of offering to read a non-answer.
            if (command is RescanCommand.Status &&
                ((command.pointed && selected != pin.id) || (command.subject != null && command.subject != pin.name)))
                return say("That’s a different target. Select it and tap Rescan to switch, or ask “Did you get it?” for the pinned one.",
                    answered = false)
            if (!matches(pin, tags)) return say("I can’t match the original box. Bring it back into view or select it again.")
            if (command == RescanCommand.Retry) {
                // A retry must never be satisfied by an upload already in flight.
                target = Target(pin.id, pin.name, pin.point, pin.epoch, maxOf(pin.after, nowNs), pin.origin, pin.map)
                return say("Checking the same ${pin.name} again. ${direction(pin, camera)}")
            }
            if (pin.saved) return say("Photo saved from another angle toward the pinned ${pin.name}. " +
                "Depth, outline and dimensions are still unverified.")
            val cue = direction(pin, camera)
            return say("Aim at the pinned ${pin.name} from another angle. $cue Pause for a photo.")
        }
        val pick = say("Select one visible box or mapped wall, then ask me to rescan it.", answered = false)
        val id = selected ?: return pick
        val point: Vec3
        val noun: String
        if (id < 0) {
            val surface = planes.singleOrNull { it.id == id && !it.extentOnly } ?: return pick
            noun = surface.label.lowercase(Locale.ROOT).takeIf { it in setOf("wall", "floor", "ceiling") } ?: return pick
            point = surfaceGuide(surface, planes)?.position ?: return pick
        } else {
            val tag = tags.singleOrNull { it.id == id && id > 0 } ?: return pick
            if (tag.uncertain) return say("Show the selected tag from another angle before pinning it.")
            point = tag.center
            noun = name(tag)
        }
        if (command !is RescanCommand.Pin || command.subject != null && noun != command.subject) return pick
        val ray = point - camera.position
        if (ray.length() !in .12..10.0 || camera.rotation.rotate(Vec3.Z).dot(ray) < .75 * ray.length() ||
            planes.blocks(camera.position, point)) return pick
        target = Target(id, noun, point, epoch, nowNs, camera.position, planes.map { it.copy(corners = it.corners.toList()) })
        return say("I pinned the $noun. Keep it in view from another angle. Then ask “Did you get it?”")
    }

    /** Called only for an acknowledged upload or a successful local write. A projected
     * centre in a calibrated frame proves framing only. It cannot prove a clear edge. */
    @Synchronized
    fun accept(timestampNs: Long, epoch: Int, camera: RigidPose, lens: PinholeIntrinsics) {
        val pin = target ?: return
        if (pin.saved || epoch != pin.epoch || timestampNs <= pin.after ||
            !camera.isFinite() || camera.rotation.norm() !in .95..1.05 ||
            lens.width <= 0 || lens.height <= 0 || lens.fx / lens.width !in .1..10.0 ||
            lens.fy / lens.height !in .1..10.0 || lens.cx !in 0.0..lens.width.toDouble() ||
            lens.cy !in 0.0..lens.height.toDouble()) return
        val delta = pin.point - camera.position
        if (delta.length() !in .12..10.0 || pin.map.blocks(camera.position, pin.point)) return
        if (!changedBearing(pin, delta)) return
        val local = camera.rotation.inverse().rotate(delta)
        if (local.z <= 0) return
        val u = (lens.cx + local.x * lens.fx / local.z) / lens.width
        val v = (lens.cy - local.y * lens.fy / local.z) / lens.height
        if (u in 0.05..0.95 && v in 0.05..0.95) pin.saved = true
    }

    // Use the same baseline and five-degree bearing check in the prompt and the receipt.
    private fun changedBearing(pin: Target, delta: Vec3): Boolean {
        val original = pin.point - pin.origin
        val lateral = original.cross(delta).length() / original.length()
        return lateral >= .12 && lateral / delta.length() >= .0872
    }
}
