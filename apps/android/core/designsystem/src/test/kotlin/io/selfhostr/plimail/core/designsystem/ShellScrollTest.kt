package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.unit.Density
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The fold of the bottom bar, as the iOS `ScrollReporter`: thresholds in dp, at density 1 here. */
class ShellScrollTest {
    private val chrome = ShellChrome()
    private var travel = 2000f
    private var top = false
    private val connection = ShellScrollConnection(chrome, Density(1f), travel = { travel }, atTop = { top })

    /** [dy] > 0: the reader moves down the list (the content goes up under the finger). */
    private fun scroll(dy: Float) {
        connection.onPostScroll(Offset(0f, -dy), Offset.Zero, NestedScrollSource.UserInput)
    }

    @Test
    fun `reading down folds after 24 dp and scrolling back up unfolds`() {
        scroll(10f)
        scroll(10f)
        assertFalse(chrome.scrolledDown)
        scroll(10f)
        assertTrue(chrome.scrolledDown)
        scroll(-20f)
        assertTrue(chrome.scrolledDown)
        scroll(-10f)
        assertFalse(chrome.scrolledDown)
    }

    @Test
    fun `a list barely taller than the screen never folds`() {
        travel = 200f
        repeat(10) { scroll(30f) }
        assertFalse(chrome.scrolledDown)
    }

    @Test
    fun `once folded the bar stays folded until the travel is under 40 dp`() {
        repeat(3) { scroll(30f) }
        assertTrue(chrome.scrolledDown)
        // Hiding the bar shrank the travel, but not under the lower threshold: still folded.
        travel = 100f
        scroll(30f)
        assertTrue(chrome.scrolledDown)
        travel = 30f
        scroll(30f)
        assertFalse(chrome.scrolledDown)
    }

    @Test
    fun `the top of the list unfolds`() {
        repeat(3) { scroll(30f) }
        assertTrue(chrome.scrolledDown)
        top = true
        scroll(1f)
        assertFalse(chrome.scrolledDown)
    }
}
