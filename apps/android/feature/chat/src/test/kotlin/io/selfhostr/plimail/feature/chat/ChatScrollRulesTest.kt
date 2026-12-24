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

    @Test
    fun `a message follows the newest only on the newest page and not while a jump is under way`() {
        assertTrue(ChatScrollRules.followsMessage(detached = false, jumping = false, firstVisibleIndex = 0, mine = false))
        assertTrue(ChatScrollRules.followsMessage(detached = false, jumping = false, firstVisibleIndex = 30, mine = true))
        assertFalse(ChatScrollRules.followsMessage(detached = false, jumping = false, firstVisibleIndex = 30, mine = false))
        // A page around an old message, or the jump itself: the "newest" of the page is not the thread's.
        assertFalse(ChatScrollRules.followsMessage(detached = true, jumping = false, firstVisibleIndex = 0, mine = true))
        assertFalse(ChatScrollRules.followsMessage(detached = false, jumping = true, firstVisibleIndex = 0, mine = true))
    }

    @Test
    fun `older and newer pages wait for the jump`() {
        assertFalse(ChatScrollRules.mayLoadMore(true))
        assertTrue(ChatScrollRules.mayLoadMore(false))
    }

    @Test
    fun `an original is lifted a third of the viewport, never out of the top`() {
        assertEquals(300f, ChatScrollRules.liftOriginal(offset = 0, size = 100, viewport = 900))
        // Near the top of the page (nothing older to scroll past): only what is left above it.
        assertEquals(50f, ChatScrollRules.liftOriginal(offset = 750, size = 100, viewport = 900))
        assertEquals(0f, ChatScrollRules.liftOriginal(offset = 800, size = 100, viewport = 900))
        assertEquals(0f, ChatScrollRules.liftOriginal(offset = 850, size = 100, viewport = 900))
    }

    @Test
    fun `three messages that came at once do not take the reader's place away`() {
        // Read before they are laid out: at the end (the newest row, or a day header over it), or higher up.
        assertTrue(ChatScrollRules.wasAtEnd(0))
        assertTrue(ChatScrollRules.wasAtEnd(1))
        assertFalse(ChatScrollRules.wasAtEnd(2))
        assertFalse(ChatScrollRules.wasAtEnd(40))
    }
}
