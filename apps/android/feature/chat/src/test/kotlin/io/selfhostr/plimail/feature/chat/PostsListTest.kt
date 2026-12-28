package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Where the list of a posts channel stands on the real screen: on the newest post, unless an open post has just closed. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class PostsListTest {
    @get:Rule
    val compose = createComposeRule()
    private val restoration = StateRestorationTester(compose)

    private fun post(n: Int): ChatPostSummary {
        val at = "2026-12-0${1 + n / 60}T10:%02d:00Z".format(n % 60)
        return ChatPostSummary(id = "p$n", authorId = LEA, authorName = "Léa", createdAt = at, lastActivityAt = at, heading = "Post $n")
    }

    /** The server's order: the newest first. */
    private fun posts(last: Int) = (last downTo 1).map(::post)

    private var state by mutableStateOf(ChatThreadUiState(title = "annonces", myId = ME, loading = true, postsList = true, visit = 7))

    private fun show() {
        restoration.setContent {
            PlimailTheme { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { ChatThreadScreen(state, object : ChatThreadActions {}) } }
        }
        compose.waitForIdle()
    }

    private fun load(last: Int) {
        state = state.copy(loading = false, postList = posts(last))
        compose.waitForIdle()
    }

    private fun readHigherUp() {
        compose.onNodeWithTag("chatPosts").performScrollToIndex(25)
        compose.waitForIdle()
        assertEquals(1, compose.onAllNodesWithTag("postsNewest").fetchSemanticsNodes().size)
    }

    private fun assertOnNewest(n: Int) {
        compose.onNodeWithTag("post-p$n").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithTag("postsNewest").fetchSemanticsNodes().size)
    }

    @Test
    fun opensOnTheNewest_andFollowsOne() {
        show()
        load(40)
        assertOnNewest(40)
        load(41)
        assertOnNewest(41)
    }

    @Test
    fun severalPostsAtOnce_areFollowedFromTheEnd() {
        show()
        load(40)
        // The app comes back in front after a while: they are all read at once.
        load(52)
        assertOnNewest(52)
    }

    @Test
    fun higherUp_aNewPostMovesNothing() {
        show()
        load(40)
        readHigherUp()
        load(52)
        assertEquals(0, compose.onAllNodesWithTag("post-p52").fetchSemanticsNodes().size)
    }

    @Test
    fun anOpenPostCloses_thePlaceIsFoundAgain() {
        show()
        load(40)
        readHigherUp()
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(1, compose.onAllNodesWithTag("postsNewest").fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithTag("post-p40").fetchSemanticsNodes().size)
    }

    @Test
    fun broughtBackForAnotherVisit_itShowsTheNewest() {
        show()
        load(40)
        readHigherUp()
        // The system ended the app meanwhile: another model, the position saved with the screen.
        state = state.copy(visit = 8)
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertOnNewest(40)
    }

    @Test
    fun enteredAgainFromANotification_orPublished_itShowsTheNewest() {
        show()
        load(40)
        readHigherUp()
        state = state.copy(visit = 8)
        compose.waitForIdle()
        assertOnNewest(40)
    }
}
