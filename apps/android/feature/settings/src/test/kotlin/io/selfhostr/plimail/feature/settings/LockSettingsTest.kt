package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.BiometricLevel
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.InMemoryWidgetPrivacyPrefs
import io.selfhostr.plimail.core.auth.WidgetPrivacy
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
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

    private fun lockPage() = LockSettingsViewModel(appLock) { BiometricLevel.Strong }

    @Test
    fun `masquer le contenu des widgets is off by default, kept, and independent of the PIN`() = runTest {
        val kept = InMemoryWidgetPrivacyPrefs()
        val privacy = WidgetPrivacy(kept)
        val vm = LockSettingsViewModel(appLock, privacy) { BiometricLevel.Strong }
        assertFalse(vm.state.value.widgetsHideContent)
        assertFalse(appLock.settings.value.hasPin)
        vm.setWidgetsHideContent(true)
        assertTrue(vm.state.until { it.widgetsHideContent }.widgetsHideContent)
        assertTrue(kept.hidesContent)
        assertTrue(privacy.hidesContent.value)
        // Read again at the next start of the app.
        assertTrue(WidgetPrivacy(kept).hidesContent.value)
        vm.setWidgetsHideContent(false)
        assertFalse(vm.state.until { !it.widgetsHideContent }.widgetsHideContent)
        assertFalse(kept.hidesContent)
        assertTrue(routes.requests.isEmpty())
    }

    @Test
    fun `the PIN typed in the page is checked before it is sent`() = runTest {
        val vm = lockPage()
        vm.newPin("12")
        assertFalse(vm.state.value.canSavePin)
        vm.newPin("1234x5678")
        assertEquals("123456", vm.state.value.newPin)
        vm.removePin()
        assertEquals(PinFormError.CurrentWrong, vm.state.value.pinError)
        assertTrue(routes.requests.isEmpty())
    }

    @Test
    fun `setting a PIN, then a wrong current PIN to change it`() = runTest {
        routes.on("POST /api/auth/lock-pin", 200, """{"ok":true}""")
        val vm = lockPage()
        vm.newPin("4321")
        vm.savePin()
        val saved = vm.state.until { it.done != null }
        assertEquals(PinDone.Saved, saved.done)
        assertEquals("", saved.newPin)
        assertTrue(appLock.settings.value.hasPin)
        assertEquals("""{"pin":"4321"}""", routes.calls("POST /api/auth/lock-pin").single().body.readUtf8())

        routes.reset("POST /api/auth/lock-pin")
        routes.on("POST /api/auth/lock-pin", 403, """{"error":"Current PIN is incorrect"}""")
        vm.newPin("5555")
        vm.currentPin("1111")
        vm.savePin()
        assertEquals(PinFormError.CurrentWrong, vm.state.until { !it.pinBusy && it.pinError != null }.pinError)
        assertEquals("""{"pin":"5555","currentPin":"1111"}""", routes.calls("POST /api/auth/lock-pin").last().body.readUtf8())
        // The fields stay for another try.
        assertEquals("5555", vm.state.value.newPin)
    }

    @Test
    fun `the delay is saved on the server, with the delays iOS offers`() = runTest {
        prefs.hasPin = true
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        val vm = LockSettingsViewModel(AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC())) { BiometricLevel.Strong }
        vm.setAutoLock(20)
        val s = vm.state.until { it.saving == null && it.lock.autoLockMinutes == 20 }
        assertTrue(s.lock.enabled)
        assertTrue(s.biometricAvailable)
        assertEquals("""{"autoLockMinutes":"20"}""", routes.calls("PATCH /api/auth/preferences").single().body.readUtf8())
    }

    @Test
    fun `the switch shows only when the phone offers a fingerprint or face, read again on each visit`() = runTest {
        var level = BiometricLevel.None
        val vm = LockSettingsViewModel(appLock) { level }
        assertFalse(vm.state.value.biometricAvailable)
        // Enrolled in the system settings, then back to this page.
        level = BiometricLevel.Weak
        vm.refresh()
        assertEquals(BiometricLevel.Weak, vm.state.value.biometricLevel)
        assertTrue(vm.state.value.biometricAvailable)
    }

    @Test
    fun `a weak face only turns on the weak kind, a strong one its key`() = runTest {
        prefs.hasPin = true
        val lock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC())
        LockSettingsViewModel(lock) { BiometricLevel.Weak }.setBiometric(true)
        assertTrue(prefs.biometric)
        assertTrue(prefs.biometricWeak)
        LockSettingsViewModel(lock) { BiometricLevel.Strong }.setBiometric(true)
        assertTrue(prefs.biometric)
        assertFalse(prefs.biometricWeak)
        LockSettingsViewModel(lock) { BiometricLevel.Strong }.setBiometric(false)
        assertFalse(prefs.biometric)
    }
}
