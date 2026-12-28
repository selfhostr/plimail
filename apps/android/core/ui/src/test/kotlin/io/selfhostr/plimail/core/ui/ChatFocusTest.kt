package io.selfhostr.plimail.core.ui

import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatFocusTest {
    @AfterEach
    fun forget() = ChatFocus.reset()

    @Test
    fun `a push is shown when no conversation is open, or another one is`() {
        assertFalse(ChatFocus.swallow("c1"))
        ChatFocus.opened("c2")
        assertFalse(ChatFocus.swallow("c1"))
    }

    @Test
    fun `a push for the open conversation is swallowed and asks that thread to reload at once`() = runTest {
        val seen = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { ChatFocus.refresh.collect { seen += it } }
        ChatFocus.opened("c1")
        assertTrue(ChatFocus.swallow("c1"))
        assertEquals(listOf("c1"), seen)
        job.cancel()
    }

    @Test
    fun `once the thread leaves the front the next push is shown again, and a stale leave changes nothing`() {
        ChatFocus.opened("c1")
        ChatFocus.closed("c1")
        assertFalse(ChatFocus.swallow("c1"))
        // Another thread opened before the first one finished leaving: it stays open.
        ChatFocus.opened("c1")
        ChatFocus.opened("c2")
        ChatFocus.closed("c1")
        assertTrue(ChatFocus.swallow("c2"))
    }
}
