package io.selfhostr.plimail.feature.widgets

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.ZoneId

class WidgetSessionTest {
    private val mock = MockServer(token = "plmd_test")

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `a widget that finds the token ended keeps what it shows and the session, and renews nothing`() = runTest {
        val sessions = SessionRepository(InMemorySessionStore(), mock.current, screen = AppOnScreen(false))
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_test", "d", "noe"))
        repeat(4) { mock.enqueueJson(401, """{"error":"Not authenticated","code":"invalid_token"}""") }
        val before = AgendaSnapshot(updatedAt = 1, events = emptyList(), calendars = emptyList())
        val read = AgendaSnapshotReader(mock.api()).read(2, ZoneId.of("Europe/Zurich"), before)
        assertEquals(before.copy(updatedAt = 2), read)
        assertTrue(sessions.state.value is AuthState.SignedIn)
        // AgendaWidgetWorker asks nothing more until the app is opened.
        assertTrue(mock.current.waitsForApp)
        repeat(mock.server.requestCount) { assertEquals("GET", mock.server.takeRequest().method) }
    }
}
