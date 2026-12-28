package io.selfhostr.plimail.feature.login

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.auth.TotpSetup
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * JVM screenshots of the sign-in steps, light and dark (Robolectric native graphics + Roborazzi). CI records
 * them with `-Proborazzi.test.record=true` and uploads `build/outputs/roborazzi` as an artifact.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class LoginScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val filled = LoginUiState(server = "mail.exemple.ch", username = "alice", password = "secret")

    private fun shot(name: String, state: LoginUiState) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { LoginScreen(state, object : LoginActions {}) } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/login_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/login_${name}_dark.png")
    }

    @Test
    fun welcome() = shot("welcome", LoginUiState())

    @Test
    fun welcomeAfterTheSessionEnded() = shot("welcome_session_ended", LoginUiState(sessionEnded = true))

    @Test
    fun credentialsEmpty() = shot("credentials_empty", LoginUiState(step = LoginStep.Credentials))

    @Test
    fun credentials() = shot("credentials", filled.copy(step = LoginStep.Credentials, password = ""))

    @Test
    fun credentialsFieldErrors() = shot(
        "credentials_field_errors",
        LoginUiState(
            step = LoginStep.Credentials,
            server = "http://exemple.ch",
            serverError = FieldError.ServerUrl,
            usernameError = FieldError.Required,
            passwordError = FieldError.Required,
        ),
    )

    @Test
    fun credentialsError() = shot(
        "credentials_error",
        filled.copy(step = LoginStep.Credentials, error = SignInError.Credentials, password = ""),
    )

    @Test
    fun totp() = shot("totp", filled.copy(step = LoginStep.Totp("ch"), code = "123"))

    @Test
    fun recovery() = shot("recovery", filled.copy(step = LoginStep.Totp("ch", recovery = true)))

    @Test
    fun emailCode() = shot("email_code", filled.copy(step = LoginStep.EmailCode("ch", "a***@exemple.ch")))

    @Test
    fun enrollmentOnWeb() = shot("enrollment_web", filled.copy(step = LoginStep.Enrollment(null)))

    @Test
    fun enrollment() = shot(
        "enrollment",
        filled.copy(step = LoginStep.Enrollment("tok", TotpSetup("JBSWY3DPEHPK3PXP", "data:image/png;base64,"))),
    )

    @Test
    fun recoveryCodes() = shot("recovery_codes", filled.copy(step = LoginStep.RecoveryCodes(listOf("aaaa-bbbb", "cccc-dddd"))))
}
