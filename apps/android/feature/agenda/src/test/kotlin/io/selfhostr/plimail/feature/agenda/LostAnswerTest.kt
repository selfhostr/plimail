package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/** A calendar server that keeps what it is sent, and may act without answering, or lose the request. */
class LostAnswerTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private enum class Way { Answers, ActsInSilence, Loses, Refuses }

    private val mock = MockServer()
    private val events = ConcurrentHashMap<String, JsonObject>()
    private val calls = CopyOnWriteArrayList<Triple<String, String, JsonObject?>>()
    private val answered = CopyOnWriteArrayList<Pair<String, String>>()

    @Volatile
    private var way = Way.Answers

    @Volatile
    private var reads = true
    private var calendars = Fixtures.CALENDARS
    private var zone: ZoneId = Fixtures.zone

    @Volatile
    private var rescheduled = 0

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val body = request.body.readUtf8().takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }
                val method = request.method!!
                calls += Triple(method, path, body)
                if (method == "GET") return if (reads) json(read(request)) else silence()
                val now = way
                if (now == Way.Refuses) return json("""{"error":"Invalid dates"}""", 400)
                if (now == Way.Loses) return silence()
                val answer = act(method, path, body)
                return if (now == Way.ActsInSilence) silence() else answer
            }
        }
    }

    private fun silence() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun json(body: String, status: Int = 200) =
        MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    private fun read(request: RecordedRequest): String = when (request.requestUrl!!.encodedPath) {
        "/api/calendar/calendars" -> calendars
        "/api/calendar/events" -> {
            val from = Instant.parse(request.requestUrl!!.queryParameter("from"))
            val to = Instant.parse(request.requestUrl!!.queryParameter("to"))
            val hidden = Json.parseToJsonElement(calendars).jsonArray.map { it.jsonObject }
                .filter { it["visible"]!!.jsonPrimitive.content == "false" }.map { it["id"] }
            buildJsonObject {
                put("events", JsonArray(events.values.filter { e ->
                    e["calendarId"] !in hidden && at(e, "start") < to && at(e, "end") >= from
                }))
            }.toString()
        }
        "/api/calendar/invitations" -> {
            val all = Json.parseToJsonElement(Fixtures.INVITATIONS).jsonObject["invitations"]!!.jsonArray.map { it.jsonObject }
            fun of(done: Boolean) = JsonArray(all.mapNotNull { i ->
                val status = answered.lastOrNull { it.first == i["uid"]!!.jsonPrimitive.content }?.second
                if ((status != null) == done) JsonObject(i + ("status" to JsonPrimitive(status ?: "NEEDS-ACTION"))) else null
            })
            buildJsonObject { put("invitations", of(false)); put("answered", of(true)) }.toString()
        }
        else -> "{}"
    }

    private fun at(event: JsonObject, key: String): Instant = event[key]!!.jsonPrimitive.content.let {
        if (it.length == 10) LocalDate.parse(it).atStartOfDay(zone).toInstant() else Instant.parse(it)
    }

    private fun act(method: String, path: String, body: JsonObject?): MockResponse {
        val id = path.removePrefix("/api/calendar/events/").substringBefore('/')
        return when {
            method == "POST" && path == "/api/calendar/events" -> {
                val new = "new-${events.size}"
                events[new] = stored(new, body!!)
                json("""{"ok":true,"eventId":"$new"}""")
            }
            method == "POST" && path == "/api/calendar/invitations/reply" -> {
                answered += body!!["uid"]!!.jsonPrimitive.content to body["status"]!!.jsonPrimitive.content
                json("""{"ok":true}""")
            }
            path.endsWith("/reply") -> {
                events[id] = JsonObject(events[id]!! + ("myStatus" to body!!["status"]!!))
                json("""{"ok":true}""")
            }
            method == "PATCH" -> {
                val old = events[id] ?: return json("""{"error":"Event not found"}""", 404)
                events[id] = JsonObject(old + stored(id, body!!))
                json("""{"ok":true}""")
            }
            method == "DELETE" -> json("""{"ok":true}""").also { events.remove(id) }
            else -> json("""{"ok":true}""")
        }
    }

    /** As the server lists it: instants with milliseconds, the organizer among the guests. */
    private fun stored(id: String, body: JsonObject): JsonObject = buildJsonObject {
        fun text(key: String): JsonElement = body[key]?.takeIf { it !is JsonNull } ?: JsonNull
        val allDay = body["allDay"]!!.jsonPrimitive.content == "true"
        fun time(key: String) = body[key]!!.jsonPrimitive.content.let { if (allDay) it else it.replace("Z", ".000Z") }
        val guests = (body["attendees"] as? JsonArray).orEmpty()
        val series = body["recurrence"] as? JsonObject
        put("id", "$id:")
        put("eventId", id)
        put("calendarId", text("calendarId"))
        put("readOnly", false)
        put("summary", text("summary"))
        put("location", text("location"))
        put("description", text("description"))
        put("allDay", allDay)
        put("start", time("start"))
        put("end", time("end"))
        put("attendees", buildJsonArray {
            if (guests.isNotEmpty()) add(Json.parseToJsonElement("""{"email":"me@example.com","status":"ACCEPTED"}"""))
            guests.forEach { add(JsonObject(it.jsonObject + ("status" to JsonPrimitive("NEEDS-ACTION")))) }
        })
        put("isRecurring", series != null)
        put("recurrence", series?.let { JsonObject(it + ("interval" to JsonPrimitive(1))) } ?: JsonNull)
        put("recurrenceCustom", false)
        put("organizerIsMe", true)
        put("myStatus", JsonNull)
    }

    private val vm by lazy {
        val clock = AgendaClock { Fixtures.now.withZoneSameInstant(zone) }
        AgendaViewModel(mock.api<CalendarApi>(), clock, InMemoryAgendaViewStore(), { rescheduled++ }, ServerWorkingHoursRepository(mock.api<AuthApi>())).also {
            it.undoWindowMs = Long.MAX_VALUE
            it.settleMs = 0
        }
    }

    @AfterEach
    fun close() = mock.close()

    private fun until(done: (AgendaUiState) -> Boolean): AgendaUiState = runBlocking {
        withContext(Dispatchers.Default) { withTimeout(5_000) { vm.state.first(done) } }
    }

    private fun form(change: (EditorState) -> EditorState = { it }) {
        until { !it.loading && it.loaded != null && it.calendars.isNotEmpty() }
        vm.newEvent()
        vm.updateEditor { change(it.copy(title = "Point projet", location = "Salle 1", notes = "Ordre du jour\nDivers")) }
    }

    /** "Enregistrer" with the server going this [way]: the error shown, or null once the form closed. */
    private fun save(way: Way): AgendaError? {
        this.way = way
        vm.save()
        return until { it.editor?.saving != true }.editor?.error
    }

    private fun sent(method: String, path: String = "/api/calendar/events") = calls.filter { it.first == method && it.second == path }.map { it.third!! }

    private fun JsonObject.text(key: String) = this[key]?.jsonPrimitive?.contentOrNull

    // ---- A new event --------------------------------------------------------------------------------------

    @Test
    fun `an event that arrived without an answer is not sent again, and shows`() {
        form()
        assertEquals(AgendaError.Network, save(Way.ActsInSilence))
        assertNull(save(Way.Answers))
        assertEquals(1, sent("POST").size)
        assertNull(vm.state.value.editor)
        assertEquals("new-0", until { it.events.isNotEmpty() }.events.single().eventId)
    }

    @Test
    fun `an event that did not arrive is sent`() {
        form()
        assertEquals(AgendaError.Network, save(Way.Loses))
        assertNull(save(Way.Answers))
        assertEquals(2, sent("POST").size)
        assertEquals(1, events.size)
    }

    @Test
    fun `without a server to ask, nothing is sent and the form stays`() {
        form()
        save(Way.ActsInSilence)
        reads = false
        assertEquals(AgendaError.EventUnchecked, save(Way.Answers))
        assertEquals(1, sent("POST").size)
        assertEquals("Point projet", vm.state.value.editor!!.title)
        reads = true
        assertNull(save(Way.Answers))
        assertEquals(1, sent("POST").size)
    }

    @Test
    fun `an identical event of before is not taken for the one that did not arrive`() {
        form()
        assertNull(save(Way.Answers))
        form()
        assertEquals(AgendaError.Network, save(Way.Loses))
        assertNull(save(Way.Answers))
        assertEquals(2, events.size)
    }

    @Test
    fun `a form changed after the event arrived changes that event`() {
        form { it.copy(attendees = listOf("lea@example.com")) }
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(title = "Point budget", location = "", attendees = it.attendees + "tom@example.com") }
        vm.setStart(vm.state.value.editor!!.start.plusDays(40))
        assertNull(save(Way.Answers))
        assertEquals(1, sent("POST").size)
        val patch = sent("PATCH", "/api/calendar/events/new-0").single()
        assertEquals("Point budget", patch.text("summary"))
        assertEquals(JsonNull, patch["location"])
        assertEquals("all", patch.text("scope"))
        assertEquals(2, patch["attendees"]!!.jsonArray.size)
        assertEquals(1, events.size)
    }

    @Test
    fun `a change without an answer is sent whole again, and back to the first form too`() {
        form()
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(title = "Point budget") }
        assertEquals(AgendaError.Network, save(Way.ActsInSilence))
        vm.updateEditor { it.copy(title = "Point projet") }
        assertNull(save(Way.Answers))
        assertEquals("Point projet", events.values.single().text("summary"))
        // Never any guest: the server is not asked to find who invites.
        assertTrue(calls.filter { it.first == "PATCH" }.none { "attendees" in it.third!! })
    }

    @Test
    fun `an event that arrived in a calendar of another account is taken away before it is created again`() {
        form()
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(calendarId = "c-home") }
        assertNull(save(Way.Answers))
        assertEquals(1, calls.count { it.first == "DELETE" })
        assertEquals("c-home", events.values.single().text("calendarId"))
    }

    @Test
    fun `a refusal is not looked into`() {
        form()
        assertEquals(AgendaError.Save, save(Way.Refuses))
        val before = calls.count { it.second == "/api/calendar/calendars" }
        assertNull(save(Way.Answers))
        assertEquals(before, calls.count { it.second == "/api/calendar/calendars" })
        assertEquals(2, sent("POST").size)
    }

    @Test
    fun `an all-day event, a series and one with guests are found, whatever the zone`() {
        zone = ZoneId.of("Pacific/Auckland")
        val forms = listOf<(EditorState) -> EditorState>(
            { it.copy(allDay = true, end = it.start.plusDays(2)) },
            { it.copy(repeat = Repeat.Weekly) },
            { it.copy(attendees = listOf("lea@example.com", "me@example.com")) },
            { it.copy(end = it.start) },
        )
        forms.forEachIndexed { i, change ->
            form(change)
            assertEquals(AgendaError.Network, save(Way.ActsInSilence), "$i")
            assertNull(save(Way.Answers), "$i")
            assertEquals(i + 1, sent("POST").size, "$i")
        }
    }

    @Test
    fun `a hidden calendar cannot be looked into, which is said once`() {
        calendars = calendars.replaceFirst("\"visible\":true", "\"visible\":false")
        form { it.copy(calendarId = "c-work") }
        assertEquals(AgendaError.Network, save(Way.ActsInSilence))
        assertEquals(AgendaError.EventCannotTell, save(Way.Answers))
        assertEquals(1, sent("POST").size)
        assertNull(save(Way.Answers))
        assertEquals(2, sent("POST").size)
    }

    @Test
    fun `reminders that failed after the event was created do not create it again`() {
        form { it.copy(reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        assertEquals(AgendaError.Network, save(Way.ActsInSilence))
        assertNull(save(Way.Answers))
        assertEquals(1, sent("POST").size)
        assertEquals(2, sent("PUT", "/api/calendar/events/new-0/reminders").single()["reminders"]!!.jsonArray.size)
        assertTrue(calls.none { it.first == "PATCH" })
    }

    @Test
    fun `a form closed without an answer reads the agenda again`() {
        form()
        save(Way.ActsInSilence)
        assertTrue(vm.state.value.events.isEmpty())
        vm.closeEditor()
        assertEquals("Point projet", until { it.events.isNotEmpty() }.events.single().summary)
    }

    // ---- Answers to an invitation ------------------------------------------------------------------------

    private fun replies(path: String) = sent("POST", path).map { it.text("status") }

    private fun answerBell(answer: Answer, way: Way): AgendaUiState {
        this.way = way
        vm.answerInvitation(Fixtures.invitations.first { it.uid == "uid-2" }, answer)
        return until { it.answering == null }
    }

    @Test
    fun `an answer from the bell that arrived is not sent again`() {
        until { it.invitations.size == 2 }
        assertEquals(AgendaError.Network, answerBell(Answer.Accepted, Way.ActsInSilence).error)
        reads = false
        assertEquals(AgendaError.AnswerUnchecked, answerBell(Answer.Accepted, Way.Answers).error)
        reads = true
        val s = answerBell(Answer.Accepted, Way.Answers)
        assertNull(s.error)
        assertEquals(listOf("uid-1"), s.invitations.map { it.uid })
        assertEquals(listOf<String?>("ACCEPTED"), replies("/api/calendar/invitations/reply"))
    }

    @Test
    fun `an answer from the bell that did not arrive, or another one, is sent`() {
        until { it.invitations.size == 2 }
        answerBell(Answer.Accepted, Way.Loses)
        answerBell(Answer.Accepted, Way.ActsInSilence)
        assertNull(answerBell(Answer.Declined, Way.Answers).error)
        assertEquals(listOf<String?>("ACCEPTED", "ACCEPTED", "DECLINED"), replies("/api/calendar/invitations/reply"))
    }

    private val reply = "/api/calendar/events/e-jeudi/reply"

    private fun invited() {
        events["e-jeudi"] = Json.parseToJsonElement(Fixtures.EVENTS).jsonObject["events"]!!.jsonArray.map { it.jsonObject }.first { it.text("id") == "e-jeudi" }
        until { it.events.isNotEmpty() }
    }

    /** Sends the answer to the event without waiting for the undo to end. */
    private fun answerEvent(answer: Answer, way: Way) {
        this.way = way
        vm.dismissError()
        vm.answer(vm.state.value.events.single(), answer)
        vm.commitPending()
    }

    /** For what the state may not say: the calls the server saw. */
    private fun eventually(done: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!done() && System.nanoTime() < end) Thread.sleep(10)
        assertTrue(done())
    }

    private fun eventReads() = calls.count { it.first == "GET" && it.second == "/api/calendar/events" }

    @Test
    fun `an answer to an event that arrived without one is taken as done`() {
        invited()
        val before = eventReads()
        val planned = rescheduled
        answerEvent(Answer.Accepted, Way.ActsInSilence)
        eventually { eventReads() > before && rescheduled > planned }
        assertNull(vm.state.value.error)
        assertEquals("ACCEPTED", vm.state.value.events.single().myStatus)
        assertEquals(1, replies(reply).size)
    }

    @Test
    fun `an answer to an event is looked for before it goes again, another one goes at once`() {
        invited()
        reads = false
        answerEvent(Answer.Accepted, Way.ActsInSilence)
        assertEquals(AgendaError.Network, until { it.error != null }.error)
        answerEvent(Answer.Accepted, Way.Answers)
        assertEquals(AgendaError.AnswerUnchecked, until { it.error != null }.error)
        assertEquals(1, replies(reply).size)
        answerEvent(Answer.Declined, Way.Loses)
        assertEquals(AgendaError.Network, until { it.error != null }.error)
        assertEquals(listOf<String?>("ACCEPTED", "DECLINED"), replies(reply))
        reads = true
        // The server has the first answer, not the last: it goes.
        answerEvent(Answer.Declined, Way.Answers)
        eventually { events["e-jeudi"]!!.text("myStatus") == "DECLINED" }
        assertEquals(3, replies(reply).size)
    }
}
