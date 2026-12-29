package io.selfhostr.plimail.feature.chat

import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.DecorationBook
import io.selfhostr.plimail.core.designsystem.DecorationEntry
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.designsystem.LocalDecorationHost
import io.selfhostr.plimail.core.designsystem.MessagerieDecorations
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The rows of Messagerie: their order, their menu, the search, and the decoration that moves no head. */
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

    /** The images are in memory: nothing is read, so what shows is there from the first drawing. */
    private class Kept : DecorationSource {
        private val ring = Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888).asImageBitmap()
        override val book: StateFlow<DecorationBook> = MutableStateFlow(DecorationBook.of("v1", listOf(DecorationEntry(LEA, "cyber"))))
        override fun imageNow(id: String, big: Boolean, version: String): ImageBitmap = ring
        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? = awaitCancellation()
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    private fun show(actions: ChatListActions = object : ChatListActions {}) = compose.setContent {
        PlimailTheme { CompositionLocalProvider(LocalDecorationHost provides Kept()) { MessagerieDecorations { ChatListScreen(state, actions) } } }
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
    fun `a decoration is there at once, moves no head and stays between the edge and the name`() {
        show()
        fun head(row: String) = compose.onNode(hasTestTag("avatarHead") and hasAnyAncestor(hasTestTag(row)), useUnmergedTree = true).getBoundsInRoot()
        val worn = head("conversation-d1")
        val plain = head("conversation-d2")
        assertEquals(plain.left, worn.left)
        assertEquals(plain.right, worn.right)
        assertEquals((plain.top - top("conversation-d2")).value, (worn.top - top("conversation-d1")).value, 0.1f)
        val ring = compose.onNodeWithTag("avatarFrame", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals(((worn.left + worn.right) / 2).value, ((ring.left + ring.right) / 2).value, 0.6f)
        // Of the image, « cyber » is drawn on 2.8 x 0.34 of its half width.
        val reach = (ring.right - ring.left) / 2 * 2.80f * 0.34f
        assertTrue((worn.left + worn.right) / 2 - reach >= 0.dp)
        assertTrue((worn.left + worn.right) / 2 + reach <= compose.onNodeWithText("Léa Martin", useUnmergedTree = true).getBoundsInRoot().left + 0.5.dp)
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
