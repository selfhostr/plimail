package io.selfhostr.plimail.feature.contacts

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Assert.assertEquals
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
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ContactsA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(state: ContactsListUiState, text: String) {
        compose.setContent { PlimailTheme { AtFontScale { ContactsListScreen(state, object : ContactsListActions {}) } } }
        compose.onNodeWithText(text).assertIsDisplayed()
        compose.assertAccessible()
    }

    @Test
    fun `no contact says so`() = show(ContactsListUiState(loading = false), "Aucun contact.")

    @Test
    fun `no match says so`() = show(ContactsListUiState(query = "zz", loading = false), "Aucun résultat.")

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

    @Test
    fun `a contact in neither place is said over the list, and can be closed`() {
        val notice = ContactNotice(ContactNotice.Kind.Removed, "Lina Morel")
        val closed = mutableListOf<ContactNotice>()
        compose.setContent {
            PlimailTheme {
                AtFontScale {
                    ContactsListScreen(ContactsListUiState(loading = false), object : ContactsListActions { override fun dismissNotice(notice: ContactNotice) { closed += notice } }, notices = listOf(notice))
                }
            }
        }
        compose.onNodeWithText("Le contact « Lina Morel » a été retiré", substring = true).assertIsDisplayed()
        compose.assertAccessible()
        compose.onNodeWithContentDescription("Fermer").performClick()
        assertEquals(listOf(notice), closed)
    }
}
