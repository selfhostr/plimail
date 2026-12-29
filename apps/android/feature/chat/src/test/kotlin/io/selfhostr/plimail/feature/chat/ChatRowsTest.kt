package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The rows of Messagerie: their order, their menu, and the search. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatRowsTest {
    @get:Rule
    val compose = createComposeRule()

    private val lea = ChatMember(LEA, "lea", "Léa Martin")
    private val omar = ChatMember(OMAR, "omar", "Omar Benali")
    private val state = ChatListUiState(
        loading = false,
        myId = ME,
        rows = listOf(
            ConversationRow(ChatConversation("t1", "team", "général", unread = 2, createdBy = ME)),
            ConversationRow(ChatConversation("t2", "team", "support")),
            ConversationRow(ChatConversation("b", "team", "bots", bots = true)),
            ConversationRow(ChatConversation("d1", "direct", "Léa Martin", peer = lea)),
            ConversationRow(ChatConversation("d2", "direct", "Omar Benali", peer = omar)),
        ),
        bots = listOf(ChatBot("dj", "DJ", "!")),
    )

    private fun show(actions: ChatListActions = object : ChatListActions {}) = compose.setContent {
        PlimailTheme { ChatListScreen(state, actions) }
    }

    private fun top(tag: String) = compose.onNodeWithTag(tag).getBoundsInRoot().top

    @Test
    fun `people, then channels, then the bots as people`() {
        show()
        val tops = listOf("conversation-d1", "conversation-d2", "conversation-t1", "conversation-t2", "bot-dj").map { top(it) }
        assertEquals(tops.sorted(), tops)
        compose.onNodeWithText("DJ").assertIsDisplayed()
        compose.onNodeWithText("bots").assertDoesNotExist()
    }

    @Test
    fun `a long press marks as read, opens the channel's page and chooses where it notifies`() {
        val asked = mutableListOf<String>()
        show(object : ChatListActions {
            override fun markRead(conversation: ChatConversation) { asked += "read ${conversation.id}" }
            override fun manage(conversation: ChatConversation) { asked += "manage ${conversation.id}" }
            override fun setSettings(conversation: ChatConversation, notifications: String?, hidden: Boolean?) { asked += "$notifications $hidden" }
        })
        fun menu(tag: String) = compose.onNodeWithTag(tag).performTouchInput { longClick() }
        menu("conversation-t1")
        compose.onNodeWithText("Marquer comme lu").performClick()
        menu("conversation-t1")
        compose.onNodeWithText("Gérer").performClick()
        menu("conversation-t1")
        compose.onNodeWithText("Notifications").performClick()
        compose.onNodeWithTag("notify-all").assertIsSelected()
        compose.onNodeWithTag("notify-none").performClick()
        compose.onNodeWithTag("notificationsSheet").assertDoesNotExist()
        assertEquals(listOf("read t1", "manage t1", "none null"), asked)
    }

    @Test
    fun `nothing to read is nothing to mark, and a channel of someone else shows its members`() {
        show()
        compose.onNodeWithTag("conversation-t2").performTouchInput { longClick() }
        compose.onNodeWithText("Marquer comme lu").assertDoesNotExist()
        compose.onNodeWithText("Gérer").assertDoesNotExist()
        compose.onNodeWithText("Membres").assertIsDisplayed()
    }

    @Test
    fun `the search finds a person first, then a channel, and gives the list back`() {
        show()
        compose.onNodeWithTag("searchButton").performClick()
        compose.onNodeWithTag("searchField").performTextInput("om")
        compose.onNodeWithTag("conversation-d2").assertIsDisplayed()
        compose.onNodeWithTag("conversation-t1").assertDoesNotExist()
        compose.onNodeWithTag("newChatButton").assertDoesNotExist()
        compose.onNodeWithTag("searchField").performTextInput("zz")
        compose.onAllNodesWithText("Aucun résultat.").assertCountEquals(1)
        compose.onNodeWithTag("searchCancelButton").performClick()
        compose.onNodeWithTag("conversation-t1").assertIsDisplayed()
    }
}
