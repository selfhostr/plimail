package io.selfhostr.plimail.feature.agenda

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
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
 * The agenda's empty and error states with the system font at its largest: each says what is wrong in words,
 * and the action it offers (retry) is named and big enough.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class AgendaA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private val base = Fixtures.state()

    private fun show(state: AgendaUiState, text: String, substring: Boolean = false) {
        compose.setContent { PlimailTheme { AtFontScale { AgendaScreen(state, object : AgendaActions {}) } } }
        compose.onNodeWithText(text, substring = substring).assertIsDisplayed()
        compose.assertAccessible()
    }

    @Test
    fun `no calendar says so`() = show(AgendaUiState(today = base.today, zone = base.zone), "Aucun agenda", substring = true)

    @Test
    fun `the bell says how many invitations wait`() {
        compose.setContent { PlimailTheme { AgendaScreen(base.copy(invitations = Fixtures.invitations), object : AgendaActions {}) } }
        compose.onNodeWithContentDescription("2 invitations en attente").assertExists()
    }

    @Test
    fun `no bell without an invitation waiting, and it follows the count live`() {
        var state by mutableStateOf(base.copy(invitations = emptyList()))
        compose.setContent { PlimailTheme { AgendaScreen(state, object : AgendaActions {}) } }
        compose.onNodeWithContentDescription("Invitations").assertDoesNotExist()
        state = base.copy(invitations = Fixtures.invitations)
        compose.onNodeWithContentDescription("2 invitations en attente").assertIsDisplayed()
        state = base.copy(invitations = Fixtures.invitations.take(1))
        compose.onNodeWithContentDescription("1 invitation en attente").assertIsDisplayed()
        state = base.copy(invitations = emptyList())
        compose.waitForIdle()
        compose.onNodeWithContentDescription("invitation", substring = true).assertDoesNotExist()
        compose.onNodeWithContentDescription("Invitations").assertDoesNotExist()
    }

    @Test
    fun `an empty list says so`() = show(base.copy(view = AgendaView.List, events = emptyList(), days = emptyMap()), "Aucun événement dans les 30 prochains jours.")

    @Test
    fun `a load error says so and offers a retry`() {
        show(base.copy(view = AgendaView.List, error = AgendaError.Load), "Impossible de charger l'agenda.")
        compose.onNodeWithText("Réessayer").assertIsDisplayed()
    }

    @Test
    fun `a network error says so and offers a retry`() {
        show(base.copy(view = AgendaView.List, error = AgendaError.Network), "Le serveur ne répond pas. Vérifiez votre connexion.")
        compose.onNodeWithText("Réessayer").assertIsDisplayed()
    }

    @Test
    fun `a save error can be dismissed by a named button`() {
        show(base.copy(view = AgendaView.List, error = AgendaError.Save), "L'enregistrement a échoué.")
        compose.onNodeWithContentDescription("Fermer").assertIsDisplayed()
    }

    @Test
    fun `a calendar's row says whether it is shown`() {
        compose.setContent {
            PlimailTheme {
                AtFontScale { CalendarsPanel(base.copy(calendars = Fixtures.calendarsMore, shares = Fixtures.shares), object : AgendaActions {}) }
            }
        }
        compose.onNodeWithText("Équipe", substring = true).assertIsOff()
        compose.onNodeWithText("Bureau", substring = true).assertIsOn()
        compose.assertAccessible()
    }
}
