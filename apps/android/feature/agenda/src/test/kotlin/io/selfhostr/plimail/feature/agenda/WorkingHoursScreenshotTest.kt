package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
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

/** The working hours: the shaded grid of "Jour" and "3 jours", and their section of the Agendas sheet. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class WorkingHoursScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val actions = object : AgendaActions {}
    private val base = Fixtures.state()

    /** 07:10: the day view opens on 06:00, the start of the working hours in sight. */
    private val early = base.copy(now = base.now.toLocalDate().atTime(7, 10))
    private val custom = WorkingHours(7, 16)

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_working_hours_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/agenda_working_hours_${name}_dark.png")
    }

    private fun screen(name: String, state: AgendaUiState) = shot(name) { AgendaScreen(state, actions) }

    @Test
    fun day() = screen("day", early)

    @Test
    fun dayEvening() = screen("day_evening", base.copy(now = base.now.toLocalDate().atTime(17, 40)))

    @Test
    fun dayWeekend() = screen("day_weekend", early.copy(selected = LocalDate.of(2026, 12, 6)))

    /** Friday to Sunday: a day worked, then the weekend tinted whole. */
    @Test
    fun threeDays() = screen("three_days", early.copy(view = AgendaView.ThreeDays, selected = LocalDate.of(2026, 12, 4)))

    @Test
    fun threeDaysCustom() = screen(
        "three_days_custom",
        early.copy(view = AgendaView.ThreeDays, selected = LocalDate.of(2026, 12, 4), workingHours = custom),
    )

    @Test
    fun settings() = shot("settings") {
        Surface(color = PlimailTheme.colors.surfaceRaised) {
            Box { CalendarsPanel(base.copy(workingHours = custom), actions) }
        }
    }

    @Test
    fun theSteppersMoveByAnHourAndStopAtTheBounds() {
        var changed: WorkingHours? = null
        val record = object : AgendaActions {
            override fun setWorkingHours(hours: WorkingHours) {
                changed = hours
            }
        }
        var state by mutableStateOf(base.copy(workingHours = WorkingHours(8, 9)))
        compose.setContent { PlimailTheme { CalendarsPanel(state, record) } }
        compose.onNodeWithContentDescription("Commencer une heure plus tôt").performScrollTo().performClick()
        assertEquals(WorkingHours(7, 9), changed)
        compose.onNodeWithContentDescription("Finir une heure plus tard").performScrollTo().performClick()
        assertEquals(WorkingHours(8, 10), changed)
        // 8 to 9: the start cannot pass the end, nor the end the start.
        compose.onNodeWithContentDescription("Commencer une heure plus tard").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithContentDescription("Finir une heure plus tôt").assertIsNotEnabled()
        state = base.copy(workingHours = WorkingHours(0, 24))
        compose.onNodeWithContentDescription("Commencer une heure plus tôt").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Finir une heure plus tard").assertIsNotEnabled()
    }

    @Test
    fun theDaysCannotBePicked() {
        compose.setContent { PlimailTheme { CalendarsPanel(base, actions) } }
        compose.onNodeWithContentDescription("samedi").assertDoesNotExist()
    }
}
