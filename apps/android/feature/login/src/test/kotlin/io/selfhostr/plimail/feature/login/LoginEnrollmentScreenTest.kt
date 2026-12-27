package io.selfhostr.plimail.feature.login

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.auth.TotpSetup
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h1200dp-xxhdpi")
class LoginEnrollmentScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val setup = TotpSetup("JBSWY3DPEHPK3PXP", "data:image/png;base64,")

    @Test
    fun `the secret is shown in groups of four with the buttons of the enrollment`() {
        compose.setContent {
            PlimailTheme { LoginScreen(LoginUiState(username = "alice", step = LoginStep.Enrollment("tok", setup)), object : LoginActions {}) }
        }
        compose.onNodeWithText("JBSW Y3DP EHPK 3PXP").assertExists()
        compose.onNodeWithText("Ouvrir dans l'application d'authentification").assertExists()
        compose.onNodeWithText("Copier la clé").assertExists()
    }

    private val codes = LoginStep.RecoveryCodes(listOf("aaaa-bbbb", "cccc-dddd"))

    @Test
    fun `continuing is disabled until the codes are noted`() {
        val calls = mutableListOf<String>()
        val actions = object : LoginActions {
            override fun onCodesNoted(value: Boolean) { calls += "noted" }
        }
        compose.setContent { PlimailTheme { LoginScreen(LoginUiState(step = codes), actions) } }
        compose.onNodeWithText("aaaa-bbbb").assertExists()
        compose.onNodeWithText("Continuer").assertIsNotEnabled()
        compose.onNodeWithText("Je les ai notés").performClick()
        assertEquals(listOf("noted"), calls)
    }

    @Test
    fun `continuing is enabled once the codes are noted`() {
        compose.setContent { PlimailTheme { LoginScreen(LoginUiState(step = codes, codesNoted = true), object : LoginActions {}) } }
        compose.onNodeWithText("Continuer").assertIsEnabled()
    }
}
