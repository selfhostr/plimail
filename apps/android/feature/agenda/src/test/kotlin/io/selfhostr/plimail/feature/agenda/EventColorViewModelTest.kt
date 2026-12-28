package io.selfhostr.plimail.feature.agenda

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/** The colour of one event through the editor: what goes out on create and edit, and the 400 color_unavailable. */
class EventColorViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val requests = CopyOnWriteArrayList<Pair<RecordedRequest, String>>()

    private val routes = ConcurrentHashMap(
        mapOf(
            "GET /api/calendar/calendars" to (200 to EventColorFixtures.CALENDARS),
            "GET /api/calendar/events" to (200 to EventColorFixtures.EVENTS),
            "POST /api/calendar/events" to (200 to """{"ok":true,"eventId":"new-1"}"""),
            "GET /api/calendar/invitations" to (200 to """{"invitations":[],"answered":[]}"""),
        ),
    )

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request to request.body.readUtf8()
                val (status, body) = routes["${request.method} ${request.requestUrl!!.encodedPath}"] ?: (200 to """{"ok":true}""")
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    private val vm by lazy {
        AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, InMemoryAgendaViewStore(), ReminderScheduler {}, InMemoryWorkingHoursRepository()).also { it.undoWindowMs = Long.MAX_VALUE }
    }

    @AfterEach
    fun close() = mock.close()

    private suspend fun until(predicate: (AgendaUiState) -> Boolean): AgendaUiState {
        var found: AgendaUiState? = null
        vm.state.test {
            var s = awaitItem()
            while (!predicate(s)) s = awaitItem()
            found = s
            cancelAndIgnoreRemainingEvents()
        }
        return found!!
    }

    private suspend fun loaded() = until { !it.loading && it.loaded != null }

    private fun sent(method: String, path: String): JsonObject =
        Json.parseToJsonElement(requests.last { it.first.method == method && it.first.requestUrl!!.encodedPath == path }.second).jsonObject

    @Test
    fun `the events and calendars carry their colours`() = runTest {
        val s = loaded()
        assertEquals("#ef5b5b", s.events.first { it.id == "e-sport" }.color)
        assertEquals(6, s.calendar("c-work")!!.eventColors!!.size)
    }

    @Test
    fun `a new event sends the colour chosen`() = runTest {
        loaded()
        vm.newEvent()
        vm.updateEditor { it.copy(title = "Revue", color = "#a36bff") }
        vm.save()
        until { it.editor == null }
        assertEquals("#a36bff", sent("POST", "/api/calendar/events")["color"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a new event in the calendar's colour sends no colour`() = runTest {
        loaded()
        vm.newEvent()
        vm.updateEditor { it.copy(title = "Revue") }
        vm.save()
        until { it.editor == null }
        assertNull(sent("POST", "/api/calendar/events")["color"])
    }

    @Test
    fun `the editor opens on the event's colour, and back to the calendar's sends an explicit null`() = runTest {
        loaded()
        vm.open(vm.state.value.events.first { it.id == "e-sport" })
        vm.edit(EditScope.All)
        assertEquals("#ef5b5b", vm.state.value.editor!!.color)
        vm.updateEditor { it.copy(color = null) }
        vm.save()
        until { it.editor == null }
        assertEquals(JsonNull, sent("PATCH", "/api/calendar/events/e-sport")["color"])
    }

    @Test
    fun `an edit that leaves the colour sends none`() = runTest {
        loaded()
        vm.open(vm.state.value.events.first { it.id == "e-sport" })
        vm.edit(EditScope.All)
        vm.updateEditor { it.copy(title = "Course") }
        vm.save()
        until { it.editor == null }
        val body = sent("PATCH", "/api/calendar/events/e-sport")
        assertEquals("Course", body["summary"]!!.jsonPrimitive.content)
        assertFalse("color" in body)
    }

    @Test
    fun `moving to a calendar that does not offer the colour sends it back to the calendar's`() = runTest {
        loaded()
        vm.open(vm.state.value.events.first { it.id == "e-conge" })
        vm.edit(EditScope.All)
        vm.updateEditor { it.copy(color = "#2cc4d6") }
        vm.updateEditor { it.withCalendar("c-work", vm.state.value) }
        assertEquals("#2cc4d6", vm.state.value.editor!!.color)
        vm.updateEditor { it.copy(color = "#2fd17c").withCalendar("c-work", vm.state.value) }
        assertNull(vm.state.value.editor!!.color)
        vm.save()
        until { it.editor == null }
        val body = sent("PATCH", "/api/calendar/events/e-conge")
        assertEquals("c-work", body["calendarId"]!!.jsonPrimitive.content)
        assertFalse("color" in body)
    }

    @Test
    fun `a colour the server refuses is said in the editor`() = runTest {
        loaded()
        routes["POST /api/calendar/events"] = 400 to """{"error":"This colour is not available for this calendar","code":"color_unavailable"}"""
        vm.newEvent()
        vm.updateEditor { it.copy(title = "Revue", color = "#ef5b5b") }
        vm.save()
        val s = until { it.editor?.error != null }
        assertEquals(AgendaError.ColorUnavailable, s.editor!!.error)
        assertFalse(s.editor!!.saving)
    }
}
