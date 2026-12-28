package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The line and the pill « Nouveaux messages » on the real list: they come with what arrived during a cut, and go once it is seen. */
@OptIn(ExperimentalTestApi::class)
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class NewMessagesLineTest(animations: Float) {
    /** 0: the phone's animations are off (its settings, or a battery saver), and a scroll lands within the frame it begins in. */
    @get:Rule
    val compose = createComposeRule(object : MotionDurationScale { override val scaleFactor = animations })

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "animations x{0}")
        fun scales() = listOf(1f, 0f)
    }

    private fun message(n: Int, day: Int = 1) =
        ChatMessage("m$n", "$n", TEAM, LEA, "Léa", text = "Message $n", createdAt = "2026-12-0${day}T10:%02d:%02dZ".format(n / 60, n % 60))

    private var state by mutableStateOf(ChatThreadUiState(title = "general", myId = ME, loading = false, messages = (1..120).map { message(it) }))
    private var seen = 0

    private val actions = object : ChatThreadActions {
        override fun newSeen() {
            seen++
            state = state.copy(newFrom = null, newCount = 0)
        }
    }

    private fun show() {
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { ChatThreadScreen(state, actions) } }
        }
        compose.waitForIdle()
    }

    /** Three messages of another day read at once after a cut, as the view model says them. */
    private fun cut() {
        compose.mainClock.autoAdvance = false
        state = state.copy(messages = state.messages + (121..123).map { message(it, day = 2) }, newFrom = "m121", newCount = 3)
        pass(1_000)
    }

    /** Frame by frame, with what the composition asked for in between. */
    private fun pass(ms: Long) = repeat((ms / 16).toInt()) {
        compose.waitForIdle()
        compose.mainClock.advanceTimeByFrame()
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun atTheEnd_theLineGoesAfterAFewSeconds() {
        show()
        cut()
        assertEquals(true, shown("newMessagesLine"))
        compose.onNodeWithText("Message 123").assertIsDisplayed()
        assertEquals(false, shown("newMessagesPill"))
        // Read again meanwhile, as each event of the socket does.
        repeat(6) {
            pass(1_000)
            state = state.copy(typing = emptyList(), messages = state.messages.toList())
        }
        pass(1_000)
        assertEquals(1, seen)
        assertEquals(false, shown("newMessagesLine"))
    }

    @Test
    fun higherUp_thePillStays_andGoesOnceTheReaderIsThere() {
        show()
        compose.onNodeWithTag("chatMessages").performTouchInput { swipeDown() }
        compose.waitForIdle()
        cut()
        pass(10_000)
        assertEquals(0, seen)
        assertEquals(true, shown("newMessagesPill"))
        compose.onNodeWithTag("newMessagesPill").performClick()
        pass(1_500)
        assertEquals(false, shown("newMessagesPill"))
        assertEquals(true, shown("newMessagesLine"))
        pass(5_000)
        assertEquals(1, seen)
        assertEquals(false, shown("newMessagesLine"))
    }
}
