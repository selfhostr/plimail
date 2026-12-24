package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.getValue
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
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** New mails above the first row the list knew: shown at the top, or announced when the list is read lower. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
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
        assertEquals(0, a.observe(listOf("c", "b", "a")))
        assertEquals(0, a.observe(listOf("c", "b", "a")))
        assertEquals(2, a.observe(listOf("e", "d", "c", "b", "a")))
        // The same list again, and a row taken away then given back (an undone archive): nothing new.
        assertEquals(0, a.observe(listOf("e", "d", "c", "b", "a")))
        assertEquals(0, a.observe(listOf("e", "d", "b", "a")))
        assertEquals(0, a.observe(listOf("e", "d", "c", "b", "a")))
        // Mails of an account just added, mixed in by date: the ones above the first known row count.
        assertEquals(2, a.observe(listOf("g", "f", "e", "x", "d", "c", "b", "a")))
    }

    @Test
    fun aListThatSharesNothingIsNotAnArrival() {
        val a = Arrivals()
        a.observe(listOf("c", "b", "a"))
        assertEquals(0, a.observe(listOf("z", "y")))
    }

    @Test
    fun theActionFollowsWhereTheListWas() {
        assertEquals(ArrivalAction.None, arrivalAction(0, atTop = true))
        assertEquals(ArrivalAction.ScrollToTop, arrivalAction(3, atTop = true))
        assertEquals(ArrivalAction.Announce, arrivalAction(3, atTop = false))
    }

    @Test
    fun atTheTopTheListStaysAtTheTopAndShowsTheNewMails() {
        var state by mutableStateOf(InboxUiState(rows = rows(*old), endReached = true))
        compose.setContent { PlimailTheme { InboxScreen(state, object : InboxActions {}) } }
        compose.onNodeWithText("Sujet m10").assertIsDisplayed()
        state = state.copy(rows = rows(12, 11, *old))
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m12").assertIsDisplayed()
        compose.onNodeWithTag("newMail").assertDoesNotExist()
    }

    @Test
    fun readLowerNothingMovesAndAPillSaysThereAreNewOnes() {
        val many = (40 downTo 1).toList().toIntArray()
        var state by mutableStateOf(InboxUiState(rows = rows(*many), endReached = true))
        compose.setContent { PlimailTheme { InboxScreen(state, object : InboxActions {}) } }
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        compose.waitForIdle()
        state = state.copy(rows = rows(42, 41, *many))
        compose.waitForIdle()
        compose.onNodeWithTag("newMail").assertIsDisplayed()
        compose.onNodeWithText("2 nouveaux messages").assertIsDisplayed()
        // What was being read has not moved (row 20 of the old list, the 21st from the top).
        compose.onNodeWithText("Sujet m20").assertIsDisplayed()
        compose.onNodeWithTag("newMail").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Sujet m42").assertIsDisplayed()
        compose.onNodeWithTag("newMail").assertDoesNotExist()
    }

    @Test
    fun anotherMailboxIsNotAnArrival() {
        val many = (40 downTo 1).toList().toIntArray()
        var state by mutableStateOf(InboxUiState(rows = rows(*many), endReached = true))
        compose.setContent { PlimailTheme { InboxScreen(state, object : InboxActions {}) } }
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        compose.waitForIdle()
        state = state.copy(title = InboxTitle.Account("Pro"), selectedAccount = "acc", rows = rows(99, 98, 40, 39))
        compose.waitForIdle()
        compose.onNodeWithTag("newMail").assertDoesNotExist()
    }
}
