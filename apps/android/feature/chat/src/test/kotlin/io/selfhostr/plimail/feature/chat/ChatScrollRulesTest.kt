package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatScrollRulesTest {
    @Test
    fun `a new post is followed from the bottom and not from higher up`() {
        // Read before the new row is laid out: at the bottom (0), a row or two up (a day header between), far up.
        assertTrue(ChatScrollRules.followsNewest("p1", "p2", 0))
        assertTrue(ChatScrollRules.followsNewest("p1", "p2", 3))
        assertFalse(ChatScrollRules.followsNewest("p1", "p2", 4))
        assertFalse(ChatScrollRules.followsNewest("p1", "p2", 30))
    }

    @Test
    fun `nothing is followed at the first read, when nothing is new or when there is nothing`() {
        assertFalse(ChatScrollRules.followsNewest(null, "p1", 0))
        assertFalse(ChatScrollRules.followsNewest("p1", "p1", 0))
        assertFalse(ChatScrollRules.followsNewest("p1", null, 0))
    }

    @Test
    fun `the start of a post goes to the top whatever its length`() {
        // Long: its bottom edge is at the bottom of the view, the content goes down by what is above the view.
        assertEquals(1500f, ChatScrollRules.postStartDelta(2300, 800))
        // Short: it goes up so that its replies show below it.
        assertEquals(-500f, ChatScrollRules.postStartDelta(300, 800))
    }
}
