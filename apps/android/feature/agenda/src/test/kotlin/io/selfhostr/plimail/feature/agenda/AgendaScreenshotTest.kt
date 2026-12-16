package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate

/** JVM screenshots of the agenda, light and dark, on the day of the mockup (Agenda.dc.html). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class AgendaScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val actions = object : AgendaActions {}
    private val base = Fixtures.state()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_${name}_dark.png")
    }

    private fun screen(name: String, state: AgendaUiState) = shot(name) { AgendaScreen(state, actions) }

    private val withBell = base.copy(invitations = Fixtures.invitations)

    @Test
    fun day() = screen("day", withBell)

    @Test
    fun threeDays() = screen("three_days", withBell.copy(view = AgendaView.ThreeDays, selected = LocalDate.of(2026, 12, 3)))

    @Test
    fun threeDaysWeekend() = screen("three_days_weekend", withBell.copy(view = AgendaView.ThreeDays, selected = LocalDate.of(2026, 12, 5)))

    @Test
    fun month() = screen("month", withBell.copy(view = AgendaView.Month))

    @Test
    fun year() = screen("year", withBell.copy(view = AgendaView.Year))

    @Test
    fun list() = screen("list", withBell.copy(view = AgendaView.List, gridView = AgendaView.Day, selected = LocalDate.of(2026, 12, 1)))

    @Test
    fun invitations() = shot("invitations") {
        Surface(color = PlimailTheme.colors.surface) {
            Box { InvitationsPanel(withBell.copy(later = setOf("uid-2")), actions) }
        }
    }

    @Test
    fun undoBar() = screen("undo", base.copy(pending = PendingChange.Delete(Fixtures.event("e-sport"), EditScope.All)))

    @Test
    fun noCalendarsIsScrollable() = screen("no_calendars", base.copy(calendars = emptyList(), events = emptyList()))

    @Test
    fun headerButtonsAreReachable() {
        compose.setContent { PlimailTheme { AgendaScreen(withBell, actions) } }
        listOf("2 invitations en attente", "Liste", "Agendas").forEach {
            compose.onNodeWithContentDescription(it).assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp).assertHasClickAction()
        }
        compose.onNodeWithText("Décembre").assertExists()
    }

    @Test
    fun emptyDay() = screen("empty_day", base.copy(selected = LocalDate.of(2026, 12, 5)))

    @Test
    fun eventsOnTheGridOpen() {
        var opened: String? = null
        compose.setContent {
            PlimailTheme {
                AgendaScreen(base, object : AgendaActions {
                    override fun open(event: io.selfhostr.plimail.api.models.Occurrence) {
                        opened = event.id
                    }
                })
            }
        }
        compose.onNodeWithContentDescription("Point hebdo, 09:00 – 09:30").performClick()
        compose.runOnIdle { assertEquals("e-hebdo:2026-12-03T09:00:00", opened) }
    }

    @Test
    fun error() = screen("error", base.copy(events = emptyList(), error = AgendaError.Network))

    @Test
    fun detailInvitation() = screen("detail_invitation", base.copy(detail = Fixtures.event("e-jeudi")))

    @Test
    fun detailOwnEvent() = screen("detail_own", base.copy(detail = Fixtures.event("e-sport")))

    @Test
    fun detailButtonsAreReachable() {
        compose.setContent { PlimailTheme { AgendaScreen(base.copy(detail = Fixtures.event("e-sport")), actions) } }
        listOf("Modifier", "Supprimer").forEach { compose.onNodeWithContentDescription(it).assertHeightIsAtLeast(48.dp).assertHasClickAction() }
    }

    @Test
    fun readOnlyCalendarHidesEditAndDelete() {
        compose.setContent { PlimailTheme { AgendaScreen(base.copy(detail = Fixtures.event("e-jeudi")), actions) } }
        compose.onNodeWithContentDescription("Modifier").assertDoesNotExist()
        compose.onNodeWithContentDescription("Supprimer").assertDoesNotExist()
    }

    @Test
    fun detailSeries() = screen("detail_series", base.copy(detail = Fixtures.event("e-hebdo:2026-12-03T09:00:00")))

    @Test
    fun editorNew() {
        val start = LocalDate.of(2026, 12, 3).atTime(11, 0)
        screen(
            "editor_new",
            base.copy(
                editor = EditorState(
                    calendarId = "c-work",
                    title = "Revue",
                    start = start,
                    end = start.plusHours(1),
                    attendees = listOf("bob@exemple.ch"),
                    reminders = listOf(EventReminder.Before(15)),
                ),
            ),
        )
    }

    @Test
    fun editorAllDay() {
        val start = LocalDate.of(2026, 12, 7).atStartOfDay()
        screen(
            "editor_all_day",
            base.copy(
                editor = EditorState(
                    occurrence = Fixtures.event("e-conge"),
                    calendarId = "c-home",
                    title = "Congé",
                    allDay = true,
                    start = start,
                    end = start.plusDays(1),
                    repeat = Repeat.Yearly,
                    reminders = listOf(EventReminder.Before(1440), EventReminder.Before(10), EventReminder.At("2026-12-06T17:00:00.000Z")),
                    error = AgendaError.Conflict,
                ),
            ),
        )
    }

    @Test
    fun touchTargetsAreAtLeast44() {
        // The planning cards open the event: its answer buttons are on the detail, the header's "Aujourd'hui" stays.
        var detail by mutableStateOf(false)
        compose.setContent {
            PlimailTheme { AgendaScreen(base.copy(view = AgendaView.List, detail = if (detail) Fixtures.event("e-jeudi") else null), actions) }
        }
        compose.onNode(hasText("Aujourd'hui") and hasClickAction()).assertHeightIsAtLeast(48.dp)
        detail = true
        compose.waitForIdle()
        listOf("Accepter", "Peut-être", "Refuser").forEach {
            compose.onNodeWithText(it).assertHeightIsAtLeast(48.dp).assertHasClickAction()
        }
    }

    @Test
    fun monthDayTouchTarget() {
        compose.setContent { PlimailTheme { AgendaScreen(base.copy(view = AgendaView.Month), actions) } }
        compose.onNodeWithContentDescription("Mercredi 16 décembre").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp).assertHasClickAction()
    }

    @Test
    fun editorButtons() {
        val start = LocalDate.of(2026, 12, 3).atTime(11, 0)
        compose.setContent { PlimailTheme { AgendaScreen(base.copy(editor = EditorState(calendarId = "c-work", title = "Revue", start = start, end = start.plusHours(1))), actions) } }
        // iOS EditorHeader: the cross and the check, 44 high.
        listOf("Fermer", "Ajouter").forEach { compose.onNodeWithContentDescription(it).assertHeightIsAtLeast(44.dp).assertHasClickAction() }
        compose.onNodeWithText("Ajouter un rappel").assertHasClickAction()
    }

    @Test
    fun weekDayTouchTarget() {
        compose.setContent { PlimailTheme { AgendaScreen(base, actions) } }
        compose.onNodeWithContentDescription("Vendredi 4 décembre").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
    }

    @Test
    fun calendars() = shot("calendars") {
        Surface(color = PlimailTheme.colors.surface) {
            Box { CalendarsPanel(base.calendars.map { if (it.id == "c-team") it.copy(visible = false) else it }, actions) }
        }
    }
}
