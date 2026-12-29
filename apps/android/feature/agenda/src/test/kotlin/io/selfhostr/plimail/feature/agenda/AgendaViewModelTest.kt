package io.selfhostr.plimail.feature.agenda

import kotlinx.serialization.encodeToString
import io.selfhostr.plimail.core.network.AnswerLimitInterceptor
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

class AgendaViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val requests = CopyOnWriteArrayList<Pair<RecordedRequest, String>>()

    /** "METHOD /path" (no query) to (status, body); listEvents and listCalendars answer the fixtures. */
    private val routes = ConcurrentHashMap(
        mapOf(
            "GET /api/calendar/calendars" to (200 to Fixtures.CALENDARS),
            "GET /api/calendar/events" to (200 to Fixtures.EVENTS),
            "POST /api/calendar/events" to (200 to """{"ok":true,"eventId":"new-1"}"""),
            "GET /api/calendar/invitations" to (200 to Fixtures.INVITATIONS),
            "GET /api/auth/preferences" to (200 to """{"timeFormat":"24h","workingHours":{"start":7,"end":16}}"""),
        ),
    )

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request to request.body.readUtf8()
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val (status, body) = routes[key] ?: (200 to """{"ok":true}""")
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    private val store = InMemoryAgendaViewStore()
    private val hours by lazy { ServerWorkingHoursRepository(mock.api<AuthApi>()) }
    private var rescheduled = 0
    private val scheduler = ReminderScheduler { rescheduled++ }
    private val vm by lazy { AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, store, scheduler, hours).also {
        it.undoWindowMs = Long.MAX_VALUE
        // The tests of the reading ahead turn it on: the others count or name the requests.
        it.readsAhead = false
    } }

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

    /** Waits, in real time, for the server to have seen [count] requests (a reload may not change the state). */
    private suspend fun awaitRequests(count: Int) = withContext(Dispatchers.IO) {
        val deadline = System.currentTimeMillis() + 5_000
        while (requests.size < count && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(requests.size >= count, "expected $count requests, got ${requests.size}")
    }

    private suspend fun loaded() = until { !it.loading && it.loaded != null }

    private fun sent(method: String, path: String): Pair<RecordedRequest, String> =
        requests.last { it.first.method == method && it.first.requestUrl!!.encodedPath == path }

    private fun json(body: String): JsonObject = Json.parseToJsonElement(body).jsonObject

    /** [Fixtures.INVITATIONS] with only the invitations of these uids. */
    private fun invitationsOnly(vararg uids: String): String {
        val all = json(Fixtures.INVITATIONS)
        val kept = all["invitations"]!!.jsonArray.filter { it.jsonObject["uid"]!!.jsonPrimitive.content in uids }
        return JsonObject(all + ("invitations" to JsonArray(kept))).toString()
    }

    @Test
    fun `loads the calendars and the month around today, in the device zone`() = runTest {
        val s = loaded()
        assertEquals(LocalDate.of(2026, 12, 3), s.selected)
        assertEquals(3, s.calendars.size)
        val url = sent("GET", "/api/calendar/events").first.requestUrl!!
        // The grid of December 2026 starts on Monday 30 November, ends on Sunday 10 January; midnight in Zurich.
        assertEquals("2026-11-29T23:00:00Z", url.queryParameter("from"))
        assertEquals("2027-01-10T23:00:00Z", url.queryParameter("to"))
        assertEquals("Europe/Zurich", url.queryParameter("tz"))
        val today = s.events.on(s.selected, s.zone).map { it.summary }
        assertEquals(listOf("Point hebdo", "Réunion de jeudi (déplacée)", "Sport"), today)
        assertTrue(s.events.first { it.id == "e-jeudi" }.awaitsAnswer)
    }

    @Test
    fun `another month asked for before the first answer does not lose the calendars`() = runTest {
        vm.setView(AgendaView.Month)
        vm.showMonth(LocalDate.of(2027, 2, 1))
        val s = loaded()
        assertEquals(3, s.calendars.size)
        assertEquals("2027-01-31T23:00:00Z", sent("GET", "/api/calendar/events").first.requestUrl!!.queryParameter("from"))
    }

    @Test
    fun `a tapped reminder shows its day, then the occurrence it was for`() = runTest {
        val requests = AgendaOpenRequests()
        val vm = AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, store, scheduler, hours, requests)
        requests.open(EventToOpen("e-hebdo", "2026-12-10T09:00:00", "2026-12-10T08:00:00.000Z"))
        val s = vm.state.let { flow ->
            var found: AgendaUiState? = null
            flow.test {
                var st = awaitItem()
                while (st.detail == null) st = awaitItem()
                found = st
                cancelAndIgnoreRemainingEvents()
            }
            found!!
        }
        assertEquals("e-hebdo:2026-12-10T09:00:00", s.detail!!.id)
        assertEquals(LocalDate.of(2026, 12, 10), s.selected)
        assertEquals(3, s.calendars.size)
        assertNull(requests.pending.value)

        // An all-day start, no occurrence: the event itself.
        vm.closeDetail()
        requests.open(EventToOpen("e-conge", null, "2026-12-07"))
        vm.state.test {
            var st = awaitItem()
            while (st.detail?.id != "e-conge") st = awaitItem()
            assertEquals(LocalDate.of(2026, 12, 7), st.selected)
            cancelAndIgnoreRemainingEvents()
        }

        // An event no longer there: its day, no detail, the request taken.
        vm.closeDetail()
        requests.open(EventToOpen("e-gone", null, "2026-12-08T10:00:00.000Z"))
        assertNull(requests.pending.value)
        assertNull(vm.state.value.detail)
        assertEquals(LocalDate.of(2026, 12, 8), vm.state.value.selected)
    }

    @Test
    fun `moving inside the loaded range does not reload, leaving it does`() = runTest {
        loaded()
        val before = requests.count { it.first.requestUrl!!.encodedPath == "/api/calendar/events" }
        vm.shift(forward = true)
        assertEquals(LocalDate.of(2026, 12, 4), vm.state.value.selected)
        vm.setView(AgendaView.ThreeDays)
        vm.shift(forward = true)
        assertEquals(LocalDate.of(2026, 12, 7), vm.state.value.selected)
        assertEquals(before, requests.count { it.first.requestUrl!!.encodedPath == "/api/calendar/events" })
        vm.setView(AgendaView.Month)
        vm.shift(forward = true)
        assertEquals(LocalDate.of(2027, 1, 1), vm.state.value.visibleMonth)
        until { !it.loading && it.loaded == DayRange(LocalDate.of(2026, 11, 30), LocalDate.of(2027, 2, 7)) }
        assertEquals(before + 1, requests.count { it.first.requestUrl!!.encodedPath == "/api/calendar/events" })
        vm.today()
        assertEquals(LocalDate.of(2026, 12, 3), vm.state.value.selected)
    }

    @Test
    fun `hiding a calendar patches it and reloads the events`() = runTest {
        loaded()
        routes["PATCH /api/calendar/calendars/c-home"] = 200 to
            Fixtures.calendars.let { PlimailHttp.json.encodeToString(it.last().copy(visible = false)) }
        val before = requests.size
        vm.toggleCalendar("c-home")
        assertFalse(vm.state.value.calendar("c-home")!!.visible)
        awaitRequests(before + 2)
        assertNull(vm.state.value.error)
        val (_, body) = sent("PATCH", "/api/calendar/calendars/c-home")
        assertEquals("false", json(body)["visible"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a failed toggle puts the calendar back`() = runTest {
        loaded()
        routes["PATCH /api/calendar/calendars/c-home"] = 503 to """{"error":"off","code":"caldav_read_only"}"""
        vm.toggleCalendar("c-home")
        val s = until { it.error != null }
        assertTrue(s.calendar("c-home")!!.visible)
        assertEquals(AgendaError.WritesOff, s.error)
    }

    @Test
    fun `a new event is created with its zone, repeat, reminder and guests`() = runTest {
        loaded()
        vm.newEvent()
        val e = vm.state.value.editor!!
        assertEquals("c-work", e.calendarId)
        assertEquals(LocalDate.of(2026, 12, 3).atTime(11, 0), e.start)
        vm.updateEditor { it.copy(title = " Revue ", repeat = Repeat.Weekly, reminders = listOf(EventReminder.Before(10)), location = "Salle 1") }
        vm.onAttendeeInput("pas-une-adresse")
        vm.save()
        assertTrue(vm.state.value.editor!!.attendeeError)
        vm.onAttendeeInput("Bob@Exemple.ch")
        routes["POST /api/calendar/events"] = 200 to """{"ok":true,"eventId":"new-1","invitesSent":1}"""
        vm.save()
        until { it.editor == null && !it.loading }
        val body = json(sent("POST", "/api/calendar/events").second)
        assertEquals("c-work", body["calendarId"]!!.jsonPrimitive.content)
        assertEquals("Revue", body["summary"]!!.jsonPrimitive.content)
        assertEquals("2026-12-03T10:00:00Z", body["start"]!!.jsonPrimitive.content)
        assertEquals("2026-12-03T11:00:00Z", body["end"]!!.jsonPrimitive.content)
        assertEquals("Europe/Zurich", body["timezone"]!!.jsonPrimitive.content)
        assertEquals("false", body["allDay"]!!.jsonPrimitive.content)
        assertEquals("WEEKLY", body["recurrence"]!!.jsonObject["freq"]!!.jsonPrimitive.content)
        assertEquals("10", body["reminderMinutes"]!!.jsonPrimitive.content)
        assertEquals("""[{"email":"bob@exemple.ch"}]""", body["attendees"].toString())
    }

    @Test
    fun `an all-day event sends plain dates with an exclusive end`() = runTest {
        loaded()
        vm.newEvent()
        vm.setAllDay(true)
        vm.updateEditor { it.copy(title = "Congé", end = it.start.plusDays(1)) }
        vm.save()
        until { it.editor == null }
        val body = json(sent("POST", "/api/calendar/events").second)
        assertEquals("2026-12-03", body["start"]!!.jsonPrimitive.content)
        assertEquals("2026-12-05", body["end"]!!.jsonPrimitive.content)
        assertNull(body["timezone"])
    }

    @Test
    fun `the end before the start is refused without a call`() = runTest {
        loaded()
        vm.newEvent()
        vm.updateEditor { it.copy(end = it.start.minusHours(2)) }
        val before = requests.size
        vm.save()
        assertEquals(AgendaError.Dates, vm.state.value.editor!!.error)
        assertEquals(before, requests.size)
    }

    @Test
    fun `editing the series sends only what changed, a cleared reminder as an explicit null`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-hebdo:2026-12-03T09:00:00"))
        vm.askEdit()
        assertEquals(Prompt.EditScope, vm.state.value.prompt)
        vm.edit(EditScope.All)
        val e = vm.state.value.editor!!
        assertEquals(Repeat.Weekly, e.repeat)
        assertEquals(listOf(EventReminder.Before(10)), e.reminders)
        vm.updateEditor { it.copy(title = "Point hebdo (équipe)", reminders = emptyList()) }
        vm.save()
        until { it.editor == null }
        val body = json(sent("PATCH", "/api/calendar/events/e-hebdo").second)
        assertEquals("Point hebdo (équipe)", body["summary"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, body["reminderMinutes"])
        assertEquals("all", body["scope"]!!.jsonPrimitive.content)
        assertNull(body["start"])
        assertNull(body["recurrence"])
        assertNull(body["location"])
        assertNull(body["recurrenceId"])
    }

    @Test
    fun `removing the repeat and the place sends explicit nulls`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-hebdo:2026-12-03T09:00:00"))
        vm.edit(EditScope.All)
        vm.updateEditor { it.copy(repeat = Repeat.None, location = " ", reminders = listOf(EventReminder.Before(15))) }
        vm.save()
        until { it.editor == null }
        val body = json(sent("PATCH", "/api/calendar/events/e-hebdo").second)
        assertEquals(JsonNull, body["recurrence"])
        assertEquals(JsonNull, body["location"])
        assertEquals("15", body["reminderMinutes"]!!.jsonPrimitive.content)
        assertNull(body["description"])
    }

    @Test
    fun `editing one occurrence sends its id and its dates`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-hebdo:2026-12-03T09:00:00"))
        vm.edit(EditScope.This)
        vm.setStart(LocalDate.of(2026, 12, 3).atTime(9, 30))
        vm.save()
        until { it.editor == null }
        val body = json(sent("PATCH", "/api/calendar/events/e-hebdo").second)
        assertEquals("this", body["scope"]!!.jsonPrimitive.content)
        assertEquals("2026-12-03T09:00:00", body["recurrenceId"]!!.jsonPrimitive.content)
        assertEquals("2026-12-03T08:30:00Z", body["start"]!!.jsonPrimitive.content)
        assertEquals("2026-12-03T09:00:00Z", body["end"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a read-only calendar refusal is shown in the editor`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-sport"))
        vm.askEdit()
        routes["PATCH /api/calendar/events/e-sport"] = 403 to """{"error":"This calendar is read-only","code":"read_only"}"""
        vm.updateEditor { it.copy(title = "Course") }
        vm.save()
        val s = until { it.editor?.error != null }
        assertEquals(AgendaError.ReadOnly, s.editor!!.error)
        assertFalse(s.editor!!.saving)
    }

    private fun deleteRequests() = requests.filter { it.first.method == "DELETE" }

    @Test
    fun `deleting one occurrence of a series is held back, then sent`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-hebdo:2026-12-03T09:00:00"))
        vm.askDelete()
        assertEquals(Prompt.DeleteScope, vm.state.value.prompt)
        vm.delete(EditScope.This)
        assertNull(vm.state.value.detail)
        assertTrue(vm.state.value.events.none { it.id == "e-hebdo:2026-12-03T09:00:00" })
        assertTrue(vm.state.value.events.any { it.id == "e-hebdo:2026-12-10T09:00:00" })
        assertTrue(deleteRequests().isEmpty())
        vm.commitPending()
        awaitRequests(requests.size.coerceAtLeast(1))
        withContext(Dispatchers.IO) { while (deleteRequests().isEmpty()) Thread.sleep(10) }
        val (request, body) = sent("DELETE", "/api/calendar/events/e-hebdo")
        assertEquals("this", request.requestUrl!!.queryParameter("scope"))
        assertEquals("2026-12-03T09:00:00", request.requestUrl!!.queryParameter("recurrenceId"))
        assertEquals("Europe/Zurich", json(body)["timezone"]!!.jsonPrimitive.content)
        assertNull(vm.state.value.pending)
    }

    @Test
    fun `undoing a delete brings the event back and sends nothing`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-sport"))
        vm.askDelete()
        assertEquals(Prompt.ConfirmDelete, vm.state.value.prompt)
        vm.delete(EditScope.All)
        assertNull(vm.state.value.prompt)
        assertTrue(vm.state.value.events.none { it.id == "e-sport" })
        vm.undo()
        assertTrue(vm.state.value.events.any { it.id == "e-sport" })
        assertNull(vm.state.value.pending)
        vm.commitPending()
        assertTrue(deleteRequests().isEmpty())
    }

    @Test
    fun `a reload while a delete waits keeps the event hidden`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-sport"))
        vm.delete(EditScope.All)
        vm.refresh()
        val s = until { !it.loading }
        assertTrue(s.events.none { it.id == "e-sport" })
    }

    @Test
    fun `a failed delete puts the event back from the server`() = runTest {
        loaded()
        routes["DELETE /api/calendar/events/e-sport"] = 403 to """{"error":"x","code":"read_only"}"""
        vm.open(Fixtures.event("e-sport"))
        vm.delete(EditScope.All)
        vm.commitPending()
        val s = until { it.error != null && !it.loading && it.events.any { e -> e.id == "e-sport" } }
        assertEquals(AgendaError.ReadOnly, s.error)
    }

    @Test
    fun `answering an invitation shows it at once and sends it on commit`() = runTest {
        loaded()
        vm.answer(Fixtures.event("e-jeudi"), Answer.Tentative)
        assertEquals("TENTATIVE", vm.state.value.events.first { it.id == "e-jeudi" }.myStatus)
        assertTrue(requests.none { it.first.method == "POST" && it.first.requestUrl!!.encodedPath.endsWith("/reply") })
        vm.commitPending()
        withContext(Dispatchers.IO) { while (requests.none { it.first.requestUrl!!.encodedPath.endsWith("/reply") }) Thread.sleep(10) }
        assertEquals("TENTATIVE", json(sent("POST", "/api/calendar/events/e-jeudi/reply").second)["status"]!!.jsonPrimitive.content)
    }

    @Test
    fun `undoing an answer restores the previous one`() = runTest {
        loaded()
        vm.answer(Fixtures.event("e-jeudi"), Answer.Declined)
        vm.undo()
        assertEquals("NEEDS-ACTION", vm.state.value.events.first { it.id == "e-jeudi" }.myStatus)
        vm.commitPending()
        assertTrue(requests.none { it.first.requestUrl!!.encodedPath.endsWith("/reply") })
    }

    @Test
    fun `the chosen view is remembered and read at start`() = runTest {
        loaded()
        vm.setView(AgendaView.List)
        assertEquals(AgendaView.List, store.view)
        val again = AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, store, scheduler, hours)
        assertEquals(AgendaView.List, again.state.value.view)
    }

    @Test
    fun `the working hours are read from the preferences`() = runTest {
        val s = until { it.workingHours != WorkingHours.Default }
        assertEquals(WorkingHours(7, 16), s.workingHours)
    }

    @Test
    fun `missing or out of bounds working hours read as 8 to 18`() = runTest {
        routes["GET /api/auth/preferences"] = 200 to """{"workingHours":{"start":18,"end":8}}"""
        assertEquals(WorkingHours.Default, hours.load())
        routes["GET /api/auth/preferences"] = 200 to """{"timeFormat":"auto"}"""
        assertEquals(WorkingHours.Default, hours.load())
    }

    @Test
    fun `a change is sent whole as workingHours in whole hours`() = runTest {
        until { it.workingHours == WorkingHours(7, 16) }
        vm.setWorkingHours(WorkingHours(7, 17))
        assertEquals(WorkingHours(7, 17), vm.state.value.workingHours)
        val deadline = System.currentTimeMillis() + 5_000
        withContext(Dispatchers.IO) {
            while (requests.none { it.first.method == "PATCH" } && System.currentTimeMillis() < deadline) Thread.sleep(10)
        }
        val body = json(sent("PATCH", "/api/auth/preferences").second)
        assertEquals("""{"workingHours":{"start":7,"end":17}}""", body.toString())
    }

    @Test
    fun `a value out of bounds is never sent`() = runTest {
        loaded()
        vm.setWorkingHours(WorkingHours(18, 18))
        assertEquals(AgendaError.WorkingHours, vm.state.value.error)
        assertTrue(requests.none { it.first.method == "PATCH" })
        vm.setWorkingHours(WorkingHours(0, 25))
        assertTrue(requests.none { it.first.method == "PATCH" })
    }

    @Test
    fun `a 400 puts the previous hours back and says why`() = runTest {
        routes["PATCH /api/auth/preferences"] = 400 to """{"error":"workingHours must be { start, end } in whole hours, 0 <= start < end <= 24"}"""
        until { it.workingHours == WorkingHours(7, 16) }
        vm.setWorkingHours(WorkingHours(6, 16))
        val s = until { it.error != null }
        assertEquals(AgendaError.WorkingHours, s.error)
        assertEquals(WorkingHours(7, 16), s.workingHours)
    }

    @Test
    fun `another failure puts the previous hours back too`() = runTest {
        routes["PATCH /api/auth/preferences"] = 500 to """{"error":"boom"}"""
        until { it.workingHours == WorkingHours(7, 16) }
        vm.setWorkingHours(WorkingHours(7, 20))
        val s = until { it.error != null }
        assertEquals(AgendaError.Save, s.error)
        assertEquals(WorkingHours(7, 16), s.workingHours)
    }

    @Test
    fun `a failed load says so`() = runTest {
        routes["GET /api/calendar/calendars"] = 500 to """{"error":"boom"}"""
        val s = until { it.error != null }
        assertEquals(AgendaError.Load, s.error)
    }

    @Test
    fun `a pinch steps along day, three days, month and year, and back on the day under the fingers`() = runTest {
        loaded()
        assertEquals(AgendaView.Day, vm.state.value.view)
        assertFalse(vm.zoom(out = false))
        assertTrue(vm.zoom(out = true))
        assertEquals(AgendaView.ThreeDays, vm.state.value.view)
        assertTrue(vm.zoom(out = true))
        assertEquals(AgendaView.Month, vm.state.value.view)
        assertEquals(LocalDate.of(2026, 12, 1), vm.state.value.visibleMonth)
        assertTrue(vm.zoom(out = true))
        assertEquals(AgendaView.Year, vm.state.value.view)
        assertEquals(2026, vm.state.value.visibleYear)
        assertFalse(vm.zoom(out = true))
        assertTrue(vm.zoom(out = false, target = LocalDate.of(2026, 3, 1)))
        assertEquals(AgendaView.Month, vm.state.value.view)
        assertEquals(LocalDate.of(2026, 3, 1), vm.state.value.visibleMonth)
        assertTrue(vm.zoom(out = false, target = LocalDate.of(2026, 3, 18)))
        assertEquals(AgendaView.ThreeDays, vm.state.value.view)
        assertEquals(LocalDate.of(2026, 3, 18), vm.state.value.selected)
        assertTrue(vm.zoom(out = false, target = LocalDate.of(2026, 3, 19)))
        assertEquals(AgendaView.Day, vm.state.value.view)
        assertEquals(LocalDate.of(2026, 3, 19), vm.state.value.selected)
        assertEquals(AgendaView.Day, store.view)
    }

    @Test
    fun `the list button goes to the list and back to the view it came from`() = runTest {
        loaded()
        vm.setView(AgendaView.Month)
        vm.toggleList()
        assertEquals(AgendaView.List, vm.state.value.view)
        assertFalse(vm.zoom(out = true))
        vm.toggleList()
        assertEquals(AgendaView.Month, vm.state.value.view)
    }

    @Test
    fun `a long press on the grid starts an event at that half hour`() = runTest {
        loaded()
        vm.newAt(LocalDate.of(2026, 12, 5).atTime(14, 30))
        val e = vm.state.value.editor!!
        assertEquals(LocalDate.of(2026, 12, 5).atTime(14, 30), e.start)
        assertEquals(LocalDate.of(2026, 12, 5).atTime(15, 30), e.end)
        vm.closeEditor()
        vm.newOn(LocalDate.of(2026, 12, 9))
        assertEquals(LocalDate.of(2026, 12, 9).atTime(9, 0), vm.state.value.editor!!.start)
    }

    @Test
    fun `several reminders are written by setEventReminders after the create`() = runTest {
        loaded()
        vm.newEvent()
        vm.updateEditor { it.copy(title = "Revue") }
        vm.addReminder()
        vm.addReminder()
        vm.setReminder(1, 1440)
        assertEquals(listOf(EventReminder.Before(15), EventReminder.Before(1440)), vm.state.value.editor!!.reminders)
        val before = rescheduled
        vm.save()
        until { it.editor == null }
        val body = json(sent("POST", "/api/calendar/events").second)
        assertNull(body["reminderMinutes"])
        val put = json(sent("PUT", "/api/calendar/events/new-1/reminders").second)
        assertEquals("""[{"kind":"relative","minutes":15},{"kind":"relative","minutes":1440}]""", put["reminders"].toString())
        assertTrue(rescheduled > before)
    }

    @Test
    fun `editing reads every reminder, and one left goes back to reminderMinutes only when it was alone`() = runTest {
        routes["GET /api/calendar/events/e-hebdo/reminders"] = 200 to
            """{"reminders":[{"kind":"relative","minutes":10},{"kind":"absolute","at":"2026-12-03T07:00:00.000Z"}]}"""
        loaded()
        vm.open(Fixtures.event("e-hebdo:2026-12-03T09:00:00"))
        vm.edit(EditScope.All)
        val e = until { it.editor?.reminders?.size == 2 }.editor!!
        assertEquals(EventReminder.At("2026-12-03T07:00:00.000Z"), e.reminders[1])
        vm.removeReminder(1)
        vm.save()
        until { it.editor == null }
        val patch = json(sent("PATCH", "/api/calendar/events/e-hebdo").second)
        assertNull(patch["reminderMinutes"])
        val put = json(sent("PUT", "/api/calendar/events/e-hebdo/reminders").second)
        assertEquals("""[{"kind":"relative","minutes":10}]""", put["reminders"].toString())
        assertEquals("all", put["scope"]!!.jsonPrimitive.content)
    }

    @Test
    fun `the bell counts every invitation waiting, answers them, and Plus tard only closes the sheet`() = runTest {
        val s = until { it.invitations.isNotEmpty() }
        assertEquals(2, s.bellCount)
        val first = s.invitations.first()
        vm.showInvitations(true)
        vm.later(first)
        // As iOS 0.1.17: still waiting, still counted; the sheet closes.
        assertEquals(2, vm.state.value.bellCount)
        assertFalse(vm.state.value.showInvitations)
        assertTrue(store.later.isEmpty())
        val second = s.invitations[1]
        vm.answerInvitation(second, Answer.Accepted)
        until { it.invitations.size == 1 && it.answering == null }
        val body = json(sent("POST", "/api/calendar/invitations/reply").second)
        assertEquals("uid-2", body["uid"]!!.jsonPrimitive.content)
        assertEquals("ACCEPTED", body["status"]!!.jsonPrimitive.content)
        assertEquals("c-work", body["calendarId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `the bell follows the invitations waiting, answered here or elsewhere`() = runTest {
        val s = until { it.invitations.size == 2 }
        // Answered elsewhere: the reload on the way back empties the bell.
        routes["GET /api/calendar/invitations"] = 200 to """{"invitations":[],"answered":[]}"""
        vm.reloadInvitations()
        assertEquals(0, until { it.invitations.isEmpty() }.bellCount)
        // A new one arrives: it shows again.
        routes["GET /api/calendar/invitations"] = 200 to Fixtures.INVITATIONS
        vm.reloadInvitations()
        assertEquals(2, until { it.invitations.size == 2 }.bellCount)
        // Answering both here leaves nothing to count (the server forgets each one answered, as the reload sees).
        routes["GET /api/calendar/invitations"] = 200 to invitationsOnly("uid-2")
        vm.answerInvitation(s.invitations[0], Answer.Accepted)
        until { it.invitations.size == 1 && it.answering == null }
        routes["GET /api/calendar/invitations"] = 200 to """{"invitations":[],"answered":[]}"""
        vm.answerInvitation(s.invitations[1], Answer.Declined)
        assertEquals(0, until { it.invitations.isEmpty() && it.answering == null }.bellCount)
    }

    @Test
    fun `the Agendas sheet reads the shares, subscribes, answers and drops`() = runTest {
        loaded()
        routes["GET /api/calendar/shared-with-me"] = 200 to Fixtures.SHARES
        vm.showCalendars(true)
        assertEquals(2, until { it.shares.isNotEmpty() }.shares.size)

        routes["POST /api/calendar/subscriptions"] = 200 to """{"id":"c-ferie","accountId":"sub-1","accountName":"Jours fériés","name":"Jours fériés","serverName":"Jours fériés","ignored":false,"color":"#8a7dff","visible":true,"readOnly":true,"displayName":null}"""
        routes["GET /api/calendar/calendars"] = 200 to Fixtures.CALENDARS_MORE
        vm.subscribe("  webcal://exemple.ch/feries.ics ")
        until { s -> s.calendars.any { it.id == "c-ferie" } }
        assertEquals("webcal://exemple.ch/feries.ics", json(sent("POST", "/api/calendar/subscriptions").second)["url"]!!.jsonPrimitive.content)

        var before = requests.size
        vm.answerShare(Fixtures.shares.first(), accept = true)
        awaitRequests(before + 3)
        assertEquals("true", json(sent("POST", "/api/calendar/shared-with-me/s-1").second)["accept"]!!.jsonPrimitive.content)

        before = requests.size
        vm.leaveShare(Fixtures.shares[1])
        awaitRequests(before + 3)
        sent("DELETE", "/api/calendar/shared-with-me/s-2")

        before = requests.size
        vm.unsubscribe("c-ferie")
        awaitRequests(before + 3)
        sent("DELETE", "/api/calendar/calendars/c-ferie")
        assertNull(vm.state.value.error)
    }

    @Test
    fun `a refused subscription says so in the sheet`() = runTest {
        loaded()
        routes["POST /api/calendar/subscriptions"] = 400 to """{"error":"bad url"}"""
        vm.subscribe("https://nowhere")
        assertEquals(AgendaError.Save, until { it.error != null }.error)
    }

    @Test
    fun `an event every minute is cut and said, and an answer too large asks for the days on screen alone`() = runTest {
        val first = Fixtures.now.toLocalDate().atStartOfDay(Fixtures.zone).toInstant()
        val sport = Fixtures.events.first { it.id == "e-sport" }
        val many = (0L until 3000L).map { i ->
            val at = first.plusSeconds(60 * i).toString()
            sport.copy(id = "minute:$i", eventId = "minute", start = at, end = at)
        } + sport
        routes["GET /api/calendar/events"] = 200 to PlimailHttp.json.encodeToString(CalendarListEvents200Response(many))
        val s = loaded()
        assertEquals(AgendaError.TooMany, s.error)
        assertTrue(s.events.size < 700)
        assertTrue(s.events.any { it.id == "e-sport" })

        val limited = PlimailHttp.retrofit(PlimailHttp.client(mock.current).newBuilder().addInterceptor(AnswerLimitInterceptor(20_000)).build()).create(CalendarApi::class.java)
        val asked = requests.size
        val vm = AgendaViewModel(limited, Fixtures.clock, store, scheduler, hours)
        vm.state.test {
            var st = awaitItem()
            while (st.error == null) st = awaitItem()
            assertEquals(AgendaError.TooMany, st.error)
            cancelAndIgnoreRemainingEvents()
        }
        val windows = requests.drop(asked).map { it.first.requestUrl!! }.filter { it.encodedPath == "/api/calendar/events" }.map { it.queryParameter("from") }
        assertEquals(listOf("2026-11-29T23:00:00Z", "2026-12-01T23:00:00Z"), windows)
    }

    private fun eventRequests() = requests.count { it.first.requestUrl!!.encodedPath == "/api/calendar/events" }

    /** Waits, in real time: the reading ahead does not say when it ends. */
    private suspend fun eventually(what: String, check: () -> Boolean) = withContext(Dispatchers.IO) {
        val deadline = System.currentTimeMillis() + 5_000
        while (!check() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(check(), what)
    }

    @Test
    fun `the year before and the year after are read ahead, and scrolling away and back asks for nothing`() = runTest {
        vm.readsAhead = true
        loaded()
        eventually("a year on both sides") { vm.state.value.loaded!!.run { start.isBefore(LocalDate.of(2025, 12, 3)) && end.isAfter(LocalDate.of(2027, 12, 3)) } }
        val before = eventRequests()
        assertEquals(3, before)
        vm.setView(AgendaView.Month)
        repeat(3) { vm.shift(forward = false) }
        assertEquals(LocalDate.of(2026, 9, 1), vm.state.value.visibleMonth)
        assertFalse(vm.state.value.loading)
        assertTrue(vm.state.value.days[LocalDate.of(2026, 12, 3)]!!.size == 3, "the first month never leaves")
        repeat(3) { vm.shift(forward = true) }
        assertFalse(vm.state.value.loading)
        assertEquals(before, eventRequests())
    }

    @Test
    fun `days read a while ago are shown at once and read again behind`() = runTest {
        vm.readsAhead = true
        var now = 0L
        vm.elapsed = { now }
        loaded()
        eventually("read ahead") { eventRequests() == 3 && vm.state.value.loaded!!.start.isBefore(LocalDate.of(2026, 1, 1)) }
        routes["GET /api/calendar/events"] = 200 to """{"events":[]}"""
        now = 120_000
        vm.shownAgain()
        assertFalse(vm.state.value.loading)
        assertTrue(vm.state.value.events.isNotEmpty())
        // Deleted on the server meanwhile.
        eventually("the deleted events go") { vm.state.value.events.isEmpty() }
    }

    @Test
    fun `an edited event is on its new day before the server gives it back`() = runTest {
        loaded()
        vm.open(Fixtures.event("e-sport"))
        vm.edit(EditScope.All)
        vm.setStart(LocalDate.of(2026, 12, 5).atTime(18, 0))
        // Nothing can be read any more.
        routes["GET /api/calendar/events"] = 500 to """{"error":"boom"}"""
        vm.save()
        val s = until { it.editor == null && it.stale }
        assertEquals(listOf("Sport"), s.days[LocalDate.of(2026, 12, 5)].orEmpty().map { it.summary })
        assertTrue(s.days[LocalDate.of(2026, 12, 3)]!!.none { it.eventId == "e-sport" })
    }

    private val phone = io.selfhostr.plimail.core.testing.MemoryMailCache()

    private fun started(owner: String? = "server|alice", network: io.selfhostr.plimail.core.network.NetworkMonitor? = null) =
        AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, store, scheduler, hours, copy = AgendaCopy(phone) { owner }, network = network)

    private suspend fun kept(owner: String = "server|alice") = AgendaCopy(phone) { owner }.read()

    /** The agenda read, then left: the phone has its copy. */
    private suspend fun keep() {
        val first = started()
        eventually("loaded") { first.state.value.run { !loading && loaded != null } }
        first.leave()
        eventually("written") { kotlinx.coroutines.runBlocking { kept() != null } }
    }

    @Test
    fun `the next start shows what the phone kept, and says it may be old while the server is away`() = runTest {
        keep()
        listOf("GET /api/calendar/events", "GET /api/calendar/calendars").forEach { routes[it] = 503 to "" }
        val network = io.selfhostr.plimail.core.testing.TestNetwork(online = false)
        val next = started(network = network)
        eventually("shown") { next.state.value.run { stale && !loading } }
        val s = next.state.value
        assertNull(s.error)
        assertEquals(3, s.days[LocalDate.of(2026, 12, 3)]!!.size)
        assertEquals(3, s.calendars.size)

        // The server is back, and an event was deleted meanwhile.
        routes["GET /api/calendar/calendars"] = 200 to Fixtures.CALENDARS
        routes["GET /api/calendar/events"] = 200 to """{"events":[]}"""
        network.online.value = true
        eventually("read again") { next.state.value.run { !stale && events.isEmpty() } }
    }

    @Test
    fun `nobody else reads the copy, and a sign-out erases it for good`() = runTest {
        keep()
        assertNull(kept("server|bob"))
        assertNull(kept("other|alice"))
        val copy = AgendaCopy(phone) { "server|alice" }
        val before = copy.generation
        val picture = AgendaPicture(known = listOf(DayRange(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31))))
        phone.clear()
        assertNull(kept())
        // What was asked for before the sign-out and comes after it.
        copy.save(picture, Fixtures.calendars, LocalDate.of(2026, 12, 3), before)!!.join()
        assertNull(kept())
    }

    @Test
    fun `a large copy comes back whole, a damaged or older one not at all`() = runTest {
        val day = LocalDate.of(2026, 12, 3)
        val long = Fixtures.event("e-sport").copy(description = "é".repeat(700_000))
        val copy = AgendaCopy(phone) { "server|alice" }
        val picture = AgendaPicture(listOf(long), mapOf(day to listOf(long)), listOf(DayRange(day.withDayOfMonth(1), day.plusDays(20))))
        copy.save(picture, Fixtures.calendars, day, copy.generation)!!.join()
        assertEquals(listOf(long), kept()!!.events)
        assertTrue(phone.value("agenda:1")!!.isNotEmpty())

        val piece = phone.value("agenda:1")!!
        phone.putValue("agenda:1", null, piece.dropLast(10))
        assertNull(kept())
        phone.putValue("agenda:1", null, piece)
        phone.putValue("agenda", null, phone.value("agenda")!!.replace("\"format\":1", "\"format\":0"))
        assertNull(kept())
        phone.putValue("agenda", null, "{")
        assertNull(kept())
    }
}
