package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/** JVM screenshots of Messagerie, light and dark, and the empty states read at the largest font. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ChatScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_${name}_dark.png")
    }

    private val lea = ChatMember(LEA, "lea", "Léa Martin", online = true)
    private val omar = ChatMember(OMAR, "omar", "Omar Benali")
    private val now = Instant.now().toString()

    private fun conv(id: String, kind: String, name: String, unread: Int = 0, peer: ChatMember? = null) =
        ChatConversation(id, kind, name, peer, unread, lastMessageAt = now)

    private val list = ChatListUiState(
        loading = false,
        org = ChatOrg("o1", "Atelier Lac"),
        rows = listOf(
            ConversationRow(conv("t1", "team", "général", unread = 3), "Omar : On déjeune à midi ?"),
            ConversationRow(conv("t2", "team", "support"), "Léa : Ticket 4521 clos"),
            ConversationRow(conv("d1", "direct", "Léa Martin", unread = 1, peer = lea), "Tu as vu le devis ?"),
            ConversationRow(conv("d2", "direct", "Omar Benali", peer = omar), "Vous : Merci, c’est noté"),
        ),
    )

    @Test
    fun list() = shot("list") { ChatListScreen(list, object : ChatListActions {}) }

    @Test
    fun noOrganisation() = shot("no_org") { ChatListScreen(ChatListUiState(loading = false, noOrg = true), object : ChatListActions {}) }

    @Test
    fun emptyList() = shot("empty") { ChatListScreen(ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac")), object : ChatListActions {}) }

    private fun msg(id: Long, who: ChatMember?, text: String, minutesAgo: Long) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = "t1", authorId = who?.id ?: ME, authorName = who?.label ?: "Noé",
        text = text, createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(),
    )

    private val thread = ChatThreadUiState(
        title = "général",
        myId = ME,
        loading = false,
        messages = listOf(
            msg(1, omar, "Bonjour à tous", 50),
            msg(2, omar, "Le serveur de test est de nouveau disponible.", 49),
            msg(3, lea, "Merci Omar !", 40),
            msg(4, null, "Je relance la recette cet après-midi.", 20),
            msg(5, null, "Quelqu’un a le lien du ticket ?", 19),
            msg(6, lea, "Oui, je te l’envoie.", 3),
        ),
    )

    @Test
    fun thread() = shot("thread") { ChatThreadScreen(thread, object : ChatThreadActions {}) }

    @Test
    fun threadDraft() = shot("thread_draft") { ChatThreadScreen(thread.copy(draft = "Merci, je regarde ça"), object : ChatThreadActions {}) }

    @Test
    fun newDirect() = shot("new") {
        NewDirectScreen(NewDirectUiState(people = listOf(lea, omar), loading = false), object : NewDirectActions {})
    }

    @Test
    fun `the states with nothing to list are readable at the largest font`() {
        compose.setContent {
            PlimailTheme { AtFontScale { ChatListScreen(ChatListUiState(loading = false, noOrg = true), object : ChatListActions {}) } }
        }
        compose.onNodeWithText("Pas encore d’organisation").assertIsDisplayed()
        compose.assertAccessible()
    }
}
