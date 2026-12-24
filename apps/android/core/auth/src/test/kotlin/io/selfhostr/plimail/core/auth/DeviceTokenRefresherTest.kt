package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant

/** `auth.deviceRefresh` (specs/api/auth.md#authdevicerefresh) against a mock server. */
class DeviceTokenRefresherTest {
    private val mock = MockServer(token = "plmd_old")
    private val clock = TestClock()
    private val store = InMemorySessionStore()
    private val sessions = SessionRepository(store, mock.current, clock)
    private val refresher = DeviceTokenRefresher(mock.api<AuthApi>(), sessions, clock).apply { retryDelayMillis = 10 }
    private val day = DeviceTokenRefresher.DAY

    private fun signIn(refreshedAt: Long? = clock.now - 2 * day, expiresAt: String? = "2027-03-01T08:00:00.000Z") {
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_old", "d1", "noe", refreshedAt, expiresAt))
    }

    private fun refreshed(token: String, expiresAt: String = "2027-03-04T08:00:00.000Z") = """
        {"token":"$token","expiresAt":"$expiresAt","device":{"id":"d1","name":"Pixel 8","platform":"android",
        "createdAt":"2026-12-01T10:00:00.000Z","lastUsedAt":null,"lastIp":null,"current":true}}
    """.trimIndent()

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `due after a day, or when the token ends in less than 7 days, never shown otherwise`() {
        val now = clock.now
        val base = StoredSession("https://m", "t", "d", "u", refreshedAt = now - day + 1, expiresAt = "2027-03-01T08:00:00Z")
        assertFalse(refresher.isDue(base, now))
        assertTrue(refresher.isDue(base.copy(refreshedAt = now - day), now))
        assertTrue(refresher.isDue(base.copy(refreshedAt = null), now))
        val soon = Instant.ofEpochMilli(now + 6 * day).toString()
        assertTrue(refresher.isDue(base.copy(expiresAt = soon), now))
        assertFalse(refresher.isDue(base.copy(expiresAt = "not a date"), now))
    }

    @Test
    fun `a sign-in dates the token, so the first start does not refresh it at once`() = runTest {
        signIn(refreshedAt = null)
        assertEquals(clock.now, store.read()?.refreshedAt)
        assertEquals(RefreshOutcome.NotDue, refresher.refreshIfDue())
        assertEquals(0, mock.server.requestCount)
    }

    @Test
    fun `the new token is stored, then sent, expiresAt is kept`() = runTest {
        signIn()
        mock.enqueueJson(200, refreshed("plmd_new"))
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        val request = mock.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/auth/device-refresh", request.path)
        assertEquals("Bearer plmd_old", request.getHeader("Authorization"))
        assertEquals("plmd_new", store.read()?.token)
        assertEquals("2027-03-04T08:00:00.000Z", store.read()?.expiresAt)
        assertEquals(clock.now, store.read()?.refreshedAt)
        assertEquals("plmd_new", mock.current.bearer)
        // Fresh now: the next foreground sends nothing.
        assertEquals(RefreshOutcome.NotDue, refresher.refreshIfDue())
        assertEquals(1, mock.server.requestCount)
    }

    @Test
    fun `one refresh at a time, callers in parallel send a single request`() = runTest {
        signIn()
        mock.enqueueJson(200, refreshed("plmd_new"))
        val outcomes = (1..3).map { async { refresher.refreshIfDue() } }.awaitAll()
        assertEquals(1, mock.server.requestCount)
        assertEquals(listOf(RefreshOutcome.NotDue, RefreshOutcome.NotDue, RefreshOutcome.Refreshed), outcomes.sorted())
        assertEquals("plmd_new", store.read()?.token)
    }

    @Test
    fun `an answer lost on the way is asked again once, with the old token`() = runTest {
        signIn()
        mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        mock.enqueueJson(200, refreshed("plmd_second"))
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        assertEquals("Bearer plmd_old", mock.server.takeRequest().getHeader("Authorization"))
        assertEquals("Bearer plmd_old", mock.server.takeRequest().getHeader("Authorization"))
        assertEquals("plmd_second", store.read()?.token)
    }

