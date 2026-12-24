package io.selfhostr.plimail.core.auth

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.QueueDispatcher
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** The app's own lock: delays, `auth.unlock` (specs/api/auth.md#authunlock) and the PIN routes. */
class AppLockTest {
    private val mock = MockServer(token = "plmd_t")
    private val clock = TestClock()
    private val prefs = InMemoryLockPrefs()
    private val store = InMemorySessionStore()
    private val sessions = SessionRepository(store, mock.current, clock).apply {
        signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
    }

    private fun lock() = AppLock(prefs, sessions, mock.api<AuthApi>(), clock)

    private val me = { pin: Boolean ->
        """{"user":{"id":"u1","username":"noe","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
           "hasPassword":true,"hasLockPin":$pin,"locked":false}}"""
    }

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `locks after autoLockMinutes in the background, not before, never without a PIN`() = runTest {
        prefs.hasPin = true
        prefs.autoLockMinutes = 5
        val lock = lock()
        lock.locked.test {
            assertFalse(awaitItem())
            lock.onBackground()
            clock.advanceMinutes(4)
            lock.onForeground()
            expectNoEvents()

            lock.onBackground()
            clock.advanceMinutes(5)
            lock.onForeground()
            assertTrue(awaitItem())
            assertTrue(prefs.locked)
        }

        // "Jamais", or no PIN: nothing locks.
        val never = InMemoryLockPrefs().apply { hasPin = true; autoLockMinutes = 0 }
        val noPin = InMemoryLockPrefs().apply { hasPin = false; autoLockMinutes = 5 }
        for (p in listOf(never, noPin)) {
            val l = AppLock(p, sessions, mock.api<AuthApi>(), clock)
            l.onBackground()
            clock.advanceMinutes(60)
            l.onForeground()
            assertFalse(l.locked.value)
        }
    }

    @Test
    fun `a restart while locked stays locked`() {
        prefs.hasPin = true
        prefs.autoLockMinutes = 1
        prefs.locked = true
        val lock = lock()
        lock.onForeground()
        assertTrue(lock.locked.value)
    }

    @Test
    fun `a PIN the phone learns of late still locks for the time away before`() = runTest {
        for ((minutes, locks) in listOf(4L to false, 60L to true)) {
            prefs.clear()
            val lock = lock()
            // Signed in, then the first question to the server fails.
            mock.enqueueJson(500, """{"error":"Server"}""")
            lock.sync()
            lock.onBackground()
            clock.advanceMinutes(minutes)
            lock.onForeground()
            // A short absence more, still without an answer, does not hide the long one.
            lock.onBackground()
            lock.onForeground()
            assertFalse(lock.locked.value)
            mock.enqueueJson(200, me(true))
            mock.enqueueJson(200, """{"autoLockMinutes":"5"}""")
            lock.sync()
            assertEquals(locks, lock.locked.value)
        }
    }

    @Test
    fun `sync reads hasLockPin and the delay, stored as a string`() = runTest {
        mock.enqueueJson(200, me(true))
        mock.enqueueJson(200, """{"autoLockMinutes":"15","remoteImages":"ask"}""")
        val lock = lock()
        lock.sync()
        assertEquals(LockSettings(hasPin = true, autoLockMinutes = 15), lock.settings.value)
        assertTrue(lock.settings.value.enabled)
        assertEquals(0, AppLock.parseMinutes(null))
    }

    @Test
    fun `sync reads the PIN length the server knows, for the last digit to send it`() = runTest {
        mock.enqueueJson(200, me(true).replace("\"locked\"", "\"lockPinLength\":6,\"locked\""))
        mock.enqueueJson(200, """{"autoLockMinutes":"5"}""")
        val lock = lock()
        lock.sync()
        assertEquals(6, lock.settings.value.pinLength)

        // No length on the server (a PIN set before it counted them): the one known here stays.
        mock.enqueueJson(200, me(true))
        mock.enqueueJson(200, """{"autoLockMinutes":"5"}""")
        lock.sync()
        assertEquals(6, lock.settings.value.pinLength)
    }

