package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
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

    private val refusal = """{"error":"Not authenticated","code":"invalid_token"}"""

    @Test
    fun `the background never renews the token, but a refusal it finds ends the session and is told`() = runTest {
        val screen = AppOnScreen(false)
        val notice = InMemoryEndedNotice()
        val sessions = SessionRepository(store, mock.current, clock, notice)
        val refresher = DeviceTokenRefresher(mock.api<AuthApi>(), sessions, clock, screen)
        val old = StoredSession(mock.server.url("/").toString(), "plmd_old", "d1", "noe", clock.now - 30 * day, "2026-12-01T08:00:00.000Z")
        sessions.signedIn(old)
        assertEquals(RefreshOutcome.NotDue, refresher.refreshIfDue())
        assertEquals(0, mock.server.requestCount)

        mock.enqueueJson(401, refusal)
        mock.api<MailApi>().mailUnreadCounts()
        assertEquals(AuthState.SignedOut, sessions.state.value)
        assertNull(store.read())
        // At the next start, and until the next sign-in.
        val next = SessionRepository(store, mock.current, clock, notice).apply { restore() }
        assertTrue(next.ended.value)
        next.signedIn(old)
        assertFalse(next.ended.value || notice.ended)
        next.signOut()
        assertFalse(next.ended.value)
    }

    private class Server {
        /** Tokens the server refuses. */
        val dead = java.util.concurrent.CopyOnWriteArraySet<String>()
        val renewal = java.util.concurrent.CountDownLatch(1)
        val late = java.util.concurrent.CountDownLatch(1)
        val asked = java.util.concurrent.CopyOnWriteArrayList<String>()

        @Volatile
        var renewalStatus = 200
    }

    /** `device-refresh` waits for [Server.renewal], the unread counts for [Server.late]: they answer in the order of the test. */
    private fun serve(): Server = Server().also { s ->
        mock.server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val token = request.getHeader("Authorization")!!.removePrefix("Bearer ")
                s.asked += "$path $token"
                if (path.endsWith("device-refresh")) s.renewal.await(5, java.util.concurrent.TimeUnit.SECONDS)
                if ("unread" in path) s.late.await(5, java.util.concurrent.TimeUnit.SECONDS)
                val json = MockResponse().setHeader("Content-Type", "application/json")
                return when {
                    path.endsWith("device-refresh") && s.renewalStatus != 200 -> json.setResponseCode(s.renewalStatus).setBody("""{"error":"x"}""")
                    token in s.dead -> json.setResponseCode(401).setBody(refusal)
                    path.endsWith("device-refresh") -> json.setBody(refreshed("plmd_new"))
                    else -> json.setBody("{}")
                }
            }
        }
    }

    private suspend fun until(what: String, test: () -> Boolean) = withContext(Dispatchers.IO) {
        withTimeoutOrNull(5_000) { while (!test()) delay(5) } ?: error("never: $what")
    }

    @Test
    fun `a refusal of the old token that comes after the renewal ends nothing when the new one is good`() = runTest {
        signIn()
        val server = serve()
        val late = async(Dispatchers.IO) { runCatching { mock.api<MailApi>().mailUnreadCounts() } }
        until("the request left") { server.asked.size == 1 }
        server.renewal.countDown()
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        server.dead += "plmd_old"
        server.late.countDown()
        late.await()
        until("asked again") { "/api/auth/me plmd_new" in server.asked }
        assertEquals("plmd_new", sessions.session?.token)
        assertFalse(sessions.ended.value)

        // Reused after its time, the old token had the whole device revoked: the new one is refused too.
        server.dead += "plmd_new"
        mock.current.onInvalidToken!!("plmd_old")
        until("signed out") { sessions.state.value is AuthState.SignedOut }
        assertTrue(sessions.ended.value)
    }

    @Test
    fun `a refusal that comes during the renewal waits for its end`() = runTest {
        signIn()
        val server = serve()
        val late = async(Dispatchers.IO) { runCatching { mock.api<MailApi>().mailUnreadCounts() } }
        until("the request left") { server.asked.size == 1 }
        val renewal = async(Dispatchers.IO) { refresher.refreshIfDue() }
        until("the renewal left") { server.asked.size == 2 }
        mock.current.onInvalidToken!!("plmd_old")
        assertEquals("plmd_old", sessions.session?.token)
        assertEquals(2, server.asked.size)
        server.renewal.countDown()
        assertEquals(RefreshOutcome.Refreshed, renewal.await())
        until("asked again") { "/api/auth/me plmd_new" in server.asked }
        server.late.countDown()
        late.await()
        assertEquals("plmd_new", sessions.session?.token)
    }

    @Test
    fun `a refusal during a renewal that fails is asked again with the token kept, and ends the session`() = runTest {
        signIn()
        val server = serve()
        server.renewalStatus = 403
        val renewal = async(Dispatchers.IO) { refresher.refreshIfDue() }
        until("the renewal left") { server.asked.size == 1 }
        server.dead += "plmd_old"
        mock.current.onInvalidToken!!("plmd_old")
        assertTrue(sessions.state.value is AuthState.SignedIn)
        server.renewal.countDown()
        assertEquals(RefreshOutcome.Failed, renewal.await())
        until("signed out") { sessions.state.value is AuthState.SignedOut }
        assertEquals("/api/auth/me plmd_old", server.asked.last())
    }

    @Test
    fun `no answer to the question ends nothing`() = runTest {
        signIn()
        mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        mock.server.enqueue(MockResponse().setResponseCode(401).setHeader("Content-Type", "text/html").setBody("<html>invalid_token</html>"))
        repeat(2) { n ->
            mock.current.onInvalidToken!!("plmd_older")
            until("asked") { mock.server.requestCount == n + 1 }
        }
        withContext(Dispatchers.IO) { delay(200) }
        assertTrue(sessions.state.value is AuthState.SignedIn)
    }

    @Test
    fun `an answer lost behind a server error is asked again, with growing pauses and an end`() = runTest {
        signIn()
        listOf(502, 503, 500).forEach { mock.enqueueJson(it, """{"error":"x"}""") }
        mock.enqueueJson(200, refreshed("plmd_fourth"))
        assertEquals(RefreshOutcome.Refreshed, refresher.refreshIfDue())
        assertEquals("plmd_fourth", store.read()?.token)
        assertEquals(4, mock.server.requestCount)

        signIn()
        repeat(9) { mock.enqueueJson(503, """{"error":"x"}""") }
        val before = testScheduler.currentTime
        assertEquals(RefreshOutcome.Failed, refresher.refreshIfDue())
        assertEquals(9, mock.server.requestCount)
        assertEquals(10L * (1 + 4 + 16 + 40), testScheduler.currentTime - before)
        assertEquals("plmd_old", store.read()?.token)
        assertTrue(sessions.state.value is AuthState.SignedIn)
        assertFalse(sessions.ended.value)
    }
}
