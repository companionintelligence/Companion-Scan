package com.companionintelligence.scan.quest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WalkIdeasTest {
    @Test
    fun promptsCoverTenWalksAndPutRelevantLabelsFirst() {
        for ((label, opening) in listOf(
            "chair" to "party", "bed" to "pillow fort", "potted plant" to "garden",
            "suitcase" to "packing", "laptop" to "office", "banana" to "recipe", "sink" to "remodel",
        )) {
            val items = setOf(label)
            val first = WalkIdeas.next(items, "").question
            assertTrue(first, first.contains(opening))
            val prompts = generateSequence(first) { WalkIdeas.next(items, it).question }.take(11).toList()
            assertEquals(10, prompts.distinct().size)
            assertEquals(first, prompts.last())
            assertTrue(prompts.all { it.length <= 240 })
            assertTrue(prompts.any { it.contains("building a PC") })
            assertTrue(prompts.any { it.contains("move-in") })
            assertTrue(prompts.any { it.contains("workshop") && it.contains("in person") })
        }
    }

    @Test
    fun noCustomLabelsOrPeopleInPromptsOrCommands() {
        val none = WalkIdeas.next(emptySet(), "")
        assertEquals(none, WalkIdeas.next(setOf("Alice's laptop", "person"), ""))
        assertEquals("chair", WalkIdeas.target(" WHERE  are the Chairs? "))
        assertEquals("potted plant", WalkIdeas.target("Highlight all the potted plants!"))
        assertEquals("couch", WalkIdeas.target("Show me couches"))
        assertEquals("scissors", WalkIdeas.target("Find scissors"))
        assertNull(WalkIdeas.target("Find Alice's laptop"))
        assertNull(WalkIdeas.target("Find the person"))
        assertNull(WalkIdeas.target("Find the chairs and sell them"))
        assertNull(WalkIdeas.target("How many chairs?"))
    }
}
