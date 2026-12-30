package com.companionintelligence.scan.quest.scene

import java.util.Locale

/** Constrained, local questions. A transcript never becomes an action, a request or a log message. */
enum class SceneQuestion(val prompt: String) {
    WHAT("What is it?"), WHERE("Where is it?"), COUNT("How many?"), GUIDE("Next view");

    companion object {
        fun spoken(phrase: String): SceneQuestion? = when (
            phrase.trim().lowercase(Locale.ROOT).trimEnd('?', '.', '!').replace("’", "'")
        ) {
            "what", "what is it", "what is that", "what is this", "what's this", "what's that" -> WHAT
            "where", "where is it", "where's that", "where is that", "where is this" -> WHERE
            "how many", "how many of these", "count", "count these" -> COUNT
            "next view", "scan tips", "what's next", "what should i scan next" -> GUIDE
            else -> null
        }
    }
}

/** One selected outline, in the frame OR room list visible when Ask was pressed. No global identity is inferred. */
internal data class SceneFocus(
    val label: String,
    val detail: String,
    val count: Int,
    val frame: Int?,
    val box: List<Float>?,
    val includesHeld: Boolean = frame != null && box == null,
    /** What [count] counts, when [label] is the name the walk's server gave this one object. */
    val detectedAs: String? = null,
) {
    private val kind: String get() = detectedAs ?: label

    fun answer(question: SceneQuestion): String {
        val mapped = frame == null
        return when (question) {
            SceneQuestion.WHAT -> if (mapped) "$label from Quest Space Setup. ${detail.removePrefix("Quest Space Setup · ")}"
                else if (box == null) "Possible $label. $detail. This marker comes from an earlier view."
                else "Possible $label. $detail. The camera saw it in frame $frame."
            SceneQuestion.WHERE -> if (mapped) "Look for the yellow $label outline in your mapped room."
                else {
                    val b = box
                    if (b == null) return "No reliable position in this frame. Look for the yellow $label marker from an earlier view."
                    if (b.size != 4 || b.any { it !in 0f..1f } || b[0] >= b[2] || b[1] >= b[3]) {
                        return "No reliable position for $label in this frame."
                    }
                    val x = (b[0] + b[2]) * 0.5f
                    val y = (b[1] + b[3]) * 0.5f
                    val horizontal = if (x < .33f) "left" else if (x > .67f) "right" else "center"
                    val vertical = if (y < .33f) "top" else if (y > .67f) "bottom" else "middle"
                    "$label appeared at $vertical $horizontal in frame $frame. Distance and room position are unknown."
                }
            SceneQuestion.COUNT -> if (mapped) {
                val noun = if (count == 1) "outline" else "outlines"
                "The room map has $count $noun labeled “$kind”. A surface may have several parts."
            } else if (includesHeld) {
                val noun = if (count == 1) "marker" else "markers"
                "This list has $count $noun labeled “$kind”. It includes earlier views."
            } else {
                val noun = if (count == 1) "box" else "boxes"
                "Frame $frame has $count $noun labeled “$kind”. Other views may repeat the same object."
            }
            SceneQuestion.GUIDE -> error("Guidance comes from current capture state")
        }
    }
}
