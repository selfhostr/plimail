package io.selfhostr.plimail.feature.maillist

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Contacts left the bottom bar: Courrier opens them from the icon at the end of its search capsule. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ContactsIconTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `the icon at the top of Courrier opens the contacts`() {
        val tabs = mutableListOf<MainTab>()
        compose.setContent { PlimailTheme { InboxScreen(InboxUiState(endReached = true), object : InboxActions {}, onTab = { tabs += it }) } }
        compose.onNodeWithContentDescription("Contacts").performClick()
        assertEquals(listOf(MainTab.Contacts), tabs)
    }

    @Test
    fun `the bottom bar has Messagerie and no Contacts`() {
        compose.setContent { PlimailTheme { InboxScreen(InboxUiState(endReached = true), object : InboxActions {}) } }
        compose.onNodeWithContentDescription("Messagerie").assertExists()
        // « Contacts » is the icon of the top bar alone, not a tab.
        assertTrue(compose.onAllNodesWithContentDescription("Contacts").fetchSemanticsNodes().size == 1)
    }
}
