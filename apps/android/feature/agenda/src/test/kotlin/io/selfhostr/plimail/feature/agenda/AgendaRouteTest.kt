package io.selfhostr.plimail.feature.agenda

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.MockServer
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The tab opens on realistic answers (no agenda, then all-day, recurring and invitation events) in the three
 * views, without a crash. One composition for all of it: a ViewModel is built once and reloaded.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class AgendaRouteTest {
    @get:Rule
    val compose = createComposeRule()

    @Before
    fun mainOnATestDispatcher() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun resetMain() = Dispatchers.resetMain()

    @Volatile
    private var calendars = "[]"
    @Volatile
    private var events = """{"events":[]}"""

    @Test
    fun opensOnEmptyAndRealisticAnswersInEveryView() {
        val mock = MockServer()
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = when (request.requestUrl!!.encodedPath) {
                    "/api/calendar/calendars" -> calendars
                    "/api/calendar/events" -> events
                    else -> """{"ok":true}"""
                }
                return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            }
        }
        val vm = AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, InMemoryAgendaViewStore(AgendaView.Month), ReminderScheduler {}, InMemoryWorkingHoursRepository())
        compose.setContent {
            PlimailTheme {
                val state by vm.state.collectAsState()
                AgendaScreen(state, object : AgendaActions {})
            }
        }
        // Real time, off the Compose clock: the network answers on its own threads.
        fun settle() {
            val deadline = System.currentTimeMillis() + 30_000
            while ((vm.state.value.loading || vm.state.value.loaded == null) && System.currentTimeMillis() < deadline) Thread.sleep(20)
            check(!vm.state.value.loading && vm.state.value.loaded != null) { "never loaded: ${vm.state.value.error}" }
            compose.waitForIdle()
            // The year view shows its year twice: as the title and over its months.
            val title = if (vm.state.value.view == AgendaView.Year) "2026" else "Décembre"
            check(compose.onAllNodesWithText(title, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()) { "no $title" }
        }
        settle()
        AgendaView.entries.forEach { compose.runOnUiThread { vm.setView(it) }; settle() }

        calendars = Fixtures.CALENDARS
        events = Fixtures.EVENTS
        compose.runOnUiThread { vm.refresh() }
        settle()
        AgendaView.entries.forEach { compose.runOnUiThread { vm.setView(it) }; settle() }
        compose.runOnUiThread { vm.open(Fixtures.event("e-jeudi")) }
        compose.waitForIdle()
        mock.close()
    }
}
