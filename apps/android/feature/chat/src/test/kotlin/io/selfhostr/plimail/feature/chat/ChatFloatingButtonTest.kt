package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ShellChrome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * « Nouveau message » of Messagerie is the floating button of Courrier and Agenda: a « + » at the bottom right that never
 * changes (a screen reader hears its label), opening the creation menu, and never over the last row.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatFloatingButtonTest {
    @get:Rule
    val compose = createComposeRule()

    private val now = Instant.now().toString()
    private val many = ChatListUiState(
        loading = false,
        org = ChatOrg("o1", "Atelier Lac"),
        rows = (1..30).map { ConversationRow(ChatConversation("t$it", "team", "équipe $it", null, 0, lastMessageAt = now), "Léa : message $it") },
    )

    private fun show(state: ChatListUiState = many, chrome: ShellChrome = ShellChrome(), actions: ChatListActions = object : ChatListActions {}) {
        compose.setContent { PlimailTheme { androidx.compose.runtime.CompositionLocalProvider(LocalShellChrome provides chrome) { ChatListScreen(state, actions) } } }
        compose.mainClock.advanceTimeBy(500)
    }

    @Test
    fun theButtonIsASmallSquareAtTheBottomRight() {
        show()
        compose.onNodeWithTag("newChatButton").assertIsDisplayed()
        compose.onNodeWithText("Nouveau message").assertDoesNotExist()
        val button = compose.onNodeWithTag("newChatButton").getBoundsInRoot()
        val tabs = compose.onNodeWithTag("tab-chat").getBoundsInRoot()
        val root = compose.onRoot().getBoundsInRoot()
        assertTrue("bottom right: ${button.right} of ${root.right}", button.right > root.right - 24.dp)
        assertTrue("above the bar", button.bottom <= tabs.top)
        // Same height as Courrier's and Agenda's.
        assertEquals(56f, (button.bottom - button.top).value, 0.5f)
        assertEquals(56f, (button.right - button.left).value, 0.5f)
    }

    @Test
    fun readingDownChangesNothingAndTalkBackHearsTheLabel() {
        val chrome = ShellChrome()
        show(chrome = chrome)
        val before = compose.onNodeWithTag("newChatButton").getBoundsInRoot()
        chrome.scrolledDown = true
        compose.mainClock.advanceTimeBy(500)
        val after = compose.onNodeWithTag("newChatButton").getBoundsInRoot()
        assertEquals(before.left, after.left)
        assertEquals(before.right, after.right)
        compose.onNode(hasContentDescription("Nouveau message") and hasTestTag("newChatButton")).assertIsDisplayed()
    }

    @Test
    fun theButtonOpensTheCreationMenuWithTheGroup() {
        var group = 0
        var message = 0
        show(actions = object : ChatListActions {
            override fun newGroup() { group++ }
            override fun newMessage() { message++ }
        })
        compose.onNodeWithTag("newChatButton").performClick()
        compose.onNodeWithText("Nouveau groupe").performClick()
        assertEquals(1, group)
        assertEquals(0, message)
    }

    @Test
    fun theHeaderHasNoCreationButtonAnyMore() {
        show()
        assertEquals(1, compose.onAllNodes(hasTestTag("newChatButton")).fetchSemanticsNodes().size)
        compose.onNodeWithContentDescription("Écrire").assertDoesNotExist()
    }

    @Test
    fun noButtonWithoutAnOrganisation() {
        show(ChatListUiState(loading = false, noOrg = true))
        compose.onNodeWithTag("newChatButton").assertDoesNotExist()
    }

    @Test
    fun theLastRowRestsAboveTheButton() {
        show()
        compose.onNode(hasScrollAction()).performScrollToNode(hasTestTag("conversation-t30"))
        compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
        compose.mainClock.advanceTimeBy(500)
        val row = compose.onNodeWithTag("conversation-t30").getBoundsInRoot()
        val button = compose.onNodeWithTag("newChatButton").getBoundsInRoot()
        assertTrue("last row ${row.bottom} under the button ${button.top}", row.bottom <= button.top)
    }

}
