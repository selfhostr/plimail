package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Who one writes to, at the top; and a link with its preview, one block. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatThreadHeaderTest {
    @get:Rule
    val compose = createComposeRule()

    private val lea = ChatMember(LEA, "lea", "Léa Martin", jobTitle = "Architecte")
    private val direct = ChatThreadUiState(
        conversationId = "d1", title = "Léa Martin", myId = ME, loading = false, direct = true, kindResolved = true,
        peerId = LEA, people = mapOf(LEA to lea), presence = mapOf(LEA to ChatStatus.Online),
    )
    private val opened = mutableListOf<String>()

    private fun show(state: ChatThreadUiState, actions: ChatThreadActions = object : ChatThreadActions {}) = compose.setContent {
        PlimailTheme {
            CompositionLocalProvider(
                LocalChatMedia provides ChatScreenshotTest.FakeMedia,
                LocalUriHandler provides object : UriHandler { override fun openUri(uri: String) { opened += uri } },
            ) { ChatThreadScreen(state, actions) }
        }
    }

    @Test
    fun `a tap on the person opens their card`() {
        show(direct)
        compose.onNodeWithTag("threadTitle").performClick()
        compose.onNodeWithTag("personSheet").assertIsDisplayed()
        compose.onNodeWithText("Architecte").assertIsDisplayed()
        compose.onNodeWithText("En ligne").assertIsDisplayed()
    }

    @Test
    fun `a tap on a channel opens its page`() {
        var group = 0
        show(ChatThreadUiState(conversationId = "t1", title = "général", myId = ME, loading = false, kindResolved = true), object : ChatThreadActions { override fun openGroup() { group++ } })
        compose.onNodeWithTag("threadTitle").performClick()
        assertEquals(1, group)
    }

    private fun link(id: String, author: String, text: String) = ChatMessage(
        id, id, "d1", author, "x", text = text, createdAt = "2026-12-29T10:00:00Z",
        previews = listOf(ChatLinkPreview("p$id", "https://example.org/$id", "Example", "Un titre", "Une description", false, null)),
    )

    @Test
    fun `a link and its preview have one width, short or long, received or sent`() {
        show(direct.copy(messages = listOf(link("1", LEA, "https://e.org/"), link("2", ME, "https://e.org/"), link("3", LEA, "Regarde ce lien, je le trouve vraiment utile pour la suite : https://e.org/"))))
        val widths = listOf("1", "2", "3").map { compose.onNodeWithTag("linkPreview-p$it", useUnmergedTree = true).getBoundsInRoot().let { b -> b.right - b.left } }
        assertEquals(1, widths.toSet().size)
        assertEquals(300f, widths.first().value, 0.5f)
    }

    @Test
    fun `a tap on the text of a lone link opens it`() {
        show(direct.copy(messages = listOf(link("1", LEA, "https://e.org/"))))
        compose.onNodeWithText("https://e.org/", useUnmergedTree = true).performClick()
        assertEquals(listOf("https://example.org/1"), opened)
    }
}
