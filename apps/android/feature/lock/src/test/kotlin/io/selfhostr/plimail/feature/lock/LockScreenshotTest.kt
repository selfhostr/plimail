package io.selfhostr.plimail.feature.lock

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the lock screen (the mobile mockup Lock), light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class LockScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lock_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lock_${name}_dark.png")
    }

    @Test
    fun mockup() = shot("main") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, entered = 2, biometric = true), object : LockActions {})
    }

    @Test
    fun wrongPin() = shot("wrong") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, error = LockError.WrongPin), object : LockActions {})
    }

    @Test
    fun wrongPinOffline() = shot("wrong_offline") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, error = LockError.WrongPinOffline, triesLeft = 1), object : LockActions {})
    }

    /** A new start with one try left: said before anything is typed. */
    @Test
    fun lastTry() = shot("last_try") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, triesLeft = 1), object : LockActions {})
    }.also {
        compose.onNodeWithText("Dernier essai avant que Plimail vous déconnecte et efface les mails de ce téléphone", substring = true).assertExists()
    }

    @Test
    fun biometricWaits() = shot("biometric_waits") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, biometricWaits = true), object : LockActions {})
    }.also { compose.onNodeWithText("Saisissez votre code PIN une fois", substring = true).assertExists() }

    @Test
    fun noOfflinePin() = shot("no_offline_pin") {
        LockScreen(LockUiState(initial = "N", pinLength = 4, error = LockError.Network), object : LockActions {})
    }

    /** The last digit of a known length sends the PIN by itself: no button, the spinner while it is checked. */
    @Test
    fun autoUnlock() = shot("auto_unlock") {
        LockScreen(LockUiState(initial = "N", pinLength = 6, entered = 6, busy = true, biometric = true), object : LockActions {})
    }

    @Test
    fun unknownLength() = shot("open_length") {
        LockScreen(LockUiState(initial = "N", entered = 5), object : LockActions {})
    }
}
