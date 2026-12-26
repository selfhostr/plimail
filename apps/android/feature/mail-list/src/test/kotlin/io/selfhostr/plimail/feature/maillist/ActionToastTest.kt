package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.ToastSpace
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.ui.ToastAction
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The app's toast over the list: where it sits, the floating button stepping aside, swipe down and « Annuler ». */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ActionToastTest {
    @get:Rule
    val compose = createComposeRule()

    private val undo = UndoCenter(CoroutineScope(Dispatchers.Unconfined), windowMs = 6_000)
    private val composeLabel = "Nouveau message"

    private val chrome = ShellChrome()

    /** [folded]: the list read downward, the bar gone (set once the list has said it is at the top). */
    private fun show(folded: Boolean = false) {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            PlimailTheme {
                CompositionLocalProvider(LocalShellChrome provides chrome, LocalToastSpace provides remember { ToastSpace() }) {
                    Box(Modifier.fillMaxSize()) {
                        InboxScreen(InboxUiState(endReached = true, title = InboxTitle.Unified), object : InboxActions {})
                        ActionToastHost(undo)
                    }
                }
            }
        }
        compose.mainClock.advanceTimeBy(500)
        if (folded) {
            chrome.scrolledDown = true
            compose.mainClock.advanceTimeBy(500)
        }
    }

    @Test
    fun theToastSitsAboveTheBarInTheFloatingButtonsPlace() {
        show()
        compose.onNodeWithContentDescription(composeLabel).assertIsDisplayed()
        undo.offer(ToastText(R.string.mail_done_trashed_one)) {}
        compose.mainClock.advanceTimeBy(500)
        val toast = compose.onNodeWithTag("toast").getBoundsInRoot()
        val bar = compose.onNodeWithTag("tab-mail").getBoundsInRoot()
        // Above the bar, never over it, with the floating button's 16 dp margin.
        assertTrue("toast ${toast.bottom} over the bar ${bar.top}", toast.bottom <= bar.top - 8.dp)
        // The floating button stepped aside: nothing left for a tap or a screen reader.
        compose.onNodeWithContentDescription(composeLabel).assertDoesNotExist()
    }

    @Test
    fun theFloatingButtonComesBackWhenTheToastGoes() {
        show()
        undo.inform(ToastText(R.string.mail_error_no_trash))
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithContentDescription(composeLabel).assertDoesNotExist()
        compose.mainClock.advanceTimeBy(UndoCenter.INFO_MS + 1_000)
        assertNull(undo.toast.value)
        compose.onNodeWithContentDescription(composeLabel).assertIsDisplayed()
    }

    @Test
    fun withTheBarFoldedTheToastSitsAtTheBottom() {
        show(folded = true)
        undo.offer(ToastText(R.string.mail_done_trashed_one)) {}
        compose.mainClock.advanceTimeBy(500)
        val toast = compose.onNodeWithTag("toast").getBoundsInRoot()
        compose.onNodeWithTag("tab-mail").assertDoesNotExist()
        val root = compose.onRoot().getBoundsInRoot()
        assertTrue("toast bottom ${toast.bottom}", toast.bottom > root.bottom - 40.dp)
    }

    @Test
    fun aSwipeDownSendsTheToastAwayAndTheHeldActionGoesNow() {
        show()
        var committed = 0
        undo.hold(ToastText(R.string.mail_done_trashed_one), listOf("m1")) { committed++ }
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithTag("toast").performTouchInput { swipeDown(startY = top + 4f, endY = top + 400f) }
        compose.mainClock.advanceTimeBy(500)
        assertNull(undo.toast.value)
        assertEquals(1, committed)
        assertTrue(undo.hidden.value.isEmpty())
    }

    @Test
    fun aShortDragBringsTheToastBack() {
        show()
        undo.offer(ToastText(R.string.mail_done_trashed_one)) {}
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithTag("toast").performTouchInput {
            down(center)
            moveBy(Offset(0f, 12f))
            up()
        }
        compose.mainClock.advanceTimeBy(500)
        assertTrue(undo.toast.value != null)
    }

    @Test
    fun annulerStillTakesTheActionBack() {
        show()
        var reverted = 0
        var committed = 0
        undo.hold(ToastText(R.string.mail_done_trashed_one), listOf("m1"), revert = { reverted++ }) { committed++ }
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithTag("toastUndo").performClick()
        compose.mainClock.advanceTimeBy(500)
        assertNull(undo.toast.value)
        assertEquals(1, reverted)
        assertEquals(0, committed)
        assertTrue(undo.hidden.value.isEmpty())
    }

    @Test
    fun atTheLargestTextTheOutcomeIsWholeAndOnlyTheSubjectIsCut() {
        compose.mainClock.autoAdvance = false
        undo.tellLater(
            ToastText(R.string.mail_error_changed, subject = "Un objet bien trop long pour tenir sur la ligne du toast"),
            action = ToastAction(R.string.mail_cancel) {},
        )
        compose.setContent { PlimailTheme { AtFontScale { Box(Modifier.fillMaxSize()) { ActionToastHost(undo) } } } }
        compose.mainClock.advanceTimeBy(500)
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNodeWithTag("toastText", useUnmergedTree = true).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action!!(layouts)
        val l = layouts.single()
        assertTrue("${l.lineCount} lines, ${l.size} for ${l.multiParagraph.width} x ${l.multiParagraph.height}", l.lineCount < 8 && !l.didOverflowHeight)
        val said = compose.onNodeWithTag("toastText", useUnmergedTree = true).getBoundsInRoot()
        assertTrue(said.bottom <= compose.onNodeWithTag("toastAbout", useUnmergedTree = true).getBoundsInRoot().top)
        assertTrue(said.bottom <= compose.onNodeWithTag("toastAction", useUnmergedTree = true).getBoundsInRoot().top)
    }
}
