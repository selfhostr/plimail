package io.selfhostr.plimail.feature.agenda

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate

/** JVM screenshots of the event colour: the swatches of the editor, and an event drawn in its own colour. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class EventColorScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val base = EventColorFixtures.state()
    private val start = LocalDate.of(2026, 12, 3).atTime(11, 0)

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_dark.png")
    }

    private fun editor(color: String?, calendarId: String = "c-home") =
        EditorState(calendarId = calendarId, title = "Revue", start = start, end = start.plusHours(1), color = color)

    @Test
    fun editorCalendarColor() = shot("editor_color_calendar") { AgendaScreen(base.copy(editor = editor(null)), object : AgendaActions {}) }

    @Test
    fun editorOwnColor() = shot("editor_color_own") { AgendaScreen(base.copy(editor = editor("#a36bff")), object : AgendaActions {}) }

    @Test
    fun editorRefused() = shot("editor_color_refused") {
        AgendaScreen(base.copy(editor = editor("#ef5b5b", "c-work").copy(error = AgendaError.ColorUnavailable)), object : AgendaActions {})
    }

    @Test
    fun dayWithColors() = shot("day_event_colors") { AgendaScreen(base, object : AgendaActions {}) }

    @Test
    fun detailWithColor() = shot("detail_event_color") { AgendaScreen(base.copy(detail = EventColorFixtures.event("e-sport")), object : AgendaActions {}) }

    @Test
    fun swatchesAreRadiosThatPick() {
        var state by mutableStateOf(base.copy(editor = editor(null)))
        val actions = object : AgendaActions {
            override fun updateEditor(change: (EditorState) -> EditorState) {
                state = state.copy(editor = change(state.editor!!))
            }
        }
        compose.setContent { PlimailTheme { AgendaScreen(state, actions) } }
        compose.onNodeWithContentDescription("Couleur de l'agenda").assertIsSelected().assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        // Maison is green: its own colour is the first swatch, not offered twice.
        compose.onNodeWithContentDescription("Vert").assertDoesNotExist()
        compose.onNodeWithContentDescription("Violet").assertIsNotSelected().performClick()
        compose.runOnIdle { assertEquals("#a36bff", state.editor!!.color) }
        compose.onNodeWithContentDescription("Violet").assertIsSelected()
        compose.onNodeWithContentDescription("Couleur de l'agenda").performClick()
        compose.runOnIdle { assertEquals(null, state.editor!!.color) }
    }
}
