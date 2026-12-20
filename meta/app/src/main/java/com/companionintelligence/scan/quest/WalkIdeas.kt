package com.companionintelligence.scan.quest

import com.companionintelligence.scan.quest.vision.NanoDet

/** Suggestions are fixed questions. Never include an edited tag or an identifier in a draft. */
internal object WalkIdeas {
    data class Idea(val question: String, val tags: Set<String>)

    private val ideas = listOf(
        Idea("What should I photograph for a move-in checklist?", emptySet()),
        Idea("Which ingredients should I confirm before choosing a recipe?",
            setOf("apple", "banana", "carrot", "broccoli", "orange", "oven", "refrigerator")),
        Idea("Inventory my office. Which items might be duplicates?", setOf("laptop", "keyboard", "mouse")),
        Idea("Write a short garden poem using the tags in this walk.", setOf("potted plant", "bench", "bird")),
        Idea("What should I double-check before packing for a trip?", setOf("backpack", "suitcase", "handbag")),
        Idea("What should I measure before a remodel?", setOf("sink", "toilet", "microwave")),
        Idea("How could I plan a pillow fort here?", setOf("bed", "couch", "teddy bear")),
        Idea("How could I arrange the furniture for a party?", setOf("chair", "couch", "dining table")),
        Idea("What equipment should I check before building a PC?", setOf("keyboard", "mouse", "laptop")),
        Idea("Which possible workshop fire hazards should I inspect in person?", emptySet()),
    )

    /** Only recalculate on a press. New detections must never overwrite an unsent draft. */
    fun next(tags: Set<String>, current: String): Idea {
        val ordered = ideas.sortedByDescending { it.tags.count(tags::contains) }
        return ordered[(ordered.indexOfFirst { it.question == current } + 1) % ordered.size]
    }

    /** Exact local commands only, for both keyboard and headset speech. */
    private val find = Regex("""(?:find|highlight|where is|where are|show me) (?:all )?(?:the )?(.+)""")
    private val spaces = Regex("""\s+""")

    fun target(text: String): String? {
        val command = text.trim().lowercase().replace(spaces, " ").trimEnd('.', '?', '!')
        val noun = find.matchEntire(command)?.groupValues?.get(1) ?: return null
        return NanoDet.knownKind(noun) ?: NanoDet.knownKind(noun.removeSuffix("s"))
            ?: NanoDet.knownKind(noun.removeSuffix("es"))
    }
}
