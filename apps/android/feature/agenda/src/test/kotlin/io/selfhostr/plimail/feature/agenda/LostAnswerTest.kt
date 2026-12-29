package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.CalendarDeleteEventRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.DiskMoveFiles
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveFiles
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.NetworkModule
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.UnfinishedMoves
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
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
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.UnknownHostException
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** A calendar server that keeps what it is sent, and may act without answering, or lose the request. */
class LostAnswerTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private enum class Way { Answers, ActsInSilence, Loses, Refuses, Busy }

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

    /** A server that takes the key of a creation; an older one ignores it. */
    @Volatile
    private var takesKeys = false

    /** So many creations have no answer, whatever the [way]. */
    private val silent = AtomicInteger()
    private val keys = CopyOnWriteArrayList<String?>()

    /** So many answers to an event are written and have no answer. */
    private val lostReplies = AtomicInteger()

    /** `auth.me` cannot be read. */
    @Volatile
    private var meFails = false
    private val byKey = ConcurrentHashMap<String, Pair<String, JsonObject>>()
    private var unsureOfMail = false

    @Volatile
    private var failReminders = false

    /** What happens on the server just before the next request of this method. */
    @Volatile
    private var meanwhile: Pair<String, () -> Unit>? = null

    /** An older server refuses a change of account without a code. */
    private var saysOtherAccount = true

    /** So many creations never leave the phone. */
    private val offline = AtomicInteger()

    /** The answer to each creation, when it is a refusal. */
    @Volatile
    private var refusesCreation: String? = null

    /** What each write says of its mail. */
    @Volatile
    private var mail = ""

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val body = request.body.readUtf8().takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }
                val method = request.method!!
                calls += Triple(method, path, body)
                if (path == "/api/auth/me" && meFails) return json("""{"error":"x"}""", 500)
                if (method == "GET" && reads && path.endsWith("/reminders")) {
                    return if (events.containsKey(path.split('/')[4])) json("""{"reminders":[]}""") else json("""{"error":"Event not found"}""", 404)
                }
                if (method == "GET") return if (reads) json(read(request)) else silence()
                meanwhile?.takeIf { it.first == method }?.let {
                    meanwhile = null
                    it.second()
                }
                val now = way
                if (now == Way.Refuses) return json("""{"error":"Invalid dates"}""", 400)
                if (now == Way.Loses) return silence()
                if (now == Way.Busy) return json("""{"error":"An answer is being sent","code":"busy"}""", 409)
                val creates = method == "POST" && path == "/api/calendar/events"
                val key = request.getHeader("X-Idempotency-Key")
                if (creates) keys += key
                refusesCreation?.takeIf { creates }?.let { return json(it, 400) }
                val answer = if (creates && takesKeys && key != null) once(key, body!!) else act(method, path, body)
                if (path.endsWith("/e-jeudi/reply") && lostReplies.getAndUpdate { maxOf(0, it - 1) } > 0) return silence()
                val silent = creates && silent.getAndUpdate { maxOf(0, it - 1) } > 0
                return if (silent || now == Way.ActsInSilence) silence() else answer
            }
        }
    }

    /** specs/api/calendar.md#create-keys. */
    private fun once(key: String, body: JsonObject): MockResponse {
        val (id, content) = byKey[key] ?: return act("POST", "/api/calendar/events", body).also { byKey[key] = "new-${events.size - 1}" to body }
        return when {
            !events.containsKey(id) -> json("""{"error":"x","code":"create_gone"}""", 409)
            content != body -> json("""{"error":"x","code":"create_changed","id":"$id"}""", 409)
            else -> json("""{"ok":true,"eventId":"$id"${if (unsureOfMail) CHECK_SENT else ""}}""")
        }
    }

    /** A sync gives the only event another id. */
    private fun renamed() {
        val old = events.keys.single()
        events["moved"] = events.remove(old)!!
        byKey.replaceAll { _, made -> if (made.first == old) "moved" to made.second else made }
    }

    /** On the server for its first form, without the phone knowing; the form says something else now. */
    private fun arrivedThenChanged(change: (EditorState) -> EditorState = { it.copy(title = "Point budget") }) {
        takesKeys = true
        form { it.copy(attendees = listOf("lea@example.com")) }
        assertEquals(AgendaError.EventNoAnswer, save(Way.ActsInSilence))
        vm.updateEditor(change)
        keys.clear()
    }

    private fun silence() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun json(body: String, status: Int = 200) =
        MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    private fun read(request: RecordedRequest): String = when (request.requestUrl!!.encodedPath) {
        "/api/auth/me" -> me()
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

    private fun me() = """{"user":{"id":"u1","username":"alice","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
        "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false${if (takesKeys) ""","createKeys":true""" else ""}}}"""

    private fun at(event: JsonObject, key: String): Instant = event[key]!!.jsonPrimitive.content.let {
        if (it.length == 10) LocalDate.parse(it).atStartOfDay(zone).toInstant() else Instant.parse(it)
    }

    private fun act(method: String, path: String, body: JsonObject?): MockResponse {
        val id = path.removePrefix("/api/calendar/events/").substringBefore('/')
        return when {
            method in setOf("PUT", "DELETE") && !events.containsKey(id) -> json("""{"error":"Event not found"}""", 404)
            failReminders && path.endsWith("/reminders") -> json("""{"error":"x"}""", 400)
            method == "POST" && path == "/api/calendar/events" -> {
                val new = "new-${events.size}"
                events[new] = stored(new, body!!)
                json("""{"ok":true,"eventId":"$new"$mail}""")
            }
            method == "POST" && path == "/api/calendar/invitations/reply" -> {
                answered += body!!["uid"]!!.jsonPrimitive.content to body["status"]!!.jsonPrimitive.content
                json("""{"ok":true$mail}""")
            }
            path.endsWith("/reply") -> {
                events[id] = JsonObject(events[id]!! + ("myStatus" to body!!["status"]!!))
                json("""{"ok":true$mail}""")
            }
            method == "PATCH" -> {
                val old = events[id] ?: return json("""{"error":"Event not found"}""", 404)
                if (body?.text("calendarId")?.let { (it == "c-home") != (old.text("calendarId") == "c-home") } == true) {
                    return json("""{"error":"x"${if (saysOtherAccount) ""","code":"other_account"""" else ""}}""", 400)
                }
                events[id] = JsonObject(old + if ("allDay" in body!!) stored(id, body) else body.filterKeys(old::containsKey))
                json("""{"ok":true$mail}""")
            }
            method == "DELETE" -> json("""{"ok":true$mail}""").also { events.remove(id) }
            else -> json("""{"ok":true$mail}""")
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

    private val sometimesOffline by lazy {
        val api = mock.api<CalendarApi>()
        object : CalendarApi by api {
            override suspend fun calendarCreateEvent(createEventBody: CreateEventBody, xIdempotencyKey: String?) =
                if (offline.getAndUpdate { maxOf(0, it - 1) } > 0) throw UnknownHostException("off") else killedAt("POST") { api.calendarCreateEvent(createEventBody, xIdempotencyKey) }

            override suspend fun calendarDeleteEvent(eventId: String, calendarDeleteEventRequest: CalendarDeleteEventRequest, scope: String?, recurrenceId: String?) =
                killedAt("DELETE") { api.calendarDeleteEvent(eventId, calendarDeleteEventRequest, scope, recurrenceId) }
        }
    }

    /** The app ends at the next call of this method: before it leaves the phone (false), or as its answer comes (true). */
    @Volatile
    private var kill: Pair<String, Boolean>? = null

    @Volatile
    private var killed = false

    /** Nothing goes on in a process that ended. */
    private suspend fun <T> killedAt(method: String, call: suspend () -> T): T {
        val (at, sent) = kill ?: return call()
        // The key of the original is asked for before the delete, by a creation too.
        if (at != method || method == "POST" && calls.none { it.first == "DELETE" }) return call()
        if (sent) call()
        killed = true
        awaitCancellation()
    }

    @TempDir
    lateinit var dir: File
    private val disk by lazy { DiskMoveFiles(dir) }
    private var full = false
    private val kept by lazy {
        KeptMoves(object : MoveFiles by disk {
            override fun write(owner: String, id: String, text: String) = !full && disk.write(owner, id, text)
        })
    }
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current)
        .apply { signedIn(StoredSession(mock.server.url("/").toString(), "t", "d", "alice")) }

    /** As the application does, once it is in front. */
    private val resumer by lazy {
        val lock = AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept)
        MoveResumer(
            kept, sessions, lock, NetworkModule.createKeys(mock.api<AuthApi>()), CreateTimes(0, listOf(0, 0)),
            setOf(EventMoves(sometimesOffline, notices) { rescheduled++ }), scope,
        ).also {
            it.follow(scope)
            it.onScreen(true)
        }
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val moves by lazy { UnfinishedMoves() }
    private val notices = AgendaNotices()
    private val screens = ViewModelStore()
    private val vm by lazy { agenda().also { screens.put("agenda", it) } }

    private fun agenda(): AgendaViewModel {
        val clock = AgendaClock { Fixtures.now.withZoneSameInstant(zone) }
        val auth = mock.api<AuthApi>()
        return AgendaViewModel(
            sometimesOffline, clock, InMemoryAgendaViewStore(), { rescheduled++ }, ServerWorkingHoursRepository(auth),
            createKeys = NetworkModule.createKeys(auth), createTimes = CreateTimes(0, listOf(0, 0)), moves = moves, notices = notices, kept = kept, resumer = resumer,
        ).also {
            it.undoWindowMs = Long.MAX_VALUE
            // The reads of the agenda are counted.
            it.readsAhead = false
        }
    }

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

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

    // ---- On a server that takes a key --------------------------------------------------------------------

    private fun reads(path: String) = calls.count { it.first == "GET" && it.second == path }

    @Test
    fun `with a key, a lost answer is asked for again at once and nothing is looked for`() {
        takesKeys = true
        silent.set(1)
        form { it.copy(attendees = listOf("lea@example.com")) }
        val before = reads("/api/calendar/events") to reads("/api/calendar/calendars")
        assertNull(save(Way.Answers))
        assertEquals(1, events.size)
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
        assertNotNull(keys.first())
        // The agenda is read once, after the event.
        eventually { reads("/api/calendar/events") > before.first }
        assertEquals(before.first + 1 to before.second, reads("/api/calendar/events") to reads("/api/calendar/calendars"))
    }

    @Test
    fun `with a key, no answer at all is said, and the next save goes with the same key`() {
        takesKeys = true
        form()
        assertEquals(AgendaError.EventNoAnswer, save(Way.ActsInSilence))
        assertEquals(3, keys.size)
        assertNull(save(Way.Answers))
        assertEquals(1, keys.toSet().size)
        assertEquals(1, events.size)
        assertTrue(calls.none { it.first == "PATCH" })
    }

    @Test
    fun `with a key, a form changed after the event arrived changes that event, guests taken away too`() {
        takesKeys = true
        form { it.copy(attendees = listOf("lea@example.com"), reminders = listOf(EventReminder.Before(10))) }
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(title = "Point budget", attendees = emptyList()) }
        assertNull(save(Way.Answers))
        val patch = sent("PATCH", "/api/calendar/events/new-0").single()
        assertEquals("Point budget", patch.text("summary"))
        assertEquals(0, patch["attendees"]!!.jsonArray.size)
        assertEquals(1, sent("PUT", "/api/calendar/events/new-0/reminders").single()["reminders"]!!.jsonArray.size)
        assertEquals(1, events.size)
    }

    @Test
    fun `with a key, an event that arrived in another account is taken away, and the second one has another key`() {
        takesKeys = true
        form()
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(calendarId = "c-home") }
        assertNull(save(Way.Answers))
        assertEquals(1, calls.count { it.first == "DELETE" })
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertNotEquals(keys.first(), keys.last())
    }

    @Test
    fun `with a key, an event deleted since is said, then made anew`() {
        takesKeys = true
        form()
        save(Way.ActsInSilence)
        events.clear()
        assertEquals(AgendaError.EventDeleted, save(Way.Answers))
        assertEquals("Point projet", vm.state.value.editor!!.title)
        assertNull(save(Way.Answers))
        assertEquals(1, events.size)
        assertNotEquals(keys.first(), keys.last())
    }

    @Test
    fun `guests that may not have been told are said once the form is closed`() {
        takesKeys = true
        silent.set(1)
        unsureOfMail = true
        form { it.copy(attendees = listOf("lea@example.com")) }
        assertNull(save(Way.Answers))
        assertEquals(listOf(AgendaNotice(AgendaNotice.Kind.GuestsUnsure, "Point projet")), until { it.events.isNotEmpty() }.notices)
    }

    @Test
    fun `an older server put back while the form is open is not trusted with the key`() {
        takesKeys = true
        form()
        eventually { reads("/api/auth/me") == 1 }
        takesKeys = false
        assertEquals(AgendaError.EventCannotTell, save(Way.ActsInSilence))
        assertEquals(1, events.size)
        assertEquals(1, keys.size)
    }

    @Test
    fun `an older server gets no key`() {
        form()
        assertNull(save(Way.Answers))
        assertEquals(listOf<String?>(null), keys)
    }

    // ---- A mail that did not go ----------------------------------------------------------------------------

    private fun untold(event: String) = listOf(AgendaNotice(AgendaNotice.Kind.GuestsUntold, event))

    @Test
    fun `an event written without its invitation says so, once, until it is dismissed`() {
        mail = NOT_SENT
        form { it.copy(attendees = listOf("lea@example.com")) }
        assertNull(save(Way.Answers))
        val s = until { it.notices.isNotEmpty() }
        assertEquals(untold("Point projet"), s.notices)
        assertNull(s.error)
        // Reading the agenda again does not take it away.
        vm.refresh()
        assertEquals(untold("Point projet"), until { !it.loading }.notices)
        vm.dismissNotice(s.notices.single())
        assertTrue(vm.state.value.notices.isEmpty())
    }

    @Test
    fun `a change, an answer and a delete whose mail did not go say so`() {
        mail = NOT_SENT
        invited()
        val event = vm.state.value.events.single()
        vm.open(event)
        vm.edit(EditScope.All)
        vm.updateEditor { it.copy(title = "Réunion de rentrée") }
        assertNull(save(Way.Answers))
        assertEquals(untold("Réunion de rentrée"), until { it.notices.isNotEmpty() }.notices)
        vm.dismissNotice(vm.state.value.notices.single())
        vm.answer(event, Answer.Accepted)
        vm.commitPending()
        assertEquals(untold(event.summary), until { it.notices.isNotEmpty() }.notices)
        vm.dismissNotice(vm.state.value.notices.single())
        vm.open(event)
        vm.delete(EditScope.All)
        vm.commitPending()
        assertEquals(untold(event.summary), until { it.notices.isNotEmpty() }.notices)
    }

    @Test
    fun `an answer from the bell whose mail did not go says so`() {
        mail = NOT_SENT
        until { it.invitations.size == 2 && !it.loading && it.loaded != null }
        val s = answerBell(Answer.Accepted, Way.Answers)
        assertEquals(untold(Fixtures.invitations.first { it.uid == "uid-2" }.summary), s.notices)
        assertNull(s.error)
    }

    @Test
    fun `a mail that went says nothing, and makes up for the one before`() {
        form { it.copy(attendees = listOf("lea@example.com"), reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        mail = NOT_SENT
        failReminders = true
        assertEquals(AgendaError.Save, save(Way.Answers))
        assertTrue(vm.state.value.notices.isEmpty())
        failReminders = false
        mail = ""","invitesSent":1"""
        vm.updateEditor { it.copy(title = "Point budget") }
        assertNull(save(Way.Answers))
        assertTrue(vm.state.value.notices.isEmpty())
    }

    @Test
    fun `a form left after its reminders failed still says that the guests were not told`() {
        form { it.copy(attendees = listOf("lea@example.com"), reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        mail = NOT_SENT
        failReminders = true
        save(Way.Answers)
        vm.closeEditor()
        assertEquals(untold("Point projet"), vm.state.value.notices)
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
        until { it.invitations.size == 2 && !it.loading && it.loaded != null }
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
        until { it.invitations.size == 2 && !it.loading && it.loaded != null }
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

    @Test
    fun `an answer to an event met by one still being sent is said, and goes again, whatever the calendar says`() {
        invited()
        // The first one is written, and its mail on its way: it may still fail.
        events["e-jeudi"] = JsonObject(events["e-jeudi"]!! + ("myStatus" to JsonPrimitive("ACCEPTED")))
        val before = eventReads()
        answerEvent(Answer.Accepted, Way.Busy)
        assertEquals("ACCEPTED", until { it.error == AgendaError.AnswerBusy }.events.single().myStatus)
        assertTrue(eventReads() > before)
        answerEvent(Answer.Accepted, Way.Answers)
        eventually { replies(reply).size == 2 }
        assertNull(vm.state.value.error)
    }

    @Test
    fun `an answer to an event without one goes again at once where the server knows who was told`() {
        takesKeys = true
        invited()
        lostReplies.set(1)
        mail = NOT_SENT
        answerEvent(Answer.Accepted, Way.Answers)
        // The calendar has it, which does not say that the organizer was told.
        eventually { replies(reply).size == 2 }
        assertEquals(1, until { it.notices.isNotEmpty() }.notices.size)
        assertNull(vm.state.value.error)
        answerEvent(Answer.Accepted, Way.ActsInSilence)
        assertEquals(AgendaError.Network, until { it.error != null }.error)
        assertEquals(4, replies(reply).size)
        answerEvent(Answer.Accepted, Way.Answers)
        eventually { replies(reply).size == 5 }
    }

    @Test
    fun `an answer without one is not sent again when the server cannot be asked what it is`() {
        takesKeys = true
        invited()
        meFails = true
        answerEvent(Answer.Accepted, Way.ActsInSilence)
        assertEquals(AgendaError.AnswerUnchecked, until { it.error != null }.error)
        answerEvent(Answer.Accepted, Way.Answers)
        assertEquals(AgendaError.AnswerUnchecked, until { it.error != null }.error)
        assertEquals(1, replies(reply).size)
        meFails = false
        answerEvent(Answer.Accepted, Way.Answers)
        eventually { replies(reply).size == 2 }
    }

    @Test
    fun `an answer from the bell without one goes again where the server knows who was told`() {
        takesKeys = true
        until { it.invitations.size == 2 && !it.loading && it.loaded != null }
        assertEquals(AgendaError.Network, answerBell(Answer.Accepted, Way.ActsInSilence).error)
        meFails = true
        assertEquals(AgendaError.AnswerUnchecked, answerBell(Answer.Accepted, Way.Answers).error)
        assertEquals(1, replies("/api/calendar/invitations/reply").size)
        meFails = false
        assertNull(answerBell(Answer.Accepted, Way.Answers).error)
        assertEquals(2, replies("/api/calendar/invitations/reply").size)
    }

    @Test
    fun `an answer to an event met by another one goes the next time`() {
        invited()
        answerEvent(Answer.Accepted, Way.Busy)
        assertEquals("NEEDS-ACTION", until { it.error == AgendaError.AnswerBusy }.events.single().myStatus)
        answerEvent(Answer.Declined, Way.Answers)
        eventually { events["e-jeudi"]!!.text("myStatus") == "DECLINED" }
        assertEquals(listOf<String?>("ACCEPTED", "DECLINED"), replies(reply))
    }

    @Test
    fun `an answer from the bell met by one still being sent is said, and the bell reads again`() {
        until { it.invitations.size == 2 && !it.loading && it.loaded != null }
        val bell = "/api/calendar/invitations"
        val before = reads(bell)
        val s = answerBell(Answer.Accepted, Way.Busy)
        assertEquals(AgendaError.AnswerBusy, s.error)
        assertEquals(before + 1, reads(bell))
        assertEquals(2, s.invitations.size)
        // It got there meanwhile, which does not say that the organizer was told.
        answered += "uid-2" to "ACCEPTED"
        assertEquals(listOf("uid-1"), answerBell(Answer.Accepted, Way.Answers).invitations.map { it.uid })
        assertEquals(2, replies("$bell/reply").size)
    }

    // ---- An event that is no longer under the id it was made with ------------------------------------------

    @Test
    fun `an event a sync gave another id is changed there, and not made twice`() {
        arrivedThenChanged()
        meanwhile = "PATCH" to ::renamed
        assertNull(save(Way.Answers))
        assertEquals(setOf("moved"), events.keys.toSet())
        assertEquals("Point budget", events.getValue("moved").text("summary"))
        assertEquals(1, sent("PATCH", "/api/calendar/events/moved").size)
        assertEquals(1, keys.toSet().size)
    }

    @Test
    fun `an event deleted before its change is said, and only the next save makes another`() {
        arrivedThenChanged()
        meanwhile = "PATCH" to events::clear
        assertEquals(AgendaError.EventDeleted, save(Way.Answers))
        assertTrue(events.isEmpty())
        assertNull(save(Way.Answers))
        assertEquals("Point budget", events.values.single().text("summary"))
        assertNotEquals(keys.first(), keys.last())
    }

    @Test
    fun `a server that takes no key any more is not sent the event again by itself`() {
        arrivedThenChanged()
        meanwhile = "PATCH" to {
            renamed()
            takesKeys = false
        }
        assertEquals(AgendaError.EventCannotTell, save(Way.Answers))
        assertEquals(1, keys.size)
        assertEquals(1, events.size)
        assertNull(save(Way.Answers))
        assertEquals(2, events.size)
    }

    @Test
    fun `an event found without a key, then gone, is not sent again by itself`() {
        form()
        save(Way.ActsInSilence)
        vm.updateEditor { it.copy(title = "Point budget") }
        meanwhile = "PATCH" to ::renamed
        assertEquals(AgendaError.EventCannotTell, save(Way.Answers))
        assertEquals(1, sent("POST").size)
    }

    @Test
    fun `where the event is now, left without an answer, stays a doubt`() {
        arrivedThenChanged()
        meanwhile = "PATCH" to {
            renamed()
            silent.set(3)
        }
        assertEquals(AgendaError.EventNoAnswer, save(Way.Answers))
        assertEquals(4, keys.size)
        assertNull(save(Way.Answers))
        assertEquals(1, keys.toSet().size)
        assertEquals("Point budget", events.values.single().text("summary"))
    }

    @Test
    fun `an event with another id is not left behind in the account it leaves`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to ::renamed
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertEquals(1, calls.count { it.first == "DELETE" && it.second == "/api/calendar/events/moved" })
        assertNotEquals(keys.first(), keys.last())
    }

    @Test
    fun `an event already gone from the account it leaves is made in the other one`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to events::clear
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
    }

    @Test
    fun `reminders refused to an id that changed go to the event where it is`() {
        takesKeys = true
        form { it.copy(reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        meanwhile = "PUT" to ::renamed
        assertNull(save(Way.Answers))
        assertEquals(setOf("moved"), events.keys.toSet())
        assertEquals(2, sent("PUT", "/api/calendar/events/moved/reminders").single()["reminders"]!!.jsonArray.size)
    }

    @Test
    fun `neither a refusal nor a calendar that is not known deletes the event`() {
        takesKeys = true
        form { it.copy(reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        failReminders = true
        assertEquals(AgendaError.Save, save(Way.Answers))
        vm.updateEditor { it.copy(title = "Autre") }
        assertEquals(AgendaError.Save, save(Way.Refuses))
        vm.updateEditor { it.copy(calendarId = "c-unknown") }
        save(Way.Answers)
        assertTrue(calls.none { it.first == "DELETE" })
        assertEquals(1, events.size)
    }

    // ---- An event wanted on another account ----------------------------------------------------------------

    /** "Enregistrer", and the form closed before the end; the answer to the next write of [method] waits for it. */
    private fun saveThenClose(method: String): List<AgendaNotice.Kind> {
        val before = meanwhile?.second
        val closed = CountDownLatch(1)
        meanwhile = method to {
            closed.await(5, TimeUnit.SECONDS)
            before?.invoke()
        }
        way = Way.Answers
        vm.save()
        vm.closeEditor()
        closed.countDown()
        return until { it.notices.isNotEmpty() }.notices.map { it.kind }
    }

    @Test
    fun `a creation cut off after the delete goes again by itself, with one key`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        // Twice without a network, then once without an answer.
        meanwhile = "DELETE" to {
            offline.set(2)
            silent.set(1)
            keys.clear()
        }
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertEquals(1, calls.count { it.first == "DELETE" })
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
    }

    @Test
    fun `deleted and not created again is said, and the next save creates`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { offline.set(3) }
        assertEquals(AgendaError.Network, save(Way.Answers))
        assertEquals(Removed.NotMade, vm.state.value.editor!!.removed)
        assertTrue(events.isEmpty())
        val patches = calls.count { it.first == "PATCH" }
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertEquals(patches, calls.count { it.first == "PATCH" })
    }

    @Test
    fun `a refusal of the creation after the delete keeps its reason, and the key`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { refusesCreation = """{"error":"x","code":"color_unavailable"}""" }
        assertEquals(AgendaError.ColorUnavailable, save(Way.Answers))
        assertEquals(Removed.NotMade, vm.state.value.editor!!.removed)
        keys.clear()
        assertEquals(AgendaError.ColorUnavailable, save(Way.Answers))
        assertEquals(Removed.NotMade, vm.state.value.editor!!.removed)
        refusesCreation = null
        assertNull(save(Way.Answers))
        assertEquals(1, keys.toSet().size)
        assertEquals(2, keys.size)
        assertEquals("c-home", events.values.single().text("calendarId"))
    }

    @Test
    fun `once the form is closed, an event in no calendar is never said to be unchanged`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { refusesCreation = """{"error":"x","code":"color_unavailable"}""" }
        assertEquals(listOf(AgendaNotice.Kind.Removed), saveThenClose("DELETE"))
        assertTrue(vm.state.value.notices.single().lost)
        assertTrue(events.isEmpty())
    }

    @Test
    fun `once the form is closed, a creation without a network is said to be under way, not to be made again`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { offline.set(4) }
        assertEquals(listOf(AgendaNotice.Kind.UnderWay), saveThenClose("DELETE"))
        assertTrue(events.isEmpty())
        runBlocking { resumer.resume().join() }
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertTrue(notices.all.value.isEmpty())
        assertEquals(0, records())
    }

    @Test
    fun `a creation without an answer after the delete is said as such, in the form and out of it`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { silent.set(3) }
        assertEquals(AgendaError.EventNoAnswer, save(Way.Answers))
        assertEquals(Removed.Unsure, vm.state.value.editor!!.removed)
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
        events.clear()
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { silent.set(4) }
        assertEquals(listOf(AgendaNotice.Kind.UnderWay), saveThenClose("DELETE"))
        runBlocking { resumer.resume().join() }
        assertEquals(1, events.size)
        assertEquals(0, records())
    }

    @Test
    fun `a delete without an answer is not said to be done`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { way = Way.Loses }
        assertEquals(listOf(AgendaNotice.Kind.Untouched), saveThenClose("DELETE"))
        assertEquals(1, events.size)
    }

    @Test
    fun `an event that arrived where it is wanted is not deleted for an earlier try on another account`() {
        takesKeys = true
        form { it.copy(attendees = listOf("lea@example.org")) }
        assertEquals(AgendaError.EventNoAnswer, save(Way.Loses))
        vm.updateEditor { it.copy(calendarId = "c-home") }
        assertEquals(AgendaError.EventNoAnswer, save(Way.ActsInSilence))
        vm.updateEditor { it.copy(title = "Point budget") }
        assertNull(save(Way.Answers))
        assertTrue(calls.none { it.first == "DELETE" })
        assertEquals(setOf("new-0"), events.keys.toSet())
        assertEquals("Point budget", events.values.single().text("summary"))
    }

    @Test
    fun `an older server that gives no code has nothing deleted`() {
        saysOtherAccount = false
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        assertEquals(AgendaError.Save, save(Way.Answers))
        assertNull(vm.state.value.editor!!.removed)
        assertTrue(calls.none { it.first == "DELETE" })
        vm.updateEditor { it.copy(calendarId = "c-work") }
        assertNull(save(Way.Answers))
        assertEquals("c-work", events.values.single().text("calendarId"))
    }

    @Test
    fun `back to the first account after a delete without an answer, the event is created again`() {
        for (arrives in listOf(true, false)) {
            events.clear()
            arrivedThenChanged { it.copy(calendarId = "c-home") }
            meanwhile = "DELETE" to { way = if (arrives) Way.ActsInSilence else Way.Loses }
            assertEquals(AgendaError.Network, save(Way.Answers))
            assertNull(vm.state.value.editor!!.removed)
            vm.updateEditor { it.copy(calendarId = "c-work") }
            assertNull(save(Way.Answers), "$arrives")
            assertEquals("c-work", events.values.single().text("calendarId"))
        }
    }

    @Test
    fun `an event kept after all, then deleted by someone else, is said to be deleted`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { way = Way.Loses }
        save(Way.Answers)
        failReminders = true
        vm.updateEditor { it.copy(calendarId = "c-work", reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        assertEquals(AgendaError.Save, save(Way.Answers))
        events.clear()
        vm.updateEditor { it.copy(title = "Autre") }
        assertEquals(AgendaError.EventDeleted, save(Way.Answers))
    }

    // ---- The agenda left in between -----------------------------------------------------------------------

    /** The whole agenda is left while the server is at the next request of [method], which then goes on with [after]. */
    private fun leaveDuring(method: String, after: () -> Unit = {}) {
        val there = CountDownLatch(1)
        val left = CountDownLatch(1)
        meanwhile = method to {
            there.countDown()
            left.await(5, TimeUnit.SECONDS)
            after()
        }
        way = Way.Answers
        vm.save()
        assertTrue(there.await(5, TimeUnit.SECONDS))
        screens.clear()
        left.countDown()
    }

    @Test
    fun `the agenda left between the delete and the creation, the event is created`() {
        arrivedThenChanged { it.copy(calendarId = "c-home", reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        leaveDuring("DELETE") { offline.set(1) }
        eventually { sent("PUT", "/api/calendar/events/new-0/reminders").isNotEmpty() }
        assertEquals("c-home", events.values.single().text("calendarId"))
        eventually { rescheduled == 1 }
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `left before a failure of the creation, the next agenda says it until it is dismissed, and reads again`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        val next = agenda()
        runBlocking { withContext(Dispatchers.Default) { withTimeout(5_000) { next.state.first { it.loaded != null && !it.loading } } } }
        val before = calls.count { it.first == "GET" && it.second == "/api/calendar/events" }
        leaveDuring("DELETE") { refusesCreation = """{"error":"x"}""" }
        eventually { next.state.value.notices.map { it.kind to it.event } == listOf(AgendaNotice.Kind.Removed to "Point projet") }
        assertTrue(next.state.value.notices.single().lost)
        eventually { calls.count { it.first == "GET" && it.second == "/api/calendar/events" } > before }
        next.discard(next.state.value.notices.single())
        eventually { next.state.value.notices.isEmpty() }
    }

    @Test
    fun `left before a creation without an answer, it is asked for again and made once`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        leaveDuring("DELETE") { silent.set(3) }
        eventually { records() == 0 }
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `left before a delete without an answer, the server is asked, and what it says is said`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        leaveDuring("DELETE") { way = Way.Loses }
        eventually { notices.all.value.map { it.kind } == listOf(AgendaNotice.Kind.Untouched) }
    }

    @Test
    fun `an ordinary creation ends with the agenda`() {
        takesKeys = true
        form()
        leaveDuring("POST") { silent.set(1) }
        Thread.sleep(300)
        assertEquals(1, keys.size)
    }

    @Test
    fun `after a sign-out nothing more is sent, nor said`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        resumer
        leaveDuring("DELETE") {
            sessions.signOut()
            moves.forget()
            resumer.forget()
            kept.leave()
        }
        Thread.sleep(300)
        assertTrue(events.isEmpty())
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `a save refused once its person has left is told to nobody`() {
        refusesCreation = """{"error":"x"}"""
        form()
        assertEquals(listOf(AgendaNotice.Kind.SaveFailed), saveThenClose("POST"))
        vm.dismissNotice(vm.state.value.notices.single())
        form()
        val closed = CountDownLatch(1)
        meanwhile = "POST" to {
            closed.await(5, TimeUnit.SECONDS)
            notices.forget()
        }
        vm.save()
        vm.closeEditor()
        closed.countDown()
        eventually { sent("POST").size == 2 }
        Thread.sleep(300)
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `someone else's delete of the event made anew is the only thing said`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        meanwhile = "DELETE" to { silent.set(3) }
        assertEquals(AgendaError.EventNoAnswer, save(Way.Answers))
        events.clear()
        assertEquals(AgendaError.EventDeleted, save(Way.Answers))
        assertNull(vm.state.value.editor!!.removed)
    }

    @Test
    fun `a server that cannot tell of the event made anew is the only thing said`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        calendars = calendars.replace("\"visible\":true", "\"visible\":false")
        meanwhile = "DELETE" to { silent.set(3) }
        assertEquals(AgendaError.EventNoAnswer, save(Way.Answers))
        takesKeys = false
        assertEquals(AgendaError.EventCannotTell, save(Way.Answers))
        assertNull(vm.state.value.editor!!.removed)
    }

    // ---- The app ends in between ---------------------------------------------------------------------------

    /** The next start of the app, with what is on the disk and nothing else. */
    private inner class Restarted {
        val kept = KeptMoves(disk)
        val notices = AgendaNotices()
        val sessions = SessionRepository(InMemorySessionStore(), mock.current)
            .apply { signedIn(StoredSession(mock.server.url("/").toString(), "t", "d", "alice")) }
        val createKeys = NetworkModule.createKeys(mock.api<AuthApi>())
        val times = CreateTimes(0, listOf(0, 0))
        val resumer = MoveResumer(
            kept, sessions, AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept), createKeys, times,
            setOf(EventMoves(mock.api<CalendarApi>(), notices) { rescheduled++ }), TestNetwork(),
        )
        val vm by lazy {
            AgendaViewModel(
                mock.api<CalendarApi>(), AgendaClock { Fixtures.now.withZoneSameInstant(zone) }, InMemoryAgendaViewStore(), {}, ServerWorkingHoursRepository(mock.api<AuthApi>()),
                createKeys = createKeys, createTimes = times, notices = notices, kept = kept, resumer = resumer,
            ).also { screens.put("next", it) }
        }

        fun resume() = runBlocking { resumer.resume().join() }

        /** « Rouvrir », then « Enregistrer ». */
        fun reopenAndSave(change: (EditorState) -> EditorState = { it }): EditorState {
            eventually { vm.state.value.run { loaded != null && calendars.isNotEmpty() } }
            vm.reopen(notices.all.value.single())
            eventually { vm.state.value.editor != null }
            val shown = vm.state.value.editor!!
            vm.updateEditor(change)
            vm.save()
            eventually { vm.state.value.editor == null }
            return shown
        }
    }

    /** The move of an event with all a form can say, cut off at [at]. */
    private fun killed(at: String, answered: Boolean) {
        arrivedThenChanged { it.copy(calendarId = "c-home", title = "Point budget", repeat = Repeat.Weekly, reminders = listOf(EventReminder.Before(10), EventReminder.Before(60))) }
        kill = at to answered
        way = Way.Answers
        vm.save()
        eventually { killed }
        keys.clear()
        calls.clear()
    }

    private fun records() = dir.walk().filter { it.isFile }.count()

    @Test
    fun `killed after the delete, the event is made once at the next start`() {
        killed("DELETE", answered = true)
        assertTrue(events.isEmpty())
        val app = Restarted()
        app.resume()
        assertEquals("c-home" to "Point budget", events.values.single().run { text("calendarId") to text("summary") })
        // The key of the first event, to ask where it is, and the kept one.
        assertEquals(2, keys.toSet().size)
        assertEquals(1, calls.count { it.first == "PUT" && it.second.endsWith("/reminders") })
        assertEquals(0, records())
        assertTrue(app.notices.all.value.isEmpty())
        Restarted().resume()
        assertEquals(1, events.size)
    }

    @Test
    fun `killed as the event is created, it is not made twice`() {
        killed("POST", answered = true)
        val first = byKey.keys.toSet()
        Restarted().resume()
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertEquals(first, byKey.keys.toSet())
        assertEquals(1, keys.size)
        assertEquals(0, records())
    }

    @Test
    fun `killed before the delete, the event stays where it is, and the form opens again`() {
        killed("DELETE", answered = false)
        val app = Restarted()
        app.resume()
        assertEquals("c-work", events.values.single().text("calendarId"))
        assertTrue(keys.isEmpty() && calls.none { it.first == "DELETE" })
        assertEquals(listOf(AgendaNotice.Kind.Untouched to "Point budget"), app.notices.all.value.map { it.kind to it.event })
        val shown = app.reopenAndSave()
        assertNull(shown.removed)
        assertEquals("c-home", events.values.single().text("calendarId"))
        eventually { records() == 0 && app.notices.all.value.isEmpty() }
    }

    @Test
    fun `an event refused once the original is known to be gone opens again as it was, and goes with its key`() {
        killed("POST", answered = false)
        refusesCreation = """{"error":"Invalid dates"}"""
        val app = Restarted()
        app.resume()
        val notice = app.notices.all.value.single()
        assertEquals("Point budget" to true, notice.event to notice.lost)
        val refused = sent("POST").single()
        val key = keys.single()
        refusesCreation = null
        assertTrue(events.isEmpty())
        // Said again at each start, until something is done of it.
        val next = Restarted()
        next.resume()
        assertEquals(listOf(notice), next.notices.all.value)
        val shown = next.reopenAndSave()
        assertNotNull(shown.removed)
        assertEquals("Salle 1" to listOf("lea@example.com"), shown.location to shown.attendees)
        assertEquals(Repeat.Weekly, shown.repeat)
        assertEquals(2, shown.reminders.size)
        assertEquals(refused, sent("POST").last())
        assertEquals(key, keys.last())
        assertEquals("c-home", events.values.single().text("calendarId"))
        eventually { records() == 0 && next.notices.all.value.isEmpty() }
    }

    @Test
    fun `an event this version cannot read opens no form, and can be given up`() {
        killed("POST", answered = false)
        refusesCreation = """{"error":"Invalid dates"}"""
        Restarted().resume()
        val file = dir.walk().single { it.isFile }
        file.writeText(file.readText().replace("\"calendarId\"", "\"other\""))
        val app = Restarted()
        app.resume()
        val notice = app.notices.all.value.single()
        app.vm.reopen(notice)
        eventually { !app.kept.isHeld(notice.move!!) }
        assertNull(app.vm.state.value.editor)
        assertEquals(listOf(notice), app.notices.all.value)
        app.vm.discard(notice)
        eventually { records() == 0 }
    }

    @Test
    fun `an event given up is erased`() {
        killed("POST", answered = false)
        refusesCreation = """{"error":"Invalid dates"}"""
        val app = Restarted()
        app.resume()
        app.vm.discard(app.notices.all.value.single())
        eventually { records() == 0 && app.notices.all.value.isEmpty() }
        assertTrue(events.isEmpty())
    }

    @Test
    fun `what cannot be written on the phone deletes nothing`() {
        arrivedThenChanged { it.copy(calendarId = "c-home") }
        full = true
        assertEquals(AgendaError.Save, save(Way.Answers))
        assertTrue(calls.none { it.first == "DELETE" })
        assertEquals("c-work", events.values.single().text("calendarId"))
        full = false
        assertNull(save(Way.Answers))
        assertEquals("c-home", events.values.single().text("calendarId"))
        assertEquals(0, records())
    }

    @Test
    fun `a series opened again in another zone keeps the one it was typed in, unless its times change`() {
        killed("POST", answered = false)
        refusesCreation = """{"error":"Invalid dates"}"""
        Restarted().resume()
        val first = sent("POST").last()
        refusesCreation = null
        zone = ZoneId.of("Asia/Tokyo")
        val app = Restarted()
        app.resume()
        app.reopenAndSave()
        assertEquals("Europe/Zurich", first.text("timezone"))
        assertEquals(first, sent("POST").last())
    }

    @Test
    fun `an all-day event of several days opens again on the same days`() {
        val day = LocalDate.of(2026, 12, 7)
        val wanted = WantedEvent(CreateEventBody(calendarId = "c-home", summary = "Salon", allDay = true, start = "2026-12-07", end = "2026-12-10"), reminders = emptyList(), minutes = null)
        val editor = wanted.toEditor(zone)
        assertEquals(day to day.plusDays(2), editor.start.toLocalDate() to editor.end.toLocalDate())
    }

    private companion object {
        const val NOT_SENT = ""","inviteError":"Sending is off","inviteErrorCode":"smtp_disabled""""
        const val CHECK_SENT = ""","inviteError":"x","inviteErrorCode":"check_sent""""
    }
}
