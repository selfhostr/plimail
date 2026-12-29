package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource
import java.time.LocalDate
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/** An editor closed while it saves, and another one opened before the save ends. */
class TwoEditorsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()

    /** Each write, and each read of reminders, waits for its answer: a status and a body. */
    private class Held(val call: String, val body: JsonObject?) {
        val answer = CompletableFuture<Pair<Int, String>>()
    }

    private val writes = CopyOnWriteArrayList<Held>()
    private val reminderReads = CopyOnWriteArrayList<Held>()

    @Volatile
    private var holdReminders = false

    @Volatile
    private var eventReads = 0

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val body = request.body.readUtf8()
                fun held(all: MutableList<Held>) =
                    Held("${request.method} $path", body.takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }).also(all::add)
                val (status, text) = when {
                    request.method != "GET" -> held(writes).answer.get(10, TimeUnit.SECONDS)
                    path.endsWith("/reminders") -> if (holdReminders) held(reminderReads).answer.get(10, TimeUnit.SECONDS) else 200 to """{"reminders":[]}"""
                    path == "/api/calendar/calendars" -> 200 to Fixtures.CALENDARS
                    path == "/api/calendar/events" -> (200 to Fixtures.EVENTS).also { eventReads++ }
                    else -> 200 to "{}"
                }
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(text)
            }
        }
    }

    private val vm by lazy {
        AgendaViewModel(mock.api<CalendarApi>(), Fixtures.clock, InMemoryAgendaViewStore(), {}, ServerWorkingHoursRepository(mock.api<AuthApi>()), createTimes = CreateTimes(0, listOf(0)))
    }
    private val state get() = vm.state.value

    @AfterEach
    fun close() {
        (writes + reminderReads).forEach { it.answer.complete(200 to "{}") }
        mock.close()
    }

    private fun eventually(what: String, done: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!done() && System.nanoTime() < end) Thread.sleep(5)
        assertTrue(done(), what)
    }

    /** The first editor (Dentiste, or a new event on 14 December), or the second one (Sport, or a new one on 20 December). */
    private fun openEditor(kind: String, second: Boolean) {
        vm.select(LocalDate.of(2026, 12, if (second) 20 else 14))
        if (kind == "edit") {
            vm.open(Fixtures.event(if (second) "e-sport" else "e-dentiste"))
            vm.edit(EditScope.All)
        } else {
            vm.closeDetail()
            vm.newEvent()
        }
        vm.updateEditor { it.copy(title = if (second) "Second" else "Premier") }
    }

    private fun save(count: Int): Held {
        vm.save()
        eventually("write $count") { writes.size == count }
        return writes[count - 1]
    }

    /** Ends the save of the first editor. Refused as a conflict, the agenda reads its events again, as after a success. */
    private fun end(first: Held, fails: Boolean) {
        val before = eventReads
        first.answer.complete(if (fails) 409 to """{"error":"changed","code":"conflict"}""" else 200 to """{"ok":true,"eventId":"new-1"}""")
        eventually("events read again") { eventReads > before && !state.loading }
        Thread.sleep(50)
    }

    @ParameterizedTest(name = "{0} then {1}, the first fails: {2}, the second is saving: {3}")
    @CsvSource(
        "create, create, false, false", "create, create, true, false", "create, create, false, true", "create, create, true, true",
        "edit, create, false, false", "edit, create, true, false", "edit, create, false, true", "edit, create, true, true",
        "create, edit, false, false", "create, edit, true, false", "create, edit, false, true", "create, edit, true, true",
        "edit, edit, false, false", "edit, edit, true, false", "edit, edit, false, true", "edit, edit, true, true",
    )
    fun `the end of a save leaves the editor opened since alone`(a: String, b: String, fails: Boolean, saving: Boolean) {
        eventually("loaded") { state.loaded != null && !state.loading && state.calendars.isNotEmpty() }
        openEditor(a, second = false)
        val first = save(1)
        vm.closeEditor()
        openEditor(b, second = true)
        var second = if (saving) save(2) else null
        val editor = state.editor!!
        val detail = state.detail?.id

        end(first, fails)
        assertEquals(editor, state.editor)
        assertEquals(detail, state.detail?.id)
        assertEquals(LocalDate.of(2026, 12, 20), state.selected)
        assertEquals(if (fails) listOf(AgendaNotice(AgendaNotice.Kind.SaveFailed, "Premier")) else emptyList(), state.notices)

        // What the second one opened with, and its creation, are still its own.
        if (second == null) second = save(2)
        assertEquals(if (b == "edit") "PATCH /api/calendar/events/e-sport" else "POST /api/calendar/events", second.call)
        assertEquals("Second", second.body!!["summary"]!!.jsonPrimitive.content)
        if (b == "edit") assertNull(second.body!!["start"])
        second.answer.complete(200 to """{"ok":true,"eventId":"new-2"}""")
        eventually("the second closes") { state.editor == null }
        assertNull(state.detail)
        assertEquals(2, writes.size)
    }

    @ParameterizedTest
    @CsvSource("create", "edit")
    fun `a save without an answer after its form was closed is said as unsure`(kind: String) {
        eventually("loaded") { state.loaded != null && !state.loading && state.calendars.isNotEmpty() }
        openEditor(kind, second = false)
        val first = save(1)
        vm.closeEditor()
        first.answer.complete(502 to "")
        eventually("said") { state.notices == listOf(AgendaNotice(AgendaNotice.Kind.SaveUnsure, "Premier")) }
        assertNull(state.editor)
    }

    @Test
    fun `a save that fails in its open form is said there only`() {
        eventually("loaded") { state.loaded != null && !state.loading && state.calendars.isNotEmpty() }
        openEditor("create", second = false)
        save(1).answer.complete(400 to """{"error":"Invalid dates"}""")
        eventually("said") { state.editor?.error == AgendaError.Save }
        assertEquals(emptyList<AgendaNotice>(), state.notices)
    }

    @Test
    fun `the end of a save leaves the event opened since on screen`() {
        eventually("loaded") { state.loaded != null && !state.loading && state.calendars.isNotEmpty() }
        openEditor("create", second = false)
        val first = save(1)
        vm.closeEditor()
        vm.select(LocalDate.of(2026, 12, 3))
        vm.open(Fixtures.event("e-sport"))
        end(first, fails = false)
        assertEquals("e-sport", state.detail?.id)
        assertEquals(LocalDate.of(2026, 12, 3), state.selected)
    }

    @Test
    fun `reminders read late fill only the editor that asked`() {
        eventually("loaded") { state.loaded != null && !state.loading && state.calendars.isNotEmpty() }
        holdReminders = true
        openEditor("edit", second = true)
        eventually("first read") { reminderReads.size == 1 }
        vm.closeEditor()
        // The same event again.
        openEditor("edit", second = true)
        eventually("second read") { reminderReads.size == 2 }
        reminderReads[0].answer.complete(200 to """{"reminders":[{"kind":"relative","minutes":99}]}""")
        Thread.sleep(300)
        assertEquals(emptyList<EventReminder>(), state.editor!!.reminders)
        reminderReads[1].answer.complete(200 to """{"reminders":[{"kind":"relative","minutes":5}]}""")
        eventually("its own reminders") { state.editor!!.reminders == listOf(EventReminder.Before(5)) }
    }
}
