package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.Clock

/** Réglages > Verrouillage and the PIN form, against a mock server. */
class LockSettingsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current).apply {
        signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d1", "noe"))
    }
    private val prefs = InMemoryLockPrefs()
    private val appLock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC())

    @AfterEach
    fun close() = mock.close()

    private fun pinForm(mode: PinEditMode) =
        PinEditViewModel(SavedStateHandle(mapOf("mode" to mode.name)), appLock)

    @Test
    fun `the form checks the PIN before sending it`() = runTest {
        val vm = pinForm(PinEditMode.Set)
        vm.pin("12")
        vm.confirm("12")
        vm.save()
        assertEquals(PinFormError.Format, vm.state.value.error)
        vm.pin("1234x56")
        assertEquals("123456", vm.state.value.pin)
        vm.confirm("123455")
        vm.save()
        assertEquals(PinFormError.Mismatch, vm.state.value.error)
        assertTrue(routes.requests.isEmpty())
    }

    @Test
    fun `setting a PIN, then a wrong current PIN to change it`() = runTest {
        routes.on("POST /api/auth/lock-pin", 200, """{"ok":true}""")
        val set = pinForm(PinEditMode.Set)
        set.pin("4321")
        set.confirm("4321")
        set.save()
        set.state.until { it.done }
        assertTrue(appLock.settings.value.hasPin)

        routes.reset("POST /api/auth/lock-pin")
        routes.on("POST /api/auth/lock-pin", 403, """{"error":"Current PIN is incorrect"}""")
        val change = pinForm(PinEditMode.Change)
        change.current("1111")
        change.pin("5555")
        change.confirm("5555")
        change.save()
        assertEquals(PinFormError.CurrentWrong, change.state.until { !it.saving && it.error != null }.error)
        assertEquals("""{"pin":"5555","currentPin":"1111"}""", routes.calls("POST /api/auth/lock-pin").last().body.readUtf8())
    }

    @Test
    fun `the delay is saved on the server and shown in Reglages`() = runTest {
        prefs.hasPin = true
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        val vm = LockSettingsViewModel(AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC())) { true }
        vm.setAutoLock(15)
        val s = vm.state.until { it.saving == null && it.lock.autoLockMinutes == 15 }
        assertTrue(s.lock.enabled)
        assertTrue(s.biometricAvailable)
        assertEquals("""{"autoLockMinutes":"15"}""", routes.calls("PATCH /api/auth/preferences").single().body.readUtf8())
    }
}
