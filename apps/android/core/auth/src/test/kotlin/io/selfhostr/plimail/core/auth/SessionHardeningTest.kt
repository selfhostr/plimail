package io.selfhostr.plimail.core.auth

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What the post-merge review of #467 hardened: the window flag, the time away, the biometric key, the token. */
class SessionHardeningTest {
    private val mock = MockServer(token = "plmd_t")
    private val clock = TestClock()
    private var boot = 50_000_000L
    private val uptime = Uptime { boot }
    private val prefs = InMemoryLockPrefs()
    private val keys = InMemoryBiometricKeys()
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current, clock).apply {
        signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
    }

    private fun lock(k: BiometricKeys = keys) = AppLock(prefs, sessions, mock.api<AuthApi>(), clock, uptime, k)

    private fun enabled() {
        prefs.hasPin = true
        prefs.autoLockMinutes = 5
    }

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `the window is secure with a PIN, and while locked`() = runTest {
        val lock = lock()
        lock.secure.test {
            assertFalse(awaitItem())
            assertFalse(lock.secureNow())
            prefs.hasPin = true
            lock.setBiometric(false) // publishes the settings again
            assertTrue(awaitItem())
            assertTrue(lock.secureNow())
            lock.reset()
            assertFalse(awaitItem())
        }
        prefs.locked = true
        assertTrue(lock().secureNow())
    }

    @Test
    fun `the window is secure while a secret shows, PIN or not`() = runTest {
        val lock = lock()
        val (a, b) = Any() to Any()
        lock.secure.test {
            assertFalse(awaitItem())
            lock.setSecret(a, true)
            assertTrue(awaitItem())
            lock.setSecret(b, true)
            lock.setSecret(a, false)
            assertTrue(lock.secureNow())
            lock.setSecret(b, false)
            assertFalse(awaitItem())
            assertFalse(lock.secureNow())
        }
    }

    @Test
    fun `a wall clock set back does not skip the lock`() {
        enabled()
        val lock = lock()
        lock.onBackground()
        boot += 6 * 60_000L
        clock.advanceMinutes(-120)
        lock.onForeground()
        assertTrue(lock.locked.value)
    }

    @Test
    fun `a reboot while away locks`() {
        enabled()
        val lock = lock()
        lock.onBackground()
        boot = 1_000
        lock.onForeground()
        assertTrue(lock.locked.value)
    }

    @Test
    fun `a short time away does not lock`() {
        enabled()
        val lock = lock()
        lock.onBackground()
        boot += 60_000L
        clock.advanceMinutes(1)
        lock.onForeground()
        assertFalse(lock.locked.value)
    }

    @Test
    fun `a cold start with no trace of the time away locks, a later return without one does not`() {
        enabled()
        val lock = lock()
        lock.onForeground()
        assertTrue(lock.locked.value)

        prefs.clear()
        enabled()
        val again = lock()
        again.onBackground()
        again.onForeground()
        assertFalse(again.locked.value)
        // Already started: a foreground with no background recorded (signed in meanwhile) does not lock.
        again.onForeground()
        assertFalse(again.locked.value)
    }

    @Test
    fun `the biometric unlock needs the cipher of its key, authenticated`() {
        enabled()
        prefs.locked = true
        val lock = lock()
        lock.setBiometric(true)
        assertTrue(lock.settings.value.biometric)

        // A success callback without the key's cipher (a forged or replayed result) opens nothing.
        assertFalse(lock.unlockWithBiometric(null))
        assertTrue(lock.locked.value)

        val request = lock.biometricRequest()
        assertTrue(request is BiometricRequest.Strong)
        assertTrue(lock.unlockWithBiometric((request as BiometricRequest.Strong).cipher))
        assertFalse(lock.locked.value)
    }

    @Test
    fun `a fingerprint enrolled since turns the biometric unlock off`() {
        enabled()
        prefs.locked = true
        val lock = lock()
        lock.setBiometric(true)
        keys.invalidate()
        assertNull(lock.biometricRequest())
        assertFalse(lock.settings.value.biometric)
        assertFalse(prefs.biometric)
        assertTrue(lock.locked.value)
    }

    @Test
    fun `no strong biometric on the phone, the switch stays off`() {
        enabled()
        val lock = lock(InMemoryBiometricKeys(available = false))
        lock.setBiometric(true)
        assertFalse(lock.settings.value.biometric)
    }

    @Test
    fun `the weak kind needs no key, opens on the prompt's word, and only while locked`() {
        enabled()
        prefs.locked = true
        val lock = lock(InMemoryBiometricKeys(available = false))
        lock.setBiometric(true, BiometricLevel.Weak)
        assertTrue(lock.settings.value.biometric)
        assertTrue(prefs.biometricWeak)
        assertEquals(BiometricRequest.Weak, lock.biometricRequest())
        assertTrue(lock.unlockWithBiometric(null))
        assertFalse(lock.locked.value)
        // Not locked: nothing to open.
        assertFalse(lock.unlockWithBiometric(null))
    }

    @Test
    fun `turning it off, or the strong kind, forgets the weak kind`() {
        enabled()
        val lock = lock()
        lock.setBiometric(true, BiometricLevel.Weak)
        lock.setBiometric(true, BiometricLevel.Strong)
        assertFalse(prefs.biometricWeak)
        assertTrue(lock.biometricRequest() is BiometricRequest.Strong)
        lock.setBiometric(true, BiometricLevel.Weak)
        lock.setBiometric(false)
        assertFalse(prefs.biometric)
        assertFalse(prefs.biometricWeak)
        assertNull(lock.biometricRequest())
        lock.setBiometric(true, BiometricLevel.None)
        assertFalse(prefs.biometric)
    }

    @Test
    fun `sign-out destroys the biometric key`() {
        enabled()
        val lock = lock()
        lock.setBiometric(true)
        lock.reset()
        assertNull(keys.cipher())
    }

    @Test
    fun `a printed session never shows its token`() {
        val s = StoredSession("https://mail.example.test/", "plmd_secretsecret", "d1", "noe")
        assertFalse(s.toString().contains("plmd_secretsecret"))
        assertFalse(AuthState.SignedIn(s).toString().contains("plmd_secretsecret"))
        assertTrue(s.toString().contains("noe"))
    }
}