    @Test
    fun `a cut of several tries is ridden out inside the grace`() = runTest {
        signIn()
        repeat(3) { mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)) }
        mock.enqueueJson(200, refreshed("plmd_fourth"))
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        assertEquals(4, mock.server.requestCount)
        assertEquals("plmd_fourth", store.read()?.token)
    }

    @Test
    fun `no retry that would land past the grace`() = runTest {
        signIn()
        // 3 min between the first send and the next try: with its own call it would end past the 5 minutes.
        val slow = DeviceTokenRefresher(mock.api<AuthApi>(), sessions, clock).apply { retryDelayMillis = 4 * 60_000L }
        mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertEquals(RefreshOutcome.Failed, slow.refreshIfDue())
        assertEquals(1, mock.server.requestCount)
    }

    @Test
    fun `lost on every try, the old token stays, the next foreground tries again`() = runTest {
        signIn()
        repeat(5) { mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)) }
        assertEquals(RefreshOutcome.Failed, refresher.refreshIfDue())
        assertEquals(5, mock.server.requestCount)
        assertEquals("plmd_old", store.read()?.token)
        assertTrue(sessions.state.value is AuthState.SignedIn)
    }

    @Test
    fun `a server error keeps the token`() = runTest {
        signIn()
        mock.enqueueJson(429, """{"error":"Too many refreshes. Please wait."}""")
        assertEquals(RefreshOutcome.Failed, refresher.refreshIfDue())
        assertEquals("plmd_old", store.read()?.token)
    }

    @Test
    fun `401 invalid_token on the refresh wipes the token and signs out`() = runTest {
        signIn()
        mock.server.enqueue(
            MockResponse().setResponseCode(401).setHeader("Content-Type", "application/json")
                .setHeader("WWW-Authenticate", "Bearer error=\"invalid_token\"")
                .setBody("""{"error":"Not authenticated","code":"invalid_token"}"""),
        )
        assertEquals(RefreshOutcome.SignedOut, refresher.refreshIfDue())
        assertNull(store.read())
        assertNull(mock.current.bearer)
        assertEquals(AuthState.SignedOut, sessions.state.value)
    }

    @Test
    fun `401 invalid_token on any other call signs out too, not a plain 401`() = runTest {
        signIn()
        mock.enqueueJson(401, """{"error":"Incorrect PIN"}""")
        runCatching { mock.api<AuthApi>().authMe() }
        assertTrue(sessions.state.value is AuthState.SignedIn)

        mock.enqueueJson(401, """{"error":"Not authenticated","code":"invalid_token"}""")
        runCatching { mock.api<MailApi>().mailUnreadCounts() }
        assertEquals(AuthState.SignedOut, sessions.state.value)
        assertNull(store.read())
    }

    @Test
    fun `an answer to a session that changed meanwhile is not kept`() = runTest {
        signIn()
        val old = sessions.session!!
        sessions.signOut()
        assertFalse(sessions.tokenRefreshed(old, "plmd_new", null, clock.now))
        assertNull(store.read())
    }

    @Test
    fun `the background never renews the token nor ends the session, the app on the screen does both`() = runTest {
        val screen = AppOnScreen(false)
        val sessions = SessionRepository(store, mock.current, clock, screen)
        val refresher = DeviceTokenRefresher(mock.api<AuthApi>(), sessions, clock, screen)
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_old", "d1", "noe", clock.now - 30 * day, "2026-12-01T08:00:00.000Z"))
        assertEquals(RefreshOutcome.NotDue, refresher.refreshIfDue())
        assertEquals(0, mock.server.requestCount)

        // A worker finds the token ended: the session stays, and the background knows it has nothing to ask.
        mock.enqueueJson(401, """{"error":"Not authenticated","code":"invalid_token"}""")
        mock.api<MailApi>().mailUnreadCounts()
        assertEquals("plmd_old", store.read()?.token)
        assertTrue(sessions.state.value is AuthState.SignedIn)
        assertTrue(mock.current.waitsForApp)

        // Opened: it is still renewed when the server takes it, and the background goes on with the new token.
        screen.now = true
        mock.enqueueJson(200, refreshed("plmd_new"))
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        assertFalse(mock.current.waitsForApp)
        mock.enqueueJson(401, """{"error":"Not authenticated","code":"invalid_token"}""")
        mock.api<MailApi>().mailUnreadCounts()
        assertTrue(sessions.state.value is AuthState.SignedOut)
    }
}
