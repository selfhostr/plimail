package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The firm tap of a selection: once when it starts, as iOS does, never while it grows or on a screen opened selecting. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SelectionFeedbackTest {
    @get:Rule
    val compose = createComposeRule()

    private val taps = mutableListOf<HapticFeedbackType>()
    private val haptics = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            taps += hapticFeedbackType
        }
    }

    @Test
    fun tapsOnceWhenTheSelectionStarts() {
        var selecting by mutableStateOf(false)
        compose.setContent { CompositionLocalProvider(LocalHapticFeedback provides haptics) { SelectionStartFeedback(selecting) } }
        compose.waitForIdle()
        assertEquals(emptyList<HapticFeedbackType>(), taps)

        selecting = true
        compose.waitForIdle()
        assertEquals(listOf(HapticFeedbackType.LongPress), taps)

        selecting = false
        compose.waitForIdle()
        selecting = true
        compose.waitForIdle()
        assertEquals(listOf(HapticFeedbackType.LongPress, HapticFeedbackType.LongPress), taps)
    }

    @Test
    fun noTapOnAScreenThatOpensSelecting() {
        compose.setContent { CompositionLocalProvider(LocalHapticFeedback provides haptics) { SelectionStartFeedback(true) } }
        compose.waitForIdle()
        assertEquals(emptyList<HapticFeedbackType>(), taps)
    }
}
