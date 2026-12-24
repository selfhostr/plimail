package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarkReadTest {
    private val mock = MockServer(token = "plmd_test")

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `marks the pushed message read on the server`() = runTest {
        mock.server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody("""{"ok":true,"updated":["11111111-0000-4000-8000-000000000001"]}"""))
        assertTrue(MarkRead(mock.api()).run("11111111-0000-4000-8000-000000000001"))
        val request = mock.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/mail/messages/bulk-read", request.requestUrl!!.encodedPath)
        val body = request.body.readUtf8()
        assertTrue(body.contains("11111111-0000-4000-8000-000000000001"))
        assertTrue(body.contains("\"read\":true") || body.contains("\"is_read\":true"))
    }

    @Test
    fun `a failure is reported, so the notification stays`() = runTest {
        mock.server.enqueue(MockResponse().setResponseCode(500).setBody("""{"error":"x"}"""))
        assertFalse(MarkRead(mock.api()).run("m1"))
    }

    @Test
    fun `a push that finds the token ended ends no session and renews nothing, the app is to be opened`() = runTest {
        val sessions = SessionRepository(InMemorySessionStore(), mock.current, screen = AppOnScreen(false))
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_test", "d", "noe"))
        mock.enqueueJson(401, """{"error":"Not authenticated","code":"invalid_token"}""")
        assertFalse(MarkRead(mock.api()).run("11111111-0000-4000-8000-000000000001"))
        assertTrue(sessions.state.value is AuthState.SignedIn)
        assertTrue(mock.current.waitsForApp)
        assertEquals(1, mock.server.requestCount)
    }
}
