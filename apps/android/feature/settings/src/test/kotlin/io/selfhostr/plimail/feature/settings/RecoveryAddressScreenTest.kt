package io.selfhostr.plimail.feature.settings

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The page of Réglages > Adresse de secours, in the web's words, at phone width. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class RecoveryAddressScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private class Recorder : RecoveryAddressActions {
        val calls = mutableListOf<String>()
        override fun open(form: RecoveryForm) { calls += "open:$form" }
        override fun cancelPending() { calls += "cancel" }
        override fun submit() { calls += "submit" }
    }

    private fun show(state: RecoveryUiState, actions: RecoveryAddressActions = Recorder()) =
        compose.setContent { PlimailTheme { RecoveryAddressScreen(state, actions) } }

    @Test
    fun `with no address it says what it is for and offers to add one`() {
        val actions = Recorder()
        show(RecoveryUiState(loaded = true), actions)
        compose.onNodeWithText("Pour retrouver votre compte si vous perdez votre mot de passe, et vous prévenir d’un changement important. Choisissez une adresse que vous pouvez ouvrir sans Plimail.").assertIsDisplayed()
        compose.onNodeWithText("Aucune adresse de secours.").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithTag("recoveryRemove").fetchSemanticsNodes().size)
        compose.onNodeWithTag("recoveryAdd").performScrollTo().performClick()
        assertEquals(listOf("open:Add"), actions.calls)
    }

    @Test
    fun `a pending address says so, and can be sent again or cancelled`() {
        val actions = Recorder()
        show(RecoveryUiState(loaded = true, email = "ancienne@exemple.org", pending = "nouvelle@exemple.org"), actions)
        compose.onNodeWithText("ancienne@exemple.org").assertIsDisplayed()
        compose.onNodeWithText("En attente : ouvrez le lien envoyé à nouvelle@exemple.org.").assertIsDisplayed()
        compose.onNodeWithTag("recoveryResend").performScrollTo().performClick()
        compose.onNodeWithTag("recoveryCancelPending").performScrollTo().performClick()
        assertEquals(listOf("open:Resend", "cancel"), actions.calls)
    }

    @Test
    fun `the form asks for the password, warns about an own mailbox and shows the error`() {
        val state = RecoveryUiState(
            loaded = true,
            form = RecoveryForm.Add,
            address = "noe@exemple.ch",
            ownAddresses = setOf("noe@exemple.ch"),
            error = RecoveryError.SmtpDisabled,
        )
        show(state)
        compose.onNodeWithTag("recoveryPasswordField").assertIsDisplayed()
        compose.onNodeWithTag("recoveryOwnMailbox").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("recoverySubmit").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Ce serveur ne peut pas envoyer d’e-mails pour le moment : le lien ne peut pas partir. Demandez à votre administrateur de régler l’envoi.").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `the send button wakes up with an address and a password`() {
        show(RecoveryUiState(loaded = true, form = RecoveryForm.Change, email = "a@exemple.org", address = "b@exemple.org", password = "x"))
        compose.onNodeWithTag("recoverySubmit").performScrollTo().assertIsEnabled()
    }
}
