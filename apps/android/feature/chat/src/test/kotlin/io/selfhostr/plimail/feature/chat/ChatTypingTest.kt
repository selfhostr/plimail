package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatTypingTest {
    private val lea = Typist("u1", "Léa")
    private val omar = Typist("u2", "Omar")
    private val zoe = Typist("u3", "Zoé")

    @Test
    fun `typing is a changed text that is there, in the cases of the spec only`() {
        assertTrue(ChatTyping.isTyping("", "B", editing = false, newPost = false, forBot = false))
        assertTrue(ChatTyping.isTyping("Bon", "Bonj", editing = false, newPost = false, forBot = false))
        // Emptied, blank, unchanged, only shortened: not typing.
        assertFalse(ChatTyping.isTyping("Bon", "", editing = false, newPost = false, forBot = false))
        assertFalse(ChatTyping.isTyping("", "  \n", editing = false, newPost = false, forBot = false))
        assertFalse(ChatTyping.isTyping("Bon", "Bon", editing = false, newPost = false, forBot = false))
        assertFalse(ChatTyping.isTyping("Bonjour", "Bonjou", editing = false, newPost = false, forBot = false))
        // While a message is edited, a new post is written, or for a bot's command.
        assertFalse(ChatTyping.isTyping("", "B", editing = true, newPost = false, forBot = false))
        assertFalse(ChatTyping.isTyping("", "B", editing = false, newPost = true, forBot = false))
        assertFalse(ChatTyping.isTyping("", "!dj", editing = false, newPost = false, forBot = true))
    }

    @Test
    fun `the throttle lets one signal through every 4 s and forgets one that could not leave`() {
        val t = TypingThrottle()
        var sent = 0
        assertTrue(t.tryNow(1_000) { sent++; true })
        assertFalse(t.tryNow(4_999) { sent++; true })
        assertTrue(t.tryNow(5_000) { sent++; true })
        assertEquals(2, sent)
        // No socket: nothing left, so the next keystroke may try again at once.
        val u = TypingThrottle()
        assertFalse(u.tryNow(1_000) { false })
        assertTrue(u.tryNow(1_001) { true })
        u.reset()
        assertTrue(u.tryNow(1_002) { true })
    }

    @Test
    fun `who is typing, first to start first, and what the line says`() {
        assertEquals(TypingLine.Nobody, ChatTyping.line(emptyList()))
        val one = ChatTyping.note(emptyList(), lea)
        assertEquals(TypingLine.One("Léa"), ChatTyping.line(one))
        assertSame(one, ChatTyping.note(one, lea))
        val two = ChatTyping.note(one, omar)
        assertEquals(TypingLine.Two("Léa", "Omar"), ChatTyping.line(two))
        assertEquals(TypingLine.Several, ChatTyping.line(ChatTyping.note(two, zoe)))
        assertEquals(listOf(omar), ChatTyping.remove(two, "u1"))
        assertSame(two, ChatTyping.remove(two, "nobody"))
    }

    @Test
    fun `a signal belongs to the thread or to the post it names, never to the list of posts`() {
        assertTrue(ChatTyping.belongsHere("c", null, "c", null, postsList = false))
        assertFalse(ChatTyping.belongsHere("c", "p1", "c", null, postsList = false))
        assertTrue(ChatTyping.belongsHere("c", "p1", "c", "p1", postsList = false))
        assertFalse(ChatTyping.belongsHere("c", "p2", "c", "p1", postsList = false))
        assertFalse(ChatTyping.belongsHere("other", null, "c", null, postsList = false))
        assertFalse(ChatTyping.belongsHere("c", null, "c", null, postsList = true))
    }

    @Test
    fun `a screen reader is told of somebody not announced in the last minute`() {
        val s = TypingSpeech()
        assertFalse(s.fresh(emptyList(), 0))
        assertTrue(s.fresh(listOf(lea), 1_000))
        assertFalse(s.fresh(listOf(lea), 20_000))
        assertTrue(s.fresh(listOf(lea, omar), 30_000))
        assertFalse(s.fresh(listOf(lea, omar), 40_000))
        assertTrue(s.fresh(listOf(lea), 100_000))
    }
}
