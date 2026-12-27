package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/** JVM screenshots of the bot channel, light and dark: the list row, the thread with a bot's card, the completion, the question. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatBotsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { content() } } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_bots_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_bots_${name}_dark.png")
    }

    private val now = Instant.now().toString()
    private val channel = "ch-bots"
    private val dj = ChatBot(
        "bot-1", "DJ", "!",
        listOf(
            ChatBotCommand("play", "Joue un titre", "<lien ou recherche>"),
            ChatBotCommand("pause", "Met en pause"),
            ChatBotCommand("queue", "Affiche la file"),
        ),
        online = true,
    )

    private fun conv(id: String, name: String, unread: Int = 0, bots: Boolean = false, mentioned: Boolean = false) =
        ChatConversation(id, "team", name, unread = unread, mentioned = mentioned, lastMessageAt = now, bots = bots)

    private val list = ChatListUiState(
        loading = false,
        org = ChatOrg("o1", "Atelier Lac"),
        unreadTotal = 3,
        rows = listOf(
            ConversationRow(conv("t1", "général", unread = 3), "Omar : On déjeune à midi ?"),
            // The bot channel is quiet: five messages, no count.
            ConversationRow(conv(channel, "bots", unread = 5, bots = true), "DJ : Lecture lancée."),
            ConversationRow(conv("t2", "support"), "Léa : Ticket 4521 clos"),
        ),
    )

    @Test
    fun `the list shows the bot channel quiet, with its own icon and no count`() {
        shot("list") { ChatListScreen(list, object : ChatListActions {}) }
        compose.onNodeWithTag("conversation-$channel").assertExists()
        // The one count is the discussion channel's: the bot channel's five messages show none.
        compose.onNodeWithText("3").assertExists()
        compose.onAllNodesWithText("5").assertCountEquals(0)
    }

    @Test
    fun `a mention in the bot channel shows its count`() {
        val mention = list.copy(rows = list.rows.map { if (it.conversation.id == channel) it.copy(conversation = it.conversation.copy(unread = 1, mentioned = true)) else it })
        shot("list_mention") { ChatListScreen(mention, object : ChatListActions {}) }
        compose.onNodeWithText("1").assertExists()
    }

    private fun msg(id: Long, who: String?, name: String, text: String, minutesAgo: Long, botId: String? = null, card: ChatCard? = null) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = channel, authorId = who, authorName = name, text = text, card = card, botId = botId,
        createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(),
    )

    private val thread = ChatThreadUiState(
        conversationId = channel,
        title = "bots",
        myId = ME,
        loading = false,
        botChannelId = channel,
        bots = listOf(dj),
        messages = listOf(
            msg(1, LEA, "Léa Martin", "!play https://example.org/aria", 9),
            msg(
                2, null, "DJ", "Lecture lancée.", 9, botId = "bot-1",
                card = ChatCard(
                    "En lecture", "ok",
                    listOf(ChatCardField("Titre", "Aria - Lac"), ChatCardField("Page", "https://example.org/aria"), ChatCardField("Durée", "3:12")),
                ),
            ),
            msg(3, LEA, "Léa Martin", "!queue", 4),
            msg(4, null, "DJ", "File d’attente : 2 titres. Voir https://example.org/queue.", 4, botId = "bot-1"),
        ),
    )

    @Test
    fun `the bot channel shows a bot's messages with the Bot badge and their card`() {
        shot("thread") { ChatThreadScreen(thread, object : ChatThreadActions {}) }
        compose.onNodeWithTag("botBadge-m2").assertExists()
        compose.onNodeWithTag("botBadge-m1").assertDoesNotExist()
    }

    @Test
    fun `typing the prefix lists the commands of the bots`() {
        var chosen: ChatBotSuggestion? = null
        val actions = object : ChatThreadActions {
            override fun chooseSuggestion(suggestion: ChatBotSuggestion) { chosen = suggestion }
        }
        shot("completion") { ChatThreadScreen(thread.copy(draft = "!p"), actions) }
        compose.onNodeWithTag("botSuggestions").assertExists()
        compose.onNodeWithTag("botSuggestion-bot-1-pause").performClick()
        assertEquals("!pause ", chosen?.insertion)
    }

    @Test
    fun `the same prefix typed in another channel lists nothing`() {
        shot("no_completion") { ChatThreadScreen(thread.copy(conversationId = "t1", draft = "!p"), object : ChatThreadActions {}) }
        compose.onNodeWithTag("botSuggestions").assertDoesNotExist()
    }

    @Test
    fun `a command typed elsewhere asks where to send it`() {
        var go = 0
        var here = 0
        var closed = 0
        val actions = object : ChatThreadActions {
            override fun goToBotChannel() { go++ }
            override fun sendHere() { here++ }
            override fun dismissMisplaced() { closed++ }
        }
        val state = thread.copy(
            conversationId = "t1", title = "général", draft = "!play https://example.org/aria",
            misplaced = ChatBotMatch(dj, dj.commands[0]),
        )
        shot("misplaced") { ChatThreadScreen(state, actions) }
        compose.onNodeWithText("Les commandes se tapent dans #bots").assertExists()
        compose.onNodeWithText("Les bots ne lisent que ce salon : ici, personne ne répondra.").assertExists()
        compose.onNodeWithText("Envoyer ici quand même").performClick()
        compose.onNodeWithText("Aller dans #bots").assertExists()
        assertEquals(1, here)
        assertEquals(0, go)
    }

    @Test
    fun `the choice to go to the channel calls its action`() {
        var go = 0
        val actions = object : ChatThreadActions { override fun goToBotChannel() { go++ } }
        val state = thread.copy(conversationId = "t1", draft = "!pause", misplaced = ChatBotMatch(dj, dj.commands[1]))
        compose.setContent { PlimailTheme { ChatThreadScreen(state, actions) } }
        compose.onNodeWithText("Aller dans #bots").performClick()
        assertEquals(1, go)
    }
}
