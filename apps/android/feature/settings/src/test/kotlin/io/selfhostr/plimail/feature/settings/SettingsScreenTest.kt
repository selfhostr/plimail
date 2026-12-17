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
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Réglages as iOS has it: the accounts open their form, Tâches only while tasks are on, a back arrow. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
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
        override fun groupConversations(on: Boolean) { opened += "group:$on" }
    }

    @Test
    fun `an account opens its form, and no account is added from the phone`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions, tasksOn = false) } }
        compose.onNodeWithText("noe@atelier.ch").performClick()
        compose.onNodeWithContentDescription("Retour").performClick()
        assertEquals(listOf("account:b", "back"), actions.opened)
        assertEquals(0, compose.onAllNodesWithText("Ajouter un compte").fetchSemanticsNodes().size)
        compose.onNodeWithText("mail.exemple.ch · 2 comptes").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `the conversation switch is off by default and turns grouping on`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions, tasksOn = false) } }
        compose.onNodeWithTag("groupConversationsRow").performScrollTo().assertIsOff().performClick()
        assertEquals(listOf<Any>("group:true"), actions.opened)
    }

    @Test
    fun `Tâches is a row of Courrier only while tasks are on`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions, tasksOn = false) } }
        assertEquals(0, compose.onAllNodesWithText("Tâches").fetchSemanticsNodes().size)
    }

    @Test
    fun `the Tâches row opens the tasks`() {
        val actions = Recorder()
        compose.setContent { PlimailTheme { SettingsScreen(state, actions, tasksOn = true) } }
        compose.onNodeWithText("Tâches").performScrollTo().performClick()
        assertEquals(listOf<Any>(SettingsEntry.Tasks), actions.opened)
    }
}
