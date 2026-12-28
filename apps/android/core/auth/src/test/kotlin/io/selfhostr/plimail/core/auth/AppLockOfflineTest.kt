package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.TimeUnit

/** The lock when our server does not answer, answers late, or is not our server (specs/mobile-offline.md). */
class AppLockOfflineTest {
    private class ProcessDied : RuntimeException()

    /** The phone's storage, common to the « processes » of a test: [writesLeft] more, then the process dies. */
    private class Disk {
        var writesLeft = Int.MAX_VALUE

        /** No room: a write is refused, a file can still be deleted. */
        var full = false

        /** The records written to say that a check starts: the guesses someone could learn from. */
        var checks = 0

        fun writing() {
            if (writesLeft-- <= 0) throw ProcessDied()
        }
    }

    private val disk = Disk()
    private val pinStore = object : PinStore {
        val kept = InMemoryPinStore()
        override fun read() = kept.read()
        override fun write(record: PinRecord): Boolean {
            disk.writing()
            if (disk.full) return false
            if (record.checking) disk.checks++
            return kept.write(record)
        }

        override fun erase() {
            disk.writing()
            kept.record = PinRecord()
        }
    }
    private val memoryPrefs = InMemoryLockPrefs()
    private val prefs = object : LockPrefs by memoryPrefs {
        override var locked: Boolean
            get() = memoryPrefs.locked
            set(v) {
                disk.writing()
                memoryPrefs.locked = v
            }
        override var signingOut: Boolean
            get() = memoryPrefs.signingOut
            set(v) {
                disk.writing()
                memoryPrefs.signingOut = v
            }
        override fun clear() {
            disk.writing()
            memoryPrefs.clear()
        }
    }
    private val memorySession = InMemorySessionStore()
    private val sessionStore = object : SessionStore by memorySession {
        override fun clear() {
            disk.writing()
            memorySession.clear()
        }
    }
    private val cipher = SoftwareCipher()
    private val biometricKeys = InMemoryBiometricKeys()
    private val clock = TestClock()
    private val mock = MockServer(token = "plmd_t")

    /** What the server says to `auth.unlock`; every other route answers a JSON 404. */
    @Volatile
    private var unlockAnswer: (RecordedRequest) -> MockResponse = { json(200, """{"ok":true}""") }

