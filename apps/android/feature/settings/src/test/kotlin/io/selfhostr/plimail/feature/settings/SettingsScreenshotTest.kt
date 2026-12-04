package io.selfhostr.plimail.feature.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.api.models.AuthDevice
import io.selfhostr.plimail.api.models.AuthSession
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of Réglages and its screens, light and dark (see LoginScreenshotTest). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class SettingsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_${name}_dark.png")
    }

    private val accounts = listOf(
        MailAccount("a", "Personnel", "noe@exemple.ch", "#7da9ff"),
        MailAccount("b", "Travail", "noe@atelier.ch", "#2fd17c", notificationsMuted = true),
        MailAccount("c", "Association", "info@club.ch", "#f2b033", syncError = "Authentication failed"),
        MailAccount("d", "Archives", "old@exemple.ch", "#c9cdd3", enabled = false, notificationsMuted = true),
    )

    @Test
    fun main() = shot("main") {
        SettingsScreen(
            SettingsUiState(username = "noe", server = "mail.exemple.ch", accountCount = 4, notifiedCount = 4, deviceCount = 3, theme = ThemeMode.Dark, lock = io.selfhostr.plimail.core.auth.LockSettings(hasPin = true, autoLockMinutes = 30)),
            object : SettingsActions {},
        )
    }

    @Test
    fun accounts() = shot("accounts") { AccountsScreen(AccountsUiState(accounts = accounts, loading = false), object : AccountsActions {}) }

    @Test
    fun notifications() = shot("notifications") {
        NotificationsScreen(AccountsUiState(accounts = accounts, loading = false), object : AccountsActions {})
    }

    private val signatureList = listOf(SignatureItem("s1", "Travail", "Noé, Atelier Martin"), SignatureItem("s2", "Perso", "Noé"))

    @Test
    fun signatures() = shot("signatures") {
        SignaturesScreen(
            SignaturesUiState(
                signatures = signatureList,
                targets = listOf(
                    SignatureTarget("a", null, "Personnel", "noe@exemple.ch", "s2"),
                    SignatureTarget("a", "al1", "Noé Atelier", "noe@atelier.ch", null),
                    SignatureTarget("b", null, "Travail", "noe@atelier.ch", "s1"),
                    SignatureTarget("c", null, "Association", "info@club.ch", null),
                ),
                loading = false,
            ),
            object : SignaturesActions {},
        )
    }

    @Test
    fun signaturesPicking() = shot("signatures_picking") {
        val t = SignatureTarget("b", null, "Travail", "noe@atelier.ch", "s1")
        SignaturesScreen(SignaturesUiState(signatures = signatureList, targets = listOf(t), loading = false, picking = t), object : SignaturesActions {})
    }

    @Test
    fun signatureFormatted() = shot("signature_formatted") {
        SignatureEditScreen(
            SignatureEditUiState(isNew = false, name = "Travail", text = "Noé\nAtelier Martin", editable = false, previewHtml = "<div><b>Noé</b></div><div>Atelier Martin</div>"),
            object : SignatureEditActions {},
        )
    }

    @Test
    fun signatureLosesFormatting() = shot("signature_loses_formatting") {
        SignatureEditScreen(
            SignatureEditUiState(isNew = false, name = "Travail", text = "Noé\nAtelier Martin", editable = false, previewHtml = "<div><b>Noé</b></div>", confirmText = true),
            object : SignatureEditActions {},
        )
    }

    private val pgpState = PgpUiState(
        own = listOf(
            OwnKeyItem("k1", "3a1f90c2aabbccdd11223344556677889900eeff", listOf("noe@exemple.ch"), "Personnel", "a", auto = true, stale = false),
            OwnKeyItem("k2", "0011223344556677889900aabbccddeeff001122", listOf("noe@atelier.ch"), null, null, auto = false, stale = true),
        ),
        keyring = listOf(
            KeyringItem("zoe@autre.ch", "AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555", "wkd", false),
            KeyringItem("max@club.ch", "FFFF1111BBBB2222CCCC3333DDDD4444EEEE5555", "manual", true),
        ),
        accounts = accounts,
        loading = false,
    )

    @Test
    fun pgp() = shot("pgp") { PgpScreen(pgpState, object : PgpActions {}) }

    @Test
    fun pgpEmpty() = shot("pgp_empty") { PgpScreen(PgpUiState(loading = false), object : PgpActions {}) }

    @Test
    fun pgpRemove() = shot("pgp_remove") { PgpScreen(pgpState.copy(confirm = PgpConfirm.RemoveOwn("k1")), object : PgpActions {}) }

    @Test
    fun lock() = shot("lock") {
        LockSettingsScreen(
            LockSettingsUiState(lock = io.selfhostr.plimail.core.auth.LockSettings(hasPin = true, autoLockMinutes = 30, biometric = true), biometricAvailable = true),
            object : LockSettingsActions {},
        )
    }

    @Test
    fun lockNoPin() = shot("lock_no_pin") { LockSettingsScreen(LockSettingsUiState(), object : LockSettingsActions {}) }

    @Test
    fun pinChange() = shot("pin_change") {
        PinEditScreen(PinEditUiState(mode = PinEditMode.Change, current = "1234", pin = "56", error = PinFormError.Format), object : PinEditActions {})
    }

    @Test
    fun appearance() = shot("appearance") { AppearanceScreen(ThemeMode.System, onBack = {}, onSelect = {}) }

    private val devicesState = DevicesUiState(
        devices = listOf(
            AuthDevice("d1", "Pixel 8", "android", "2026-12-01T10:00:00Z", lastUsedAt = null, lastIp = null, current = true),
            AuthDevice("d2", "iPad de Noé", "ios", "2026-11-01T10:00:00Z", lastUsedAt = "2026-12-02T10:00:00Z", lastIp = "198.51.100.4", current = false),
        ),
        sessions = listOf(
            AuthSession(
                "0123456789abcdef0123456789abcdef", current = false, createdAt = "2026-12-01T09:00:00Z", lastSeenAt = "2026-12-03T09:00:00Z",
                ip = "203.0.113.7", userAgent = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
            ),
            AuthSession("fedcba9876543210fedcba9876543210", current = false, createdAt = "2026-11-20T09:00:00Z", lastSeenAt = "2026-11-28T09:00:00Z", ip = null, userAgent = null),
        ),
        loading = false,
    )

    @Test
    fun devices() = shot("devices") { DevicesScreen(devicesState, object : DevicesActions {}) }

    @Test
    fun devicesAfterRefusal() = shot("devices_after_refusal") {
        DevicesScreen(devicesState.copy(afterRefusal = true, confirm = RevokeTarget.Others), object : DevicesActions {})
    }

    @Test
    fun about() = shot("about") {
        AboutScreen(AboutUiState(appVersion = "0.1.0", server = "https://mail.exemple.ch", serverVersion = "0.4.2"), onBack = {})
    }
}
