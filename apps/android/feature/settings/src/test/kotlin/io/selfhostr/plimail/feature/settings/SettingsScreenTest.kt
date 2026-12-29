package io.selfhostr.plimail.feature.settings

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.contacts.AddressBookInfo
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Réglages as iOS has it: the accounts open their form, a back arrow. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class SettingsScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val state = SettingsUiState(
        server = "mail.exemple.ch",
        accounts = listOf(MailAccount("a", "Personnel", "noe@exemple.ch", "#7da9ff"), MailAccount("b", "Travail", "noe@atelier.ch", "#2fd17c")),
        deviceCount = 2,
    )

    private class Recorder : SettingsActions {
        val opened = mutableListOf<Any>()
        override fun back() { opened += "back" }
        override fun open(entry: SettingsEntry) { opened += entry }
        override fun openAccount(id: String) { opened += "account:$id" }
        override fun addAccount() { opened += "add" }
        override fun groupConversations(on: Boolean) { opened += "group:$on" }
        override fun phoneContacts(on: Boolean) { opened += "phone:$on" }
        override fun openPhoneSettings() { opened += "phoneSettings" }
    }

    @Test
    fun `an account opens its form, and the row that adds one goes when it is not allowed`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state.copy(canAddAccount = false), actions) } }
        compose.onNodeWithText("noe@atelier.ch").performClick()
        compose.onNodeWithContentDescription("Retour").performClick()
        assertEquals(listOf("account:b", "back"), actions.opened)
        assertEquals(0, compose.onAllNodesWithText("Ajouter un compte").fetchSemanticsNodes().size)
        compose.onNodeWithText("mail.exemple.ch · 2 comptes").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `the last row adds an account`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions) } }
        compose.onNodeWithText("Ajouter un compte").performClick()
        assertEquals(listOf("add"), actions.opened)
    }

    @Test
    fun `the sign-out confirmation says the waiting shares go`() {
        compose.setContent { PlimailTheme { SettingsScreen(state.copy(waitingShares = 1), Recorder()) } }
        compose.onNodeWithTag("signOutButton").performScrollTo().performClick()
        compose.onNodeWithText("1 envoi en attente sera supprimé.").assertIsDisplayed()
    }

    @Test
    fun `the conversation switch is off by default and turns grouping on`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions) } }
        compose.onNodeWithTag("groupConversationsRow").performScrollTo().assertIsOff().performClick()
        assertEquals(listOf<Any>("group:true"), actions.opened)
    }

    @Test
    fun `the contacts in the phone are off by default, a refusal says so, the books come with a choice`() {
        val actions = Recorder()
        var phone by androidx.compose.runtime.mutableStateOf(PhoneContactsUiState())
        compose.setContent { PlimailTheme { SettingsScreen(state, actions, phone = phone) } }
        compose.onNodeWithTag("phoneContactsRow").performScrollTo().assertIsOff().performClick()
        phone = PhoneContactsUiState(problem = PhoneContactsProblem.Refused)
        compose.onNodeWithText("L’accès aux contacts est refusé. Ouvrir les paramètres d’Android").performScrollTo().performClick()
        phone = PhoneContactsUiState(on = true)
        assertEquals(0, compose.onAllNodesWithText("Carnets affichés").fetchSemanticsNodes().size)
        phone = phone.copy(books = listOf(AddressBookInfo("b1", "Famille", "dav.exemple.ch", readOnly = false, count = 1)))
        compose.onNodeWithTag("phoneBooksRow").performScrollTo().performClick()
        assertEquals(listOf<Any>("phone:true", "phoneSettings", SettingsEntry.PhoneBooks), actions.opened)
    }

    @Test
    fun `every address book is shown until it is turned off`() {
        val shown = mutableListOf<Pair<String, Boolean>>()
        val state = PhoneContactsUiState(on = true, books = listOf(AddressBookInfo("b1", "Famille", "dav.exemple.ch", readOnly = false, count = 1)), hidden = setOf("local"))
        compose.setContent { PlimailTheme { PhoneBooksScreen(state, onBack = {}) { book, on -> shown += book to on } } }
        compose.onNodeWithText("Famille").performClick()
        compose.onNodeWithText("Contacts de Plimail").performClick()
        assertEquals(listOf("b1" to false, "local" to true), shown)
    }

    @Test
    fun `Tâches is not a row of Réglages any more`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions) } }
        assertEquals(0, compose.onAllNodesWithText("Tâches").fetchSemanticsNodes().size)
    }
}