    @Volatile
    private var others: (RecordedRequest) -> MockResponse = { json(404, """{"error":"Not found"}""") }
    private lateinit var sessions: SessionRepository
    private lateinit var lock: AppLock

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                if (request.path == "/api/auth/unlock") unlockAnswer(request) else others(request)
        }
        memorySession.write(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
        memoryPrefs.hasPin = true
        memoryPrefs.autoLockMinutes = 5
        memoryPrefs.locked = true
        start()
    }

    /** A start of the app, as PlimailApplication does it, over what the disk holds. */
    private fun start() {
        disk.writesLeft = Int.MAX_VALUE
        sessions = SessionRepository(sessionStore, mock.current, clock)
        lock = AppLock(prefs, sessions, mock.api<AuthApi>(), clock, Uptime { clock.now }, biometricKeys, PinVault(pinStore, cipher, rounds = 1_000))
        lock.serverMillis = 300
        lock.serverAloneMillis = 700
        sessions.restore()
        lock.finishInterrupted()
        if (sessions.state.value is AuthState.SignedOut) lock.reset()
        lock.onForeground()
    }

    @AfterEach
    fun close() = mock.close()

    private fun json(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
    private val refused get() = json(401, """{"error":"Incorrect PIN","attemptsLeft":3}""")
    private val mute get() = MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
    private fun late(r: MockResponse) = r.setHeadersDelay(800, TimeUnit.MILLISECONDS)
    private val signedIn get() = sessions.state.value is AuthState.SignedIn
    private val tries get() = pinStore.read().tries

    private suspend fun until(what: String, condition: () -> Boolean) = try {
        withTimeout(5_000) { while (!condition()) delay(5) }
    } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
        throw AssertionError("never: $what")
    }

    /** Unlocked by the server with [pin], its verifier made, then locked again. */
    private suspend fun known(pin: String = "1234") {
        unlockAnswer = { json(200, """{"ok":true}""") }
        assertEquals(UnlockResult.Unlocked, lock.unlock(pin))
        until("the verifier is made") { pinStore.read().sealed != null }
        memoryPrefs.locked = true
        lock.onForeground()
        assertTrue(lock.locked.value)
    }

    private fun noServer() {
        unlockAnswer = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START) }
    }

    @Test
    fun `without the server, the right PIN opens and clears the count, a wrong one says what is left`() = runBlocking {
        known()
        noServer()
        assertEquals(UnlockResult.WrongPinOffline(4), lock.unlock("0000"))
        assertEquals(UnlockResult.WrongPinOffline(3), lock.unlock("1111"))
        assertTrue(lock.locked.value)
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        assertFalse(lock.locked.value)
        assertEquals(0, tries)
    }

    @Test
    fun `five wrong ones across restarts sign out and forget everything`() = runBlocking {
        known()
        noServer()
        repeat(4) { i ->
            assertEquals(UnlockResult.WrongPinOffline(4 - i), lock.unlock("0000"))
            start()
            assertTrue(signedIn)
            assertTrue(lock.locked.value)
        }
        assertEquals(UnlockResult.SignedOut, lock.unlock("0000"))
        assertFalse(signedIn)
        assertNull(memorySession.read())
        assertEquals(PinRecord(), pinStore.read())
        assertFalse(memoryPrefs.hasPin)
    }

    @Test
    fun `what is not our server neither refuses, nor opens, nor signs out`() = runBlocking {
        known()
        val page = "<html>Sign in to the Wi-Fi invalid_token</html>"
        fun html(code: Int) = MockResponse().setResponseCode(code).setHeader("Content-Type", "text/html").setBody(page)
        val nobody = listOf<() -> MockResponse>(
            { mute },
            { html(200) },
            { html(401) },
            { html(401).setHeader("WWW-Authenticate", "Bearer error=\"invalid_token\"") },
            { json(200, "{}") },
            { json(200, """{"ok":false}""") },
            { json(401, """{"error":"login required"}""") },
            { json(500, """{"error":"Internal server error"}""") },
            { html(503) },
            { json(404, """{"error":"Not found"}""") },
            { MockResponse().setResponseCode(302).setHeader("Location", "http://portal.invalid/") },
        )
        for ((i, answer) in nobody.withIndex()) {
            unlockAnswer = { answer() }
            assertEquals(UnlockResult.WrongPinOffline(4), lock.unlock("0000"), "answer $i")
            assertTrue(signedIn && lock.locked.value, "answer $i")
            assertEquals(UnlockResult.Unlocked, lock.unlock("1234"), "answer $i")
            memoryPrefs.locked = true
            lock.onForeground()
        }
        // The same at a refresh of the settings, and of the token.
        others = { html(401).setHeader("WWW-Authenticate", "Bearer error=\"invalid_token\"") }
        clock.advanceMinutes(3 * 24 * 60)
        assertEquals(RefreshOutcome.Failed, DeviceTokenRefresher(mock.api<AuthApi>(), sessions, clock).refreshIfDue())
        others = { html(200) }
        lock.sync()
        assertEquals(PinError.Network, (runCatching { lock.setPin("5678", "1234") }.exceptionOrNull() as PinException).error)
        others = { html(403) }
        assertEquals(PinError.Network, (runCatching { lock.removePin("1234") }.exceptionOrNull() as PinException).error)
        assertTrue(pinStore.read().sealed != null)
        assertTrue(signedIn && lock.locked.value && lock.settings.value.hasPin)
        assertEquals(5, lock.settings.value.autoLockMinutes)
    }

    @Test
    fun `the server that answers decides, even against the phone`() = runBlocking {
        known()
        unlockAnswer = { refused }
        // The PIN changed on the web: the old one is refused, and no longer opens without the server.
        assertEquals(UnlockResult.WrongPin(3), lock.unlock("1234"))
        until("the old verifier is gone") { pinStore.read().sealed == null }
        noServer()
        assertEquals(UnlockResult.Network, lock.unlock("1234"))
        assertTrue(lock.locked.value)
        unlockAnswer = { json(401, """{"error":"Too many attempts","signedOut":true}""") }
        assertEquals(UnlockResult.SignedOut, lock.unlock("1234"))
        assertFalse(signedIn)
    }

    @Test
    fun `airplane mode after the server's refusals gives no five more tries`() = runBlocking {
        known()
        unlockAnswer = { refused }
        // The lower of the two counts: the server's says 3, then the phone's.
        for (left in listOf(3, 3, 2, 1)) assertEquals(UnlockResult.WrongPin(left), lock.unlock("0000"))
        noServer()
        // Neither the phone's clock nor the server's 15 minutes give any back.
        clock.advanceMinutes(60 * 24)
        start()
        assertEquals(UnlockResult.SignedOut, lock.unlock("0000"))
        assertFalse(signedIn)
    }

    @Test
    fun `a biometric unlock does not clear the count`() = runBlocking {
        known()
        lock.setBiometric(true, BiometricLevel.Weak)
        noServer()
        lock.unlock("0000")
        assertTrue(lock.unlockWithBiometric(null))
        assertEquals(1, tries)
    }

    @Test
    fun `too many requests is no verdict and no try`() = runBlocking {
        known()
        unlockAnswer = { json(429, """{"error":"Too many requests"}""") }
        assertEquals(UnlockResult.Failed, lock.unlock("0000"))
        assertEquals(0, tries)
    }

    @Test
    fun `without a verifier, or its key lost, only the server opens, and nothing is ever erased`() = runBlocking {
        noServer()
        repeat(8) { assertEquals(UnlockResult.Network, lock.unlock("0000")) }
        assertTrue(signedIn)
        assertEquals(0, tries)
        known()
        cipher.lose()
        noServer()
        repeat(8) { assertEquals(UnlockResult.Network, lock.unlock("1234")) }
        assertTrue(signedIn && lock.locked.value)
        known()
        noServer()
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
    }

    @Test
    fun `a slow server is waited for when only it can tell`() = runBlocking {
        unlockAnswer = { json(200, """{"ok":true}""").setHeadersDelay(500, TimeUnit.MILLISECONDS) }
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
    }

    @Test
    fun `a mute server does not hold the lock screen`() = runBlocking {
        known()
        unlockAnswer = { mute }
        val from = System.nanoTime()
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - from) < 2_000)
    }

    @Test
    fun `a late yes changes nothing, a late no locks again and says so`() = runBlocking {
        known()
        unlockAnswer = { late(json(200, """{"ok":true}""")) }
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        delay(900)
        assertFalse(lock.locked.value)
        assertFalse(lock.refusedLate.value)

        memoryPrefs.locked = true
        lock.onForeground()
        unlockAnswer = { late(refused) }
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        until("locked again") { lock.locked.value }
        until("said") { lock.refusedLate.value }
        assertEquals(PinRecord("d1", tries = 1), pinStore.read())
        assertTrue(signedIn)
    }

    @Test
    fun `a late sign-out signs out, a late yes to a new PIN opens`() = runBlocking {
        known()
        unlockAnswer = { late(json(200, """{"ok":true}""")) }
        assertEquals(UnlockResult.WrongPinOffline(4), lock.unlock("5678"))
        until("opened by the server") { !lock.locked.value }
        assertEquals(0, tries)

        memoryPrefs.locked = true
        lock.onForeground()
        unlockAnswer = { late(json(401, """{"error":"Too many attempts","signedOut":true}""")) }
        lock.unlock("5678")
        until("signed out") { !signedIn }
    }

    @Test
    fun `a late yes does not open an app its user left`() = runBlocking {
        known()
        // Late enough for a slow machine too: the phone decides at 300 ms.
        unlockAnswer = { json(200, """{"ok":true}""").setHeadersDelay(1_500, TimeUnit.MILLISECONDS) }
        lock.unlock("5678")
        lock.onBackground()
        delay(1_700)
        assertTrue(lock.locked.value)
    }

    @Test
    fun `the last try waits for a slow server before it erases`() = runBlocking {
        known()
        noServer()
        repeat(4) { lock.unlock("0000") }
        // A new PIN set on the web, that the phone does not know.
        unlockAnswer = { json(200, """{"ok":true}""").setHeadersDelay(600, TimeUnit.MILLISECONDS) }
        assertEquals(UnlockResult.Unlocked, lock.unlock("5678"))
        assertTrue(signedIn)
        assertEquals(0, tries)
    }

    @Test
    fun `the verifier goes with the PIN, its change, the sign-out, a dead session`() = runBlocking {
        known()
        others = { json(200, """{"ok":true}""") }
        lock.setPin("5678", "1234")
        until("the new one is made") { pinStore.read().sealed != null }
        noServer()
        assertEquals(UnlockResult.WrongPinOffline(4), lock.unlock("1234"))
        assertEquals(UnlockResult.Unlocked, lock.unlock("5678"))
        lock.removePin("5678")
        assertEquals(PinRecord(), pinStore.read())

        memoryPrefs.hasPin = true
        known()
        lock.signedOut()
        assertEquals(PinRecord(), pinStore.read())
    }

    @Test
    fun `the network coming back never locks again`() = runBlocking {
        lock.setBiometric(true, BiometricLevel.Weak)
        noServer()
        others = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START) }
        start()
        lock.setBiometric(true, BiometricLevel.Weak)
        assertTrue(lock.locked.value)
        // The prompt asks the server for nothing.
        val before = mock.server.requestCount
        assertEquals(BiometricRequest.Weak, lock.biometricRequest())
        assertTrue(lock.unlockWithBiometric(null))
        assertEquals(before, mock.server.requestCount)
        lock.sync()
        assertFalse(lock.locked.value)
        others = { r ->
            if (r.path == "/api/auth/me") {
                json(
                    200,
                    """{"user":{"id":"u1","username":"noe","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
                       "hasPassword":true,"hasLockPin":true,"lockPinLength":4,"locked":true}}""",
                )
            } else {
                json(200, """{"autoLockMinutes":"1"}""")
            }
        }
        lock.onForeground()
        lock.sync()
        assertEquals(1, lock.settings.value.autoLockMinutes)
        assertFalse(lock.locked.value)
        lock.onForeground()
        assertFalse(lock.locked.value)
    }

    @Test
    fun `killed at any write of a wrong try, never more than five checks, never open`() = runBlocking {
        for (writes in 0..8) {
            reset()
            known()
            noServer()
            disk.checks = 0
            var starts = 0
            while (signedIn && starts++ < 12) {
                disk.writesLeft = writes
                runCatching { lock.unlock("0000") }
                assertTrue(lock.locked.value || !signedIn, "$writes writes: open")
                start()
                assertTrue(lock.locked.value || !signedIn, "$writes writes: open after a start")
            }
            assertTrue(disk.checks <= 5, "$writes writes: ${disk.checks} checks")
            // Killed before the check is noted, nothing was ever checked; after it, the fifth one ends the session.
            if (writes < 2) assertEquals(0, disk.checks) else assertFalse(signedIn, "$writes writes: still signed in")
        }
    }

    @Test
    fun `killed at any write of the right try, the app stays locked and the PIN still opens it`() = runBlocking {
        for (writes in 0..4) {
            reset()
            known()
            noServer()
            disk.writesLeft = writes
            val died = runCatching { lock.unlock("1234") }.isFailure
            start()
            assertTrue(signedIn)
            // A start with no trace of the time away locks, whether the try had ended or not.
            assertEquals(writes < 4, died, "$writes writes")
            assertTrue(lock.locked.value)
            assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
            assertEquals(0, tries)
        }
    }

    @Test
    fun `killed at any write of a sign-out, the next start is signed out`() = runBlocking {
        for (writes in 1..4) {
            reset()
            known()
            disk.writesLeft = writes
            runCatching { lock.leave { throw java.io.IOException("offline") } }
            start()
            assertFalse(signedIn, "$writes writes")
            assertEquals(PinRecord(), pinStore.read())
            assertFalse(memoryPrefs.signingOut || memoryPrefs.hasPin)
        }
    }

    @Test
    fun `a sign-out does not wait for a mute server`() = runBlocking {
        lock.leave(limitMillis = 100) { delay(60_000) }
        assertFalse(signedIn)
    }

    @Test
    fun `four tries without the server and one with it leave none without it, the server decides of its own`() = runBlocking {
        known()
        noServer()
        repeat(4) { lock.unlock("0000") }
        unlockAnswer = { json(401, """{"error":"Incorrect PIN","attemptsLeft":4}""") }
        // It refused, and signs nobody out yet: the phone does not either, but says what the next one may cost.
        repeat(2) { assertEquals(UnlockResult.WrongPin(1), lock.unlock("0000")) }
        assertTrue(signedIn)
        noServer()
        assertEquals(UnlockResult.SignedOut, lock.unlock("0000"))
        assertFalse(signedIn)
        assertEquals(PinRecord(), pinStore.read())
    }

    @Test
    fun `a strong biometric clears the phone's count, never the server's, and stops an erase on its way`() = runBlocking {
        known()
        lock.setBiometric(true)
        noServer()
        repeat(4) { lock.unlock("0000") }
        assertTrue(lock.unlockWithBiometric((lock.biometricRequest() as BiometricRequest.Strong).cipher))
        assertEquals(0, tries)
        memoryPrefs.locked = true
        lock.onForeground()
        // The server's count did not move: it is the lower one, and what the screen says.
        unlockAnswer = { json(401, """{"error":"Incorrect PIN","attemptsLeft":1}""") }
        assertEquals(UnlockResult.WrongPin(1), lock.unlock("0000"))
        noServer()
        repeat(3) { lock.unlock("0000") }
        assertEquals(4, tries)
        // The fifth is being judged (the server is slow) when the finger opens.
        unlockAnswer = { mute }
        val fifth = async(Dispatchers.Default) { lock.unlock("0000") }
        // The fourth left its mark too: the fifth is counted, then checked.
        until("noted") { pinStore.read().let { it.tries == 5 && it.checking } }
        assertTrue(lock.unlockWithBiometric((lock.biometricRequest() as BiometricRequest.Strong).cipher))
        fifth.await()
        assertTrue(signedIn)
        assertFalse(lock.locked.value)
        assertEquals(0, tries)
    }

    private fun me(version: String?) = json(
        200,
        """{"user":{"id":"u1","username":"noe","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
           "hasPassword":true,"hasLockPin":true,"lockPinLength":4,"locked":false}}""".let {
            if (version == null) it else it.replace("\"locked\"", "\"lockPinVersion\":\"$version\",\"locked\"")
        },
    )

    /** What the server's `auth.me` says of the PIN, and any other route with `ok`. */
    @Volatile
    private var version: String? = null
    private fun withVersion(v: String?) {
        version = v
        others = { r -> if (r.path == "/api/auth/me") me(version) else json(200, """{"ok":true}""") }
    }

    @Test
    fun `a PIN changed on the web shows as another version, and its verifier goes`() = runBlocking {
        withVersion("v1")
        known()
        until("bound") { pinStore.read().version == "v1" }
        lock.sync()
        assertTrue(pinStore.read().sealed != null)
        start()
        version = "v2"
        lock.sync()
        assertNull(pinStore.read().sealed)
        assertNull(pinStore.read().version)
        noServer()
        assertEquals(UnlockResult.Network, lock.unlock("1234"))
        // The new PIN, accepted: its own version.
        known("5678")
        until("bound again") { pinStore.read().version == "v2" }
        lock.sync()
        noServer()
        assertEquals(UnlockResult.Unlocked, lock.unlock("5678"))
    }

    @Test
    fun `the same PIN set again elsewhere is a new version of it once the server accepts it`() = runBlocking {
        withVersion("v1")
        known()
        until("bound") { pinStore.read().version == "v1" }
        version = "v2"
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        until("bound again") { pinStore.read().version == "v2" }
        assertTrue(pinStore.read().sealed != null)
    }

    @Test
    fun `a change made here takes the next version, an answer asked before it none`() = runBlocking {
        withVersion("v1")
        known()
        until("bound") { pinStore.read().version == "v1" }
        // Asked before the change, answered after: it tells of the old PIN.
        others = { r -> if (r.path == "/api/auth/me") me("v1").setHeadersDelay(600, TimeUnit.MILLISECONDS) else json(200, """{"ok":true}""") }
        val before = mock.server.requestCount
        val syncing = async(Dispatchers.Default) { lock.sync() }
        until("asked") { mock.server.requestCount > before }
        withVersion("v2")
        lock.setPin("5678", "1234")
        syncing.await()
        until("bound") { pinStore.read().version == "v2" }
        lock.sync()
        noServer()
        assertEquals(UnlockResult.Unlocked, lock.unlock("5678"))
    }

    @Test
    fun `a version not learned at once is taken later, also after a restart`() = runBlocking {
        others = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START) }
        known()
        delay(200)
        assertNull(pinStore.read().version)
        start()
        withVersion("v1")
        lock.sync()
        assertEquals("v1", pinStore.read().version)
        assertTrue(pinStore.read().sealed != null)
    }

    @Test
    fun `an older server without the version changes nothing`() = runBlocking {
        withVersion(null)
        known()
        lock.sync()
        start()
        lock.sync()
        assertNull(pinStore.read().version)
        noServer()
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
    }

    @Test
    fun `a new start knows how many tries are left`() = runBlocking {
        known()
        assertEquals(0, lock.triesLeft())
        noServer()
        for (left in 4 downTo 1) {
            assertEquals(UnlockResult.WrongPinOffline(left), lock.unlock("0000"))
            start()
            assertEquals(left, lock.triesLeft())
        }
        // The server refuses the fifth without signing out: the next one offline still erases.
        unlockAnswer = { json(401, """{"error":"Incorrect PIN","attemptsLeft":4}""") }
        lock.unlock("0000")
        start()
        assertEquals(1, lock.triesLeft())
        noServer()
        lock.unlock("1234")
        assertEquals(0, lock.triesLeft())
        lock.signedOut()
        assertEquals(0, lock.triesLeft())
    }

    @Test
    fun `the right fifth try, on a disk then full, does not sign out at the next start`() = runBlocking {
        known()
        noServer()
        repeat(4) { lock.unlock("0000") }
        val vault = PinVault(pinStore, cipher, rounds = 1_000)
        assertEquals(5, vault.begin("d1"))
        assertEquals(PinCheck.Right, vault.check("d1", "1234"))
        disk.full = true
        vault.accepted("d1")
        start()
        assertTrue(signedIn)
        assertEquals(PinRecord(), pinStore.read())
        // Nor does a try that could not be noted count, or tell anything.
        assertEquals(UnlockResult.Failed, lock.unlock("1234"))
        assertEquals(0, tries)
    }

    @Test
    fun `an answer that comes after the sign-out leaves nothing of the PIN`() = runBlocking {
        unlockAnswer = { json(200, """{"ok":true}""").setHeadersDelay(400, TimeUnit.MILLISECONDS) }
        val unlocking = async(Dispatchers.Default) { lock.unlock("1234") }
        until("asked") { tries == 1 }
        lock.signedOut()
        assertEquals(UnlockResult.SignedOut, unlocking.await())
        delay(200)
        assertEquals(PinRecord(), pinStore.read())
        assertNull(memoryPrefs.pinLength)
    }

    @Test
    fun `a PIN change whose answer is lost leaves no old verifier, one that did not happen keeps it`() = runBlocking {
        known()
        others = { json(403, """{"error":"Current PIN is incorrect"}""") }
        runCatching { lock.setPin("5678", "1111") }
        assertTrue(pinStore.read().sealed != null)
        // The PIN this phone knows, refused: it is not the one any more.
        runCatching { lock.setPin("5678", "1234") }
        assertNull(pinStore.read().sealed)

        known()
        others = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) }
        assertEquals(PinError.Network, (runCatching { lock.setPin("5678", "1234") }.exceptionOrNull() as PinException).error)
        assertNull(pinStore.read().sealed)
        noServer()
        // Neither PIN can be judged here: nothing counts, nothing is erased.
        repeat(6) { assertEquals(UnlockResult.Network, lock.unlock("5678")) }
        assertTrue(signedIn)
    }

    @Test
    fun `settings read before the PIN was set do not undo it`() = runBlocking {
        memoryPrefs.clear()
        start()
        others = { r ->
            if (r.path == "/api/auth/me") {
                json(
                    200,
                    """{"user":{"id":"u1","username":"noe","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
                       "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false}}""",
                ).setHeadersDelay(500, TimeUnit.MILLISECONDS)
            } else {
                json(200, """{"ok":true}""")
            }
        }
        val syncing = async(Dispatchers.Default) { lock.sync() }
        until("asked") { mock.server.requestCount > 0 }
        lock.setPin("1234", null)
        syncing.await()
        assertTrue(lock.settings.value.hasPin)
    }

    @Test
    fun `a Keystore that does not answer for now does not turn the biometric unlock off, a new finger does`() {
        lock.setBiometric(true)
        biometricKeys.busy = true
        assertNull(lock.biometricRequest())
        assertTrue(lock.settings.value.biometric)
        biometricKeys.busy = false
        assertTrue(lock.biometricRequest() is BiometricRequest.Strong)
        biometricKeys.invalidate()
        assertNull(lock.biometricRequest())
        assertFalse(lock.settings.value.biometric)
    }

    @Test
    fun `after a new finger the PIN brings the biometric unlock back, without the server too`() = runBlocking {
        for (offline in listOf(false, true)) {
            reset()
            known()
            lock.setBiometric(true)
            biometricKeys.invalidate()
            assertNull(lock.biometricRequest())
            assertTrue(lock.settings.value.biometricWaits)
            // The app killed meanwhile, a wrong PIN: still the PIN.
            start()
            assertNull(lock.biometricRequest())
            unlockAnswer = { refused }
            lock.unlock("0000")
            assertTrue(lock.settings.value.biometricWaits)
            assertFalse(lock.settings.value.biometric)
            if (offline) noServer() else unlockAnswer = { json(200, """{"ok":true}""") }
            assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
            assertFalse(lock.settings.value.biometricWaits)
            assertTrue(lock.settings.value.biometric)
            assertTrue(lock.biometricRequest() is BiometricRequest.Strong)
        }
    }

    @Test
    fun `a phone that cannot make the key again opens with the PIN all the same`() = runBlocking {
        known()
        lock.setBiometric(true)
        biometricKeys.invalidate()
        assertNull(lock.biometricRequest())
        biometricKeys.broken = true
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        assertFalse(lock.locked.value)
        assertFalse(lock.settings.value.biometric)
        assertFalse(lock.settings.value.biometricWaits)
    }

    @Test
    fun `a PIN the server refuses late lets no finger in`() = runBlocking {
        known()
        lock.setBiometric(true)
        biometricKeys.invalidate()
        assertNull(lock.biometricRequest())
        unlockAnswer = { late(refused) }
        assertEquals(UnlockResult.Unlocked, lock.unlock("1234"))
        until("locked again") { lock.refusedLate.value }
        assertNull(lock.biometricRequest())
        assertTrue(lock.settings.value.biometricWaits)
    }

    /** Signed in and locked again, as at the start of a test. */
    private fun reset() {
        disk.writesLeft = Int.MAX_VALUE
        disk.full = false
        memorySession.write(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
        pinStore.kept.record = PinRecord()
        memoryPrefs.clear()
        memoryPrefs.hasPin = true
        memoryPrefs.autoLockMinutes = 5
        memoryPrefs.locked = true
        start()
    }
}
