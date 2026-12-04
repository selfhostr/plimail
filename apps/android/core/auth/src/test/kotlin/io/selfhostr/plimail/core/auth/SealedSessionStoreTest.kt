package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.api.endpoints.AuthApi
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.security.KeyStoreException
import java.security.ProviderException
import java.util.ArrayDeque

/** Reading the sealed session: a passing Keystore failure keeps it, only a definitive one wipes it. */
class SealedSessionStoreTest {
    private class MemoryBlob(var value: String? = null) : SessionBlob {
        override fun get() = value
        override fun put(value: String) {
            this.value = value
        }
        override fun remove() {
            value = null
        }
    }

    /** A fake Keystore: XOR "sealing", and the failures queued for the next opens. */
    private class FakeCipher : SessionCipher {
        val failures = ArrayDeque<Exception>()
        var opens = 0
        override fun seal(plain: ByteArray) = plain.map { (it.toInt() xor 0x5a).toByte() }.toByteArray()
        override fun open(sealed: ByteArray): ByteArray {
            opens++
            failures.poll()?.let { throw it }
            return seal(sealed)
        }
    }

    private val blob = MemoryBlob()
    private val cipher = FakeCipher()
    private val waits = mutableListOf<Long>()
    private val store = SealedSessionStore(blob, cipher, attempts = 3, waitMillis = 150, sleep = { waits += it })
    private val session = StoredSession("https://mail.example.test/", "plmd_t", "d1", "noe")
    private val mock = MockServer(token = null)

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `round trip`() {
        store.write(session)
        assertNotNull(blob.value)
        assertFalse(blob.value!!.contains("plmd_t"))
        assertEquals(session, store.read())
        assertNull(SealedSessionStore(MemoryBlob(), cipher).read())
    }

    @Test
    fun `a passing failure is tried again, then reads`() {
        store.write(session)
        cipher.failures += KeyStoreException("Keystore not initialized")
        cipher.failures += ProviderException("StrongBox busy")
        assertEquals(session, store.read())
        assertEquals(3, cipher.opens)
        assertEquals(listOf(150L, 150L), waits)
    }

    @Test
    fun `still failing, it says unavailable and keeps the blob`() {
        store.write(session)
        val kept = blob.value
        repeat(3) { cipher.failures += KeyStoreException("busy") }
        assertThrows<SessionUnavailableException> { store.read() }
        assertEquals(kept, blob.value)
        // Later, the Keystore answers: the same token comes back.
        assertEquals(session, store.read())
    }

    @Test
    fun `a key gone or invalidated, or a bad tag, wipes at once`() {
        store.write(session)
        cipher.failures += SessionCorruptException("key invalidated")
        assertNull(store.read())
        assertNull(blob.value)
        assertEquals(1, cipher.opens)
        assertTrue(waits.isEmpty())
    }

    @Test
    fun `damaged data wipes, not base64 or not a session`() {
        blob.value = "%%% not base64"
        assertNull(store.read())
        assertNull(blob.value)

        blob.value = java.util.Base64.getEncoder().encodeToString(cipher.seal("""{"nope":1}""".encodeToByteArray()))
        assertNull(store.read())
        assertNull(blob.value)
    }

    @Test
    fun `unavailable at start, neither signed in nor out, the lock untouched, then restored`() {
        store.write(session.copy(serverUrl = mock.server.url("/").toString()))
        repeat(3) { cipher.failures += KeyStoreException("busy") }
        val sessions = SessionRepository(store, mock.current)
        sessions.restore()
        assertEquals(AuthState.Unavailable, sessions.state.value)
        assertNull(sessions.session)

        val prefs = InMemoryLockPrefs().apply {
            hasPin = true
            autoLockMinutes = 5
            locked = true
            backgroundAt = 1L
        }
        val lock = AppLock(prefs, sessions, mock.api<AuthApi>(), TestClock())
        lock.onForeground()
        assertTrue(prefs.locked)
        assertEquals(1L, prefs.backgroundAt)

        sessions.retryIfUnavailable()
        assertTrue(sessions.state.value is AuthState.SignedIn)
        lock.onForeground()
        assertTrue(lock.locked.value)
    }
}
