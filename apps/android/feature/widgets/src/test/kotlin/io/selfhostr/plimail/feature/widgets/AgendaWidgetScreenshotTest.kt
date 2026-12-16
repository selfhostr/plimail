package io.selfhostr.plimail.feature.widgets

import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi
import androidx.glance.appwidget.GlanceRemoteViews
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * JVM screenshots of the four widget faces (small and medium "Aujourd'hui" and "Semaine"), light and dark, and of
 * the configuration. The Glance content is turned into RemoteViews and applied, as a launcher does.
 */
@OptIn(ExperimentalGlanceRemoteViewsApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class AgendaWidgetScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val zone: ZoneId = ZoneId.of("Europe/Zurich")

    private fun at(day: Int, hour: Int, minute: Int = 0): Long =
        ZonedDateTime.of(2026, 12, 16 + day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()

    /** Wednesday 16 December 2026, 10:15. */
    private val now = at(0, 10, 15)

    private val calendars = listOf(
        WidgetCalendar("work", "Bureau", "#7da9ff", "a1", "Travail"),
        WidgetCalendar("team", "Équipe", "#f2b033", "a1", "Travail"),
        WidgetCalendar("home", "Maison", "#2fd17c", "a2", "Personnel"),
        WidgetCalendar("sophie", "Agenda de Sophie", "#ff9a80", shared = true, owner = "Sophie Rey"),
    )

    private fun event(id: String, title: String, calendar: String, from: Long, to: Long, allDay: Boolean = false) =
        WidgetEvent(id, title, start = from, end = to, allDay = allDay, color = calendars.first { it.id == calendar }.color, calendarId = calendar)

    private val snapshot = AgendaSnapshot(
        updatedAt = now,
        calendars = calendars,
        events = listOf(
            event("hebdo", "Point hebdo", "work", at(0, 9, 30), at(0, 11)),
            // The same lunch in two calendars: one card split along its diagonal.
            event("lunch-a", "Déjeuner avec Léa", "home", at(0, 12), at(0, 13, 30)),
            event("lunch-b", "Déjeuner avec Léa", "sophie", at(0, 12), at(0, 13, 30)),
            event("sport", "Sport", "home", at(0, 18), at(0, 19)),
            event("dentiste", "Dentiste", "home", at(1, 8), at(1, 9)),
            event("revue", "Revue de sprint", "team", at(1, 14), at(1, 16)),
            event("conge", "Congé", "home", at(2, 0), at(3, 0), allDay = true),
            event("atelier", "Atelier", "work", at(2, 10), at(2, 12)),
            event("call", "Appel client", "team", at(2, 11), at(2, 12)),
            event("cine", "Cinéma", "sophie", at(3, 20), at(3, 22, 30)),
            event("brunch", "Brunch", "home", at(4, 10), at(4, 12)),
            event("lundi", "Planning", "work", at(5, 8, 30), at(5, 9, 30)),
        ),
    )

    private fun isDark(): Boolean = Regex("(^|-)night(-|$)").containsMatchIn(RuntimeEnvironment.getQualifiers())

    private val small = DpSize(170.dp, 170.dp)
    private val medium = DpSize(350.dp, 170.dp)

    private fun widget(name: String, face: AgendaFace, size: DpSize, state: AgendaWidgetStore.State) {
        val context = RuntimeEnvironment.getApplication()
        val views = runBlocking {
            GlanceRemoteViews().compose(context, size) { AgendaWidgetContent(face, state, now, zone, open = null) }.remoteViews
        }
        val dark = isDark()
        compose.setContent {
            Box(Modifier.background(if (dark) Color(0xFF2B3440) else Color(0xFFB9C6D6)).padding(16.dp)) {
                val local = LocalContext.current
                AndroidView(factory = { views.apply(local, FrameLayout(local)) }, modifier = Modifier.size(size.width, size.height))
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/widget_${name}_${if (dark) "dark" else "light"}.png")
    }

    private val ready = AgendaWidgetStore.State(snapshot, AgendaFilter.Everything, now)

    @Test
    fun todaySmall() = widget("today_small", AgendaFace.Today, small, ready)

    @Test
    @Config(qualifiers = "+night")
    fun todaySmallDark() = widget("today_small", AgendaFace.Today, small, ready)

    @Test
    fun todayMedium() = widget("today_medium", AgendaFace.Today, medium, ready)

    @Test
    @Config(qualifiers = "+night")
    fun todayMediumDark() = widget("today_medium", AgendaFace.Today, medium, ready)

    @Test
    fun weekSmall() = widget("week_small", AgendaFace.Week, small, ready)

    @Test
    @Config(qualifiers = "+night")
    fun weekSmallDark() = widget("week_small", AgendaFace.Week, small, ready)

    @Test
    fun weekMedium() = widget("week_medium", AgendaFace.Week, medium, ready)

    @Test
    @Config(qualifiers = "+night")
    fun weekMediumDark() = widget("week_medium", AgendaFace.Week, medium, ready)

    @Test
    fun filtered() = widget("today_medium_work_only", AgendaFace.Today, medium, ready.copy(filter = AgendaFilter(accountIds = setOf("a1"))))

    @Test
    fun nothingPlanned() = widget("week_small_empty", AgendaFace.Week, small, ready.copy(snapshot = snapshot.copy(events = emptyList())))

    @Test
    fun signedOut() = widget("today_small_signed_out", AgendaFace.Today, small, ready.copy(snapshot = null))

    private fun configuration(name: String) {
        val dark = isDark()
        val config = WidgetConfig.of(AgendaFilter(accountIds = setOf("a1"), calendarIds = setOf("work", "sophie")), calendars, loading = false)
        compose.setContent { PlimailTheme(dark = dark) { AgendaWidgetConfigScreen(config, {}, {}, {}) } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/widget_${name}_${if (dark) "dark" else "light"}.png")
    }

    @Test
    fun configure() = configuration("configure")

    @Test
    @Config(qualifiers = "+night")
    fun configureDark() = configuration("configure")
}
