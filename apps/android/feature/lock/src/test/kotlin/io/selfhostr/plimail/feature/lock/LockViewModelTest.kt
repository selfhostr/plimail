package io.selfhostr.plimail.feature.lock

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveOriginal
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.Clock
import java.util.concurrent.TimeUnit

class LockViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current).apply {
        signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
    }
    private val prefs = InMemoryLockPrefs().apply {
        hasPin = true
        autoLockMinutes = 5
        locked = true
    }
    private val appLock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC()).apply { onForeground() }

    // Built on first use, so after MainDispatcherExtension.beforeEach. Made as a field (before the extension runs),
    // viewModelScope is on the real Main and its settings collector lands on another thread, at any moment: the PIN
    // length can then reach the state after the digits, which wait for a 6th digit and never send.
    private val vm by lazy { LockViewModel(appLock, sessions, mock.api<AuthApi>()) }

    @AfterEach
    fun close() = mock.close()

    private fun type(pin: String) = pin.forEach { vm.digit(it.digitToInt()) }

    @Test
    fun `a known length sends the PIN at its last digit, and unlocks`() = runTest {
        prefs.pinLength = 4
        appLock.setBiometric(false) // publishes the settings again
        assertEquals("N", vm.state.value.initial)
        mock.enqueueJson(200, """{"ok":true}""")
        vm.state.test {
            assertEquals(4, awaitItem().dots)
            type("1234")
            val sent = mock.server.takeRequest(5, TimeUnit.SECONDS)!!
            assertEquals("/api/auth/unlock", sent.path)
            assertEquals("""{"pin":"1234"}""", sent.body.readUtf8())
            cancelAndIgnoreRemainingEvents()
        }
        // The answer unlocks on an OkHttp thread: it may already have landed, so wait for false rather than
        // expecting to see true first.
        appLock.locked.test {
            var locked = awaitItem()
            while (locked) locked = awaitItem()
            assertFalse(locked)
        }
    }

    @Test
    fun `without the server, a wrong PIN says how many tries are left`() = runTest {
        val pins = io.selfhostr.plimail.core.auth.PinVault.inMemory(rounds = 1_000).apply { keep("d1", "1234") }
        prefs.pinLength = 4
        val lock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC(), pins = pins).apply { onForeground() }
        val vm = LockViewModel(lock, sessions, mock.api<AuthApi>())
        mock.server.shutdown()
        vm.state.test {
            type(vm, "0000")
            var s = awaitItem()
            while (s.error == null) s = awaitItem()
            assertEquals(LockError.WrongPinOffline, s.error)
            assertEquals(4, s.triesLeft)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a new start with tries used says how many are left, at once and while typing`() = runTest {
        val pins = io.selfhostr.plimail.core.auth.PinVault.inMemory(rounds = 1_000).apply { repeat(4) { begin("d1") } }
        val lock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC(), pins = pins).apply { onForeground() }
        val vm = LockViewModel(lock, sessions, mock.api<AuthApi>())
        assertEquals(1, vm.state.value.triesLeft)
        assertEquals(null, vm.state.value.error)
        vm.digit(1)
        assertEquals(1, vm.state.value.triesLeft)
        assertEquals(0, this@LockViewModelTest.vm.state.value.triesLeft)
    }

    @Test
    fun `an unknown length grows the dots and waits for Deverrouiller`() = runTest {
        type("12345")
        val s = vm.state.value
        assertEquals(5, s.dots)
        assertTrue(s.canSubmit)
        assertEquals(0, mock.server.requestCount)
        vm.delete()
        assertEquals(4, vm.state.value.entered)
        assertEquals(4, vm.state.value.dots)
    }

    @Test
    fun `a wrong PIN clears the digits and says so, the 5th signs out`() = runTest {
        prefs.pinLength = 4
        appLock.setBiometric(false)
        mock.enqueueJson(401, """{"error":"Incorrect PIN"}""")
        vm.state.test {
            skipItems(1)
            type("0000")
            var s = awaitItem()
            while (s.error == null) s = awaitItem()
            assertEquals(LockError.WrongPin, s.error)
            assertEquals(0, s.entered)
            cancelAndIgnoreRemainingEvents()
        }
        assertTrue(appLock.locked.value)

        mock.enqueueJson(401, """{"error":"Too many attempts","signedOut":true}""")
        sessions.state.test {
            assertTrue(awaitItem() is AuthState.SignedIn)
            type("0000")
            assertEquals(AuthState.SignedOut, awaitItem())
        }
        assertFalse(appLock.locked.value)
    }

    @Test
    fun `the length from the server makes the right PIN unlock by itself, never a button`() = runTest {
        // A PIN set on the web: unknown here until auth.me says how many digits it has.
        mock.enqueueJson(
            200,
            """{"user":{"id":"u1","username":"noe","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
               "hasPassword":true,"hasLockPin":true,"lockPinLength":4,"locked":false}}""",
        )
        mock.enqueueJson(200, """{"autoLockMinutes":"5"}""")
        appLock.sync()
        mock.server.takeRequest(5, TimeUnit.SECONDS)
        mock.server.takeRequest(5, TimeUnit.SECONDS)
        assertEquals(4, vm.state.value.pinLength)

        mock.enqueueJson(200, """{"ok":true}""")
        "123".forEach {
            vm.digit(it.digitToInt())
            assertFalse(vm.state.value.canSubmit)
        }
        vm.digit(4)
        assertFalse(vm.state.value.canSubmit)
        val sent = mock.server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/auth/unlock", sent.path)
        assertEquals("""{"pin":"1234"}""", sent.body.readUtf8())
        appLock.locked.test {
            var locked = awaitItem()
            while (locked) locked = awaitItem()
            assertFalse(locked)
        }
    }

    @Test
    fun `the weak biometric opens the lock with no cipher, the strong one never does`() {
        prefs.biometric = true
        prefs.biometricWeak = false
        vm.biometricSucceeded(null)
        assertTrue(appLock.locked.value)
        appLock.setBiometric(true, io.selfhostr.plimail.core.auth.BiometricLevel.Weak)
        assertEquals(io.selfhostr.plimail.core.auth.BiometricRequest.Weak, vm.biometricRequest())
        vm.biometricSucceeded(null)
        assertFalse(appLock.locked.value)
    }

    @Test
    fun `Se deconnecter revokes the token then signs out, even offline`() = runTest {
        mock.enqueueJson(500, """{"error":"boom"}""")
        sessions.state.test {
            skipItems(1)
            vm.signOut()
            assertEquals(AuthState.SignedOut, awaitItem())
        }
        assertEquals("/api/auth/logout", mock.server.takeRequest().path)
    }

    @Test
    fun `Se deconnecter deletes the waiting shares, five wrong PINs keep them`() = runTest {
        val dir = java.nio.file.Files.createTempDirectory("shares").toFile()
        val shares = ShareStore(dir)
        fun share(owner: String): String = shares.newId().also { id ->
            shares.file(id, "f0").writeText("abc")
            shares.save(SharedItem(id, 1, files = listOf(SharedFile("f0", "a.txt", "text/plain", 3)), owner = owner, outgoing = Outgoing("Léa", "c1", waiting = true)))
        }
        val owner = sessions.state.value.shareOwner!!
        val vm = LockViewModel(appLock, sessions, mock.api<AuthApi>(), shares)
        val id = share(owner)
        assertEquals(1, vm.state.value.waitingShares)
        mock.enqueueJson(401, """{"error":"no","signedOut":true}""")
        sessions.state.test {
            skipItems(1)
            type(vm, "123456")
            assertEquals(AuthState.SignedOut, awaitItem())
            assertTrue(shares.file(id, "f0").isFile)
            sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d2", "noe"))
            skipItems(1)
            mock.enqueueJson(200, """{"ok":true}""")
            vm.signOut()
            assertTrue(dir.list().orEmpty().isEmpty())
            assertEquals(AuthState.SignedOut, awaitItem())
        }
        dir.deleteRecursively()
    }

    @Test
    fun `locked, a sign-out says how many moves it loses, and nothing else of them`() = runTest {
        val kept = KeptMoves(owner = { sessions.state.value.shareOwner })
        assertTrue(kept.hold("m"))
        assertTrue(kept.put(KeptMove("m", sessions.state.value.shareOwner!!, MoveKind.Event, "Lunch", 1, MoveOriginal("e"), JsonPrimitive("x"), null)))
        val vm = LockViewModel(appLock, sessions, mock.api<AuthApi>(), moves = kept)
        assertEquals(0, vm.state.value.movesAtStake)
        vm.state.test {
            vm.askSignOut()
            var s = awaitItem()
            while (s.movesAtStake == 0) s = awaitItem()
            assertEquals(1, s.movesAtStake)
            assertFalse("Lunch" in "$s")
        }
        assertEquals(0, mock.server.requestCount)
    }

    private fun type(vm: LockViewModel, pin: String) = pin.forEach { vm.digit(it.digitToInt()) }
}
