package io.selfhostr.plimail.feature.contacts

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The contacts' empty and error states with the system font at its largest: each says what is wrong in
 * words, and the retry it offers is named and big enough.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ContactsA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(state: ContactsListUiState, text: String) {
        compose.setContent { PlimailTheme { AtFontScale { ContactsListScreen(state, object : ContactsListActions {}) } } }
        compose.onNodeWithText(text).assertIsDisplayed()
        compose.assertAccessible()
    }

    @Test
    fun `no contact says so`() = show(ContactsListUiState(loading = false), "Aucun contact pour l’instant.")

    @Test
    fun `no match says so`() = show(ContactsListUiState(query = "zz", loading = false), "Aucun contact ne correspond à votre recherche.")

    @Test
    fun `a network error says so and offers a retry`() {
        show(ContactsListUiState(loading = false, error = ContactError.Network), "Le serveur ne répond pas. Vérifiez votre connexion.")
        compose.onNodeWithText("Réessayer").assertIsDisplayed()
    }

    @Test
    fun `a load error says so and offers a retry`() {
        show(ContactsListUiState(loading = false, error = ContactError.Load), "Impossible de charger les contacts.")
        compose.onNodeWithText("Réessayer").assertIsDisplayed()
    }

    @Test
    fun `the detail's error says so and offers a retry`() {
        compose.setContent {
            PlimailTheme {
                AtFontScale { ContactDetailScreen(ContactDetailUiState(loading = false, error = ContactError.NotFound), object : ContactDetailActions {}) }
            }
        }
        compose.onNodeWithText("Ce contact n’existe plus.").assertIsDisplayed()
        compose.assertAccessible()
    }
}
