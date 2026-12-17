package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** « Regrouper les mails par conversation »: the `groupByConversation` preference, off by default. */
class ConversationGroupingTest {
    private val mock = MockServer(token = "plmd_t")
    private val prefs = InMemoryConversationGroupingPrefs()

    private fun grouping() = ConversationGrouping(prefs, mock.api<AuthApi>(), mock.api<PreferencesJsonApi>())

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `off by default and when the server has no such key, threadedView is not read`() = runTest {
        val grouping = grouping()
        assertFalse(grouping.grouped.value)
        prefs.grouped = true
        val kept = grouping()
        assertTrue(kept.grouped.value)
        mock.enqueueJson(200, """{"threadedView":true,"tasksEnabled":true}""")
        kept.refresh()
        assertFalse(kept.grouped.value)
        assertFalse(prefs.grouped)
        assertEquals("/api/auth/preferences", mock.server.takeRequest().path)
    }

    @Test
    fun `reads groupByConversation, and writes it with a PATCH`() = runTest {
        val grouping = grouping()
        mock.enqueueJson(200, """{"groupByConversation":true}""")
        grouping.refresh()
        assertTrue(grouping.grouped.value)
        assertTrue(prefs.grouped)

        mock.enqueueJson(200, """{"ok":true}""")
        grouping.setGrouped(false)
        assertFalse(grouping.grouped.value)
        mock.server.takeRequest()
        val patch = mock.server.takeRequest()
        assertEquals("PATCH", patch.method)
        assertEquals("/api/auth/preferences", patch.path)
        assertEquals("""{"groupByConversation":false}""", patch.body.readUtf8())
    }

    @Test
    fun `an unreachable server keeps the phone's value`() = runTest {
        prefs.grouped = true
        val grouping = grouping()
        mock.enqueueJson(500, """{"error":"internal"}""")
        grouping.refresh()
        assertTrue(grouping.grouped.value)
    }

    @Test
    fun `a refused write puts the choice back`() = runTest {
        val grouping = grouping()
        mock.enqueueJson(500, """{"error":"internal"}""")
        assertThrows<Exception> { grouping.setGrouped(true) }
        assertFalse(grouping.grouped.value)
        assertFalse(prefs.grouped)
    }
}
