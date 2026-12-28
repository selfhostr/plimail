package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** New mails above the first row the list knew: shown at the top, or announced when the list is read lower. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ArrivalsTest {
    @get:Rule
    val compose = createComposeRule()

    private fun row(id: String) =
        MessageItem(id, null, "Camille", "Sujet $id", "Bonjour", ListTime.Clock("10:42"), true, false, false, false, 1, null)

    private fun rows(vararg ids: Int) = ids.map { row("m$it") }

    private val old = (10 downTo 1).toList().toIntArray()

    @Test
    fun theTrackerCountsWhatIsAboveTheFirstKnownRow() {
        val a = Arrivals()
        assertEquals(Arrived.None, a.observe(listOf("c", "b", "a")))
        assertEquals(Arrived.None, a.observe(listOf("c", "b", "a")))
        assertEquals(Arrived(2), a.observe(listOf("e", "d", "c", "b", "a")))
        // The same list again, and a row taken away then given back (an undone archive): nothing new.
        assertEquals(Arrived.None, a.observe(listOf("e", "d", "c", "b", "a")))
        assertEquals(Arrived.None, a.observe(listOf("e", "d", "b", "a")))
        assertEquals(Arrived.None, a.observe(listOf("e", "d", "c", "b", "a")))
        // Mails of an account just added, mixed in by date: the ones above the first known row count.
        assertEquals(Arrived(2), a.observe(listOf("g", "f", "e", "x", "d", "c", "b", "a")))
    }

    @Test
    fun aPageThatIsEntirelyNewIsAtLeastThatMany() {
        val a = Arrivals()
        a.observe(listOf("c", "b", "a"))
        assertEquals(Arrived(2, more = true), a.observe(listOf("z", "y")))
        assertEquals(Arrived(1) + Arrived(2, more = true), Arrived(3, more = true))
        // An empty read says nothing and forgets nothing.
        assertEquals(Arrived.None, a.observe(emptyList()))
        assertEquals(Arrived.None, a.observe(listOf("z", "y")))
    }

    private fun content(state: () -> InboxUiState, seen: () -> Unit = {}) = @androidx.compose.runtime.Composable {
        PlimailTheme { InboxScreen(state(), object : InboxActions { override fun topSeen() = seen() }) }
    }

    @Test
    fun atTheTopTheListStaysAtTheTopAndShowsTheNewMails() {
        var state by mutableStateOf(InboxUiState(rows = rows(*old), endReached = true))
        var seen = 0
        compose.setContent(content({ state }, { seen++ }))
        compose.onNodeWithText("Sujet m10").assertIsDisplayed()
        state = state.copy(rows = rows(12, 11, *old), newMails = 2)
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m12").assertIsDisplayed()
        assertTrue(seen > 0)
    }

    @Test
    fun atTheTopAMailGivenBackAboveTheFirstRowIsSeenToo() {
        // A refused archive or an undo puts the row back above the first one; nothing is "new".
        var state by mutableStateOf(InboxUiState(rows = rows(*old), endReached = true))
        compose.setContent(content({ state }))
        state = state.copy(rows = rows(11, *old))
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m11").assertIsDisplayed()
        compose.onNodeWithTag("newMail").assertDoesNotExist()
    }

    @Test
    fun readLowerNothingMovesAndAPillSaysThereAreNewOnes() {
        val many = (40 downTo 1).toList().toIntArray()
        var state by mutableStateOf(InboxUiState(rows = rows(*many), endReached = true))
        compose.setContent(content({ state }, { state = state.copy(newMails = 0, newMailsMore = false) }))
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        compose.waitForIdle()
        state = state.copy(rows = rows(42, 41, *many), newMails = 2)
        compose.waitForIdle()
        compose.onNodeWithText("2 nouveaux messages").assertIsDisplayed()
        // What was being read has not moved.
        compose.onNodeWithText("Sujet m20").assertIsDisplayed()
        compose.onNodeWithTag("newMail").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m42").assertIsDisplayed()
        compose.onNodeWithTag("newMail").assertDoesNotExist()
    }

    @Test
    fun aWholePageOfNewMailsSaysAtLeastThatMany() {
        val many = (40 downTo 1).toList().toIntArray()
        var state by mutableStateOf(InboxUiState(rows = rows(*many), endReached = true))
        compose.setContent(content({ state }))
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        compose.waitForIdle()
        state = state.copy(rows = rows(*(140 downTo 101).toList().toIntArray()), newMails = 50, newMailsMore = true)
        compose.waitForIdle()
        compose.onNodeWithText("50 nouveaux messages ou plus").assertIsDisplayed()
    }

    @Test
    fun leavingTheScreenAndComingBackKeepsThePlaceAndTheCount() {
        val many = (40 downTo 1).toList().toIntArray()
        // The state lives outside the composition, as the view model's does.
        var state by mutableStateOf(InboxUiState(rows = rows(*many), endReached = true))
        var shown by mutableStateOf(true)
        compose.setContent {
            val holder = rememberSaveableStateHolder()
            if (shown) holder.SaveableStateProvider("mail") { content({ state })() }
        }
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        compose.waitForIdle()
        shown = false
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m20").assertDoesNotExist()
        state = state.copy(rows = rows(43, 42, 41, *many), newMails = 3)
        shown = true
        compose.waitForIdle()
        compose.onNodeWithText("3 nouveaux messages").assertIsDisplayed()
        compose.onNodeWithText("Sujet m20").assertIsDisplayed()
    }
}
