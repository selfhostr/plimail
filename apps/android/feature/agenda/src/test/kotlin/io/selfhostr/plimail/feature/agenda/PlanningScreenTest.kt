package io.selfhostr.plimail.feature.agenda

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToKey
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The planning view (week bars, solid cards): what it shows and reads, and its screenshots light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class PlanningScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val state = Fixtures.state().copy(view = AgendaView.List, gridView = AgendaView.Day)

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_dark.png")
    }

    @Test
    fun planning() = shot("planning") { AgendaScreen(state, object : AgendaActions {}) }

    @Test
    fun planningLargeFont() = shot("planning_large_font") { AtFontScale { AgendaScreen(state, object : AgendaActions {}) } }

    @Test
    fun `the week card, today's pill, the now line and the free days`() {
        compose.setContent { PlimailTheme { AgendaScreen(state, object : AgendaActions {}) } }
        compose.onNodeWithText("30 nov. – 6 déc.").assertIsDisplayed()
        compose.onNodeWithText("Jeudi 3").assertIsDisplayed()
        assertEquals(true, compose.onAllNodesWithText("Aujourd'hui").fetchSemanticsNodes().isNotEmpty())
        compose.onNodeWithContentDescription("Maintenant").assertIsDisplayed()
        assertEquals(2, compose.onAllNodesWithText("3 jours libres").fetchSemanticsNodes().size)
        assertEquals(true, compose.onAllNodesWithTag("planningBar").fetchSemanticsNodes().size >= 7)
        compose.onNodeWithTag("event-e-jeudi").assertIsDisplayed()
        compose.assertAccessible()
    }

    @Test
    fun `what a write left to say names its event and goes when it is closed`() {
        var notices by mutableStateOf(listOf(AgendaNotice(AgendaNotice.Kind.GuestsUntold, "Point projet"), AgendaNotice(AgendaNotice.Kind.SaveFailed, "")))
        compose.setContent {
            PlimailTheme {
                AgendaScreen(state.copy(notices = notices), object : AgendaActions { override fun dismissNotice(notice: AgendaNotice) { notices = notices - notice } })
            }
        }
        compose.onNodeWithText("« Point projet »", substring = true).assertIsDisplayed()
        compose.onNodeWithText("(Sans titre)", substring = true).assertIsDisplayed()
        compose.onAllNodesWithContentDescription("Fermer")[0].performClick()
        assertEquals(listOf(AgendaNotice.Kind.SaveFailed), notices.map { it.kind })
    }

    @Test
    fun `an event that is in no calendar is said, after the reason of the refusal`() {
        val texts = mutableListOf<String?>()
        val e = EditorState(calendarId = "c-home", start = java.time.LocalDateTime.of(2026, 12, 3, 9, 0), end = java.time.LocalDateTime.of(2026, 12, 3, 10, 0))
        compose.setContent {
            texts += editorErrorText(e)
            texts += editorErrorText(e.copy(error = AgendaError.ColorUnavailable, removed = Removed.NotMade))
            texts += editorErrorText(e.copy(error = AgendaError.EventNoAnswer, removed = Removed.Unsure))
            texts += noticeText(AgendaNotice(AgendaNotice.Kind.Removed, "Point projet"))
        }
        compose.waitForIdle()
        val removed = "L'événement a été retiré de son premier agenda"
        assertEquals(null, texts[0])
        assertEquals(true, removed in texts[1]!! && !texts[1]!!.startsWith(removed))
        assertEquals(true, texts[2]!!.startsWith(removed))
        assertEquals(true, texts[3]!!.startsWith("L'événement « Point projet » a été retiré"))
    }

    @Test
    fun `a tap on a card opens the event`() {
        var opened: Occurrence? = null
        compose.setContent {
            PlimailTheme {
                AgendaScreen(state, object : AgendaActions { override fun open(event: Occurrence) { opened = event } })
            }
        }
        compose.onNodeWithTag("event-e-sport").performClick()
        assertEquals("e-sport", opened?.id)
    }

    @Test
    @Config(qualifiers = "fr-rFR-w390dp-h520dp-xxhdpi")
    fun `a tap on a bar scrolls to its day`() {
        compose.setContent { PlimailTheme { AgendaScreen(state, object : AgendaActions {}) } }
        compose.onNodeWithTag("agendaPlanning").performScrollToKey("week-2026-12-07")
        val before = compose.onNodeWithText("Jeudi 10").getUnclippedBoundsInRoot().top
        compose.onNodeWithContentDescription("jeudi 10 décembre").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Jeudi 10").assertIsDisplayed()
        assertEquals(true, compose.onNodeWithText("Jeudi 10").getUnclippedBoundsInRoot().top < before)
    }
}
