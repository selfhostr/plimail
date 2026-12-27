package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ToastSpace
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Animations switched off (animator scale 0): the toast still lasts its real time, « Annuler » with it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
@OptIn(androidx.compose.ui.test.ExperimentalTestApi::class)
class ActionToastMotionOffTest {
    private object Off : MotionDurationScale {
        override val scaleFactor = 0f
    }

    @get:Rule
    val compose = createComposeRule(Off)

    private val undo = UndoCenter(CoroutineScope(Dispatchers.Unconfined), windowMs = 6_000)

    private fun show() {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            PlimailTheme {
                CompositionLocalProvider(LocalToastSpace provides remember { ToastSpace() }) {
                    Box(Modifier.fillMaxSize()) { ActionToastHost(undo) }
                }
            }
        }
        compose.mainClock.advanceTimeBy(100)
    }

    @Test
    fun anUndoableToastStaysItsWholeTimeAndUndoWorksUntilTheEnd() {
        show()
        var undone = 0
        undo.offer(ToastText(R.string.mail_done_trashed_one)) { undone++ }
        compose.mainClock.advanceTimeBy(5_500)
        assertNotNull(undo.toast.value)
        compose.onNodeWithTag("toastUndo").performClick()
        assertEquals(1, undone)
        assertNull(undo.toast.value)
    }

    @Test
    fun theToastGoesAtTheEndOfItsTimeNotBefore() {
        show()
        undo.offer(ToastText(R.string.mail_done_trashed_one)) {}
        compose.mainClock.advanceTimeBy(5_900)
        assertNotNull(undo.toast.value)
        compose.mainClock.advanceTimeBy(300)
        assertNull(undo.toast.value)
    }

    @Test
    fun aFailureIsShownItsFullTime() {
        show()
        undo.inform(ToastText(R.string.mail_error_no_trash))
        compose.mainClock.advanceTimeBy(3_500)
        assertNotNull(undo.toast.value)
        compose.mainClock.advanceTimeBy(1_000)
        assertNull(undo.toast.value)
    }

    @Test
    fun theSystemsRecommendedTimeoutLengthensToastAndHeldActionTogether() {
        show()
        undo.timeout = { base, undoable -> if (undoable) base * 2 else base }
        var committed = 0
        undo.hold(ToastText(R.string.mail_done_trashed_one), listOf("m1")) { committed++ }
        compose.mainClock.advanceTimeBy(11_500)
        assertNotNull(undo.toast.value)
        assertEquals(0, committed)
        compose.mainClock.advanceTimeBy(1_000)
        assertNull(undo.toast.value)
        assertEquals(1, committed)
    }
}