    @Test
    fun `a PIN removed on the web opens the lock and forgets its length`() = runTest {
        prefs.hasPin = true
        prefs.pinLength = 4
        prefs.locked = true
        val lock = lock()
        lock.onForeground()
        mock.enqueueJson(200, me(false))
        mock.enqueueJson(200, """{"autoLockMinutes":"0"}""")
        lock.sync()
        assertFalse(lock.locked.value)
        assertNull(prefs.pinLength)
    }

    @Test
    fun `the right PIN unlocks and its length is kept for the dots`() = runTest {
        prefs.hasPin = true
        prefs.locked = true
        val lock = lock()
        lock.onForeground()
        mock.enqueueJson(200, """{"ok":true}""")
        assertEquals(UnlockResult.Unlocked, lock.unlock("12345"))
        val body = Json.parseToJsonElement(mock.server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("12345", body["pin"]?.jsonPrimitive?.content)
        assertFalse(lock.locked.value)
        assertEquals(5, lock.settings.value.pinLength)
    }

    @Test
    fun `a wrong PIN stays locked, signed in, the 5th signs out`() = runTest {
        prefs.hasPin = true
        prefs.locked = true
        val lock = lock()
        lock.onForeground()
        mock.enqueueJson(401, """{"error":"Incorrect PIN"}""")
        assertEquals(UnlockResult.WrongPin(4), lock.unlock("0000"))
        assertTrue(lock.locked.value)
        assertTrue(sessions.state.value is AuthState.SignedIn)

        mock.enqueueJson(401, """{"error":"Too many attempts","signedOut":true}""")
        assertEquals(UnlockResult.SignedOut, lock.unlock("0000"))
        assertEquals(AuthState.SignedOut, sessions.state.value)
        assertNull(store.read())
        assertFalse(lock.locked.value)
        assertFalse(prefs.hasPin)
    }

    @Test
    fun `offline the lock stays`() = runTest {
        prefs.hasPin = true
        prefs.locked = true
        val lock = lock()
        lock.onForeground()
        mock.server.shutdown()
        assertEquals(UnlockResult.Network, lock.unlock("1234"))
        assertTrue(lock.locked.value)
    }

    @Test
    fun `set, change and remove the PIN, removing it turns the auto-lock off`() = runTest {
        // The version of the new PIN is asked beside: not one of the answers queued here.
        mock.server.dispatcher = object : QueueDispatcher() {
            override fun dispatch(request: RecordedRequest) =
                if (request.path == ME) MockResponse().setResponseCode(503) else super.dispatch(request)
        }
        val lock = lock()
        assertThrows<PinException> { lock.setPin("12a4", null) }.also { assertEquals(PinError.Format, it.error) }

        mock.enqueueJson(200, """{"ok":true}""")
        lock.setPin("123456", null)
        assertEquals(LockSettings(hasPin = true, pinLength = 6), lock.settings.value)
        assertEquals("""{"pin":"123456"}""", takeRequest().body.readUtf8())

        mock.enqueueJson(200, """{"ok":true}""")
        lock.setAutoLock(5)
        val patch = takeRequest()
        assertEquals("PATCH", patch.method)
        assertEquals("""{"autoLockMinutes":"5"}""", patch.body.readUtf8())
        assertTrue(lock.settings.value.enabled)

        mock.enqueueJson(403, """{"error":"Current PIN is incorrect"}""")
        assertEquals(PinError.CurrentWrong, assertThrows<PinException> { lock.setPin("9999", "1111") }.error)
        takeRequest()

        lock.setBiometric(true)
        mock.enqueueJson(200, """{"ok":true}""")
        mock.enqueueJson(200, """{"ok":true}""")
        lock.removePin("123456")
        assertEquals("""{"currentPin":"123456"}""", takeRequest().body.readUtf8())
        assertEquals("""{"autoLockMinutes":"0"}""", takeRequest().body.readUtf8())
        assertEquals(LockSettings(), lock.settings.value)
    }

    private fun takeRequest(): RecordedRequest = generateSequence { mock.server.takeRequest() }.first { it.path != ME }

    private companion object {
        const val ME = "/api/auth/me"
    }
}
