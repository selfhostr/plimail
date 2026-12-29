package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The cards under a message: the three layouts, the tap, and the author's menu that others never get. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w320dp-h640dp-xxhdpi")
class ChatLinkPreviewsScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val opened = mutableListOf<String>()
    private val handler = object : UriHandler {
        override fun openUri(uri: String) { opened += uri }
    }

    private fun message(vararg previews: ChatLinkPreview) =
        ChatMessage("m1", "1", TEAM, ME, "Noé", text = "x", createdAt = "t", previews = previews.toList())

    private val text = ChatLinkPreview("t", "https://e.org/t", "Example", "Text only", "Words", false, null)
    private val large = ChatLinkPreview("l", "https://e.org/l", "Example", "Large", null, false, ChatPreviewImage("/api/p/l", 1200, 630, true))
    private val thumb = ChatLinkPreview("s", "https://e.org/s", "Example", "Thumb", null, false, ChatPreviewImage("/api/p/s", 200, 200, false))
    private val video = ChatLinkPreview("v", "https://e.org/v", "Tube", "Video", null, true, ChatPreviewImage("/api/p/v", 640, 360, true))

    private fun show(message: ChatMessage, myId: String?, actions: ChatThreadActions = object : ChatThreadActions {}, onLongPress: () -> Unit = {}) = compose.setContent {
        PlimailTheme {
            CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia, LocalUriHandler provides handler) {
                LinkPreviewCards(message, myId, actions, onLongPress)
            }
        }
    }

    @Test
    fun everyLayoutShowsAndATapOpensTheLink() {
        show(message(text, large, thumb, video), LEA)
        for (id in listOf("t", "l", "s", "v")) compose.onNodeWithTag("linkPreview-$id").assertIsDisplayed()
        compose.onNodeWithTag("linkPreview-l").performClick()
        compose.onNodeWithTag("linkPreview-v").performClick()
        assertEquals(listOf("https://e.org/l", "https://e.org/v"), opened)
    }

    @Test
    fun theAuthorLongPressesToRemove_othersGetNoMenu() {
        val removed = mutableListOf<String>()
        val actions = object : ChatThreadActions {
            override fun removePreview(messageId: String, previewId: String) { removed += "$messageId/$previewId" }
        }
        show(message(text), ME, actions)
        compose.onNodeWithTag("linkPreview-t").performTouchInput { longClick() }
        compose.onNodeWithText("Retirer l’aperçu").performClick()
        assertEquals(listOf("m1/t"), removed)
    }

    @Test
    fun anotherMemberHasNoRemoveChoice() {
        var pressed = 0
        show(message(text), LEA, onLongPress = { pressed++ })
        compose.onNodeWithTag("linkPreview-t").performTouchInput { longClick() }
        compose.onNodeWithText("Retirer l’aperçu").assertDoesNotExist()
        // The link does not open: the long press is the message's own.
        assertTrue(opened.isEmpty())
        assertEquals(1, pressed)
    }

    @Test
    fun noCardsShowNothing() {
        show(message(), ME)
        compose.onNodeWithTag("linkPreview-t").assertDoesNotExist()
    }
}
