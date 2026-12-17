package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** « Regrouper les mails par conversation »: off by default, kept on the phone, on the server once it is named. */
class ConversationGroupingTest {
    private val mock = MockServer(token = "plmd_t")
    private val prefs = InMemoryConversationGroupingPrefs()

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `off by default, kept on the phone without a server preference`() = runTest {
        val grouping = ConversationGrouping(prefs, mock.api<AuthApi>())
        assertNull(ConversationGrouping.SERVER_PREF)
        assertFalse(grouping.grouped.value)

        grouping.setGrouped(true)
        assertTrue(grouping.grouped.value)
        assertTrue(prefs.grouped)
        grouping.refresh()
        assertTrue(ConversationGrouping(prefs, mock.api<AuthApi>()).grouped.value)
        assertEquals(0, mock.server.requestCount)
    }

    @Test
    fun `with a server preference, reads it and writes it`() = runTest {
        // Any boolean of the preferences stands in for the web's future one.
        val pref = ConversationGroupingServerPref("tasksEnabled") { it.tasksEnabled }
        val grouping = ConversationGrouping(prefs, mock.api<AuthApi>(), pref)

        mock.enqueueJson(200, """{"tasksEnabled":true}""")
        grouping.refresh()
        assertTrue(grouping.grouped.value)
        assertTrue(prefs.grouped)

        mock.enqueueJson(200, """{"ok":true}""")
        grouping.setGrouped(false)
        assertFalse(grouping.grouped.value)
        mock.server.takeRequest()
        val patch = mock.server.takeRequest()
        assertEquals("PATCH", patch.method)
        assertEquals("""{"tasksEnabled":false}""", patch.body.readUtf8())
    }

    @Test
    fun `a refused write puts the choice back`() = runTest {
        val grouping = ConversationGrouping(prefs, mock.api<AuthApi>(), ConversationGroupingServerPref("tasksEnabled") { it.tasksEnabled })
        mock.enqueueJson(500, """{"error":"internal"}""")
        assertThrows<Exception> { grouping.setGrouped(true) }
        assertFalse(grouping.grouped.value)
        assertFalse(prefs.grouped)
    }
}
