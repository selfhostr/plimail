package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextLayoutResult
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.ui.ToastAction
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A toast told late, at the largest text. Native graphics: the others measure a letter as one pixel. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-w390dp-h844dp-xxhdpi")
class ToastLargeTextTest {
    @get:Rule
    val compose = createComposeRule()

    private fun lines(tag: String): TextLayoutResult = mutableListOf<TextLayoutResult>().also {
        compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(it)
    }.single()

    private fun place(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    @Test
    fun `the outcome is whole, only the subject is cut, and the button is under them`() {
        val undo = UndoCenter(CoroutineScope(Dispatchers.Unconfined), windowMs = 6_000)
        undo.tellLater(
            ToastText(R.string.mail_error_changed, subject = "Un objet bien trop long pour tenir sur la ligne du toast"),
            action = ToastAction(R.string.mail_cancel) {},
        )
        compose.mainClock.autoAdvance = false
        compose.setContent { PlimailTheme { AtFontScale { Box(Modifier.fillMaxSize()) { ActionToastHost(undo) } } } }
        compose.mainClock.advanceTimeBy(500)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/toast_late_large.png")
        val said = lines("toastText")
        val last = said.lineCount - 1
        assertTrue("${said.lineCount} lines", said.lineCount in 3..7)
        assertTrue("the last line runs out", said.getLineRight(last) <= said.size.width + 1f)
        assertTrue(place("toastText").bottom <= place("toastAbout").top)
        assertTrue(place("toastAbout").bottom <= place("toastAction").top)
    }
}
