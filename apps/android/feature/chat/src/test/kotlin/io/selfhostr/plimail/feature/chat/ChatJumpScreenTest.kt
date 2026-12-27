package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * A tap on the quote of a reply far up: the page around the original replaces the thread (newest message changes), and
 * the list must end on the original, not at the bottom of the new page nor after a read of newer messages.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatJumpScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val start = Instant.parse("2026-12-23T08:00:00Z")

    private fun line(n: Int, reply: Int? = null) = ChatMessage(
        id = "m$n", seq = n.toString(), conversationId = TEAM, authorId = if (n % 2 == 0) LEA else OMAR, authorName = if (n % 2 == 0) "Léa" else "Omar",
        text = "Ligne %03d".format(n), createdAt = start.plusSeconds(n * 600L).toString(),
        replyField = reply?.let { ReplyField.To(ChatReplyTo("m$it", it.toString(), LEA, "Léa", excerpt = "Ligne %03d".format(it))) } ?: ReplyField.None,
    )

    private val all = (1..140).map { line(it, reply = if (it == 140) 2 else null) }

    @Test
    fun `a jump to an original far up lands on it, and nothing reads newer messages meanwhile`() {
        var state by mutableStateOf(ChatThreadUiState(conversationId = TEAM, myId = ME, loading = false, messages = all.takeLast(40), hasMore = true))
        var newer = 0
        var older = 0
        val actions = object : ChatThreadActions {
            override fun openOriginal(seq: String) {
                // What the view model does: the page around the original replaces the thread, detached from the newest.
                val n = seq.toInt()
                state = state.copy(messages = all.filter { it.order in (n - 1)..(n + 24) }, detached = true, hasMore = n > 1, focusSeq = seq)
            }

            override fun focusHandled() {
                state = state.copy(focusSeq = null)
            }

            override fun loadNewer() {
                newer++
            }

            override fun loadOlder() {
                older++
            }
        }
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { ChatThreadScreen(state, actions) } }
        }
        compose.onNodeWithTag("replyQuote").performClick()
        compose.mainClock.advanceTimeBy(3_000)
        compose.waitForIdle()
        assertNull("the jump has landed", state.focusSeq)
        compose.waitForIdle()
        compose.onNodeWithText("Ligne 002").assertIsDisplayed()
        assertEquals("the jump landed before anything read newer messages", 0, newer)
    }

    @Test
    fun `a new message follows the newest at the bottom, not while a page around an old message is shown`() {
        var state by mutableStateOf(ChatThreadUiState(conversationId = TEAM, myId = ME, loading = false, messages = all.take(100).takeLast(40)))
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { ChatThreadScreen(state, object : ChatThreadActions {}) } }
        }
        compose.onNodeWithText("Ligne 100").assertIsDisplayed()
        state = state.copy(messages = all.take(101).takeLast(40))
        compose.waitForIdle()
        compose.onNodeWithText("Ligne 101").assertIsDisplayed()
        assertNull(state.focusSeq)
    }
}
