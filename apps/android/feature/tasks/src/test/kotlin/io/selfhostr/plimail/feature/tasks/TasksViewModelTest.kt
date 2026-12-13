package io.selfhostr.plimail.feature.tasks

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.TasksApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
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
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

class TasksViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val requests = CopyOnWriteArrayList<Triple<String, String, String>>()

    /** "METHOD /path" (no query) to (status, body). */
    private val routes = ConcurrentHashMap<String, Pair<Int, String>>(
        mapOf(
            "GET /api/tasks/lists" to (200 to Fixtures.LISTS),
            "GET /api/tasks/lists/work/tasks" to (200 to Fixtures.WORK),
            "GET /api/tasks/lists/home/tasks" to (200 to Fixtures.HOME),
        ),
    )

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += Triple(request.method.orEmpty(), request.requestUrl!!.encodedPath + (request.requestUrl!!.encodedQuery?.let { "?$it" } ?: ""), request.body.readUtf8())
                val (status, body) = routes["${request.method} ${request.requestUrl!!.encodedPath}"] ?: (200 to """{"ok":true}""")
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    private val undo = UndoCenter(CoroutineScope(SupervisorJob() + Dispatchers.IO), windowMs = 300)
    private val clock = TasksClock { ZonedDateTime.of(2027, 3, 10, 9, 0, 0, 0, ZoneId.of("UTC")) }
    private val vm by lazy { TasksViewModel(TasksRepository(mock.api<TasksApi>()), undo, clock) }

    @AfterEach
    fun close() = mock.close()

    private suspend fun until(predicate: (TasksUiState) -> Boolean): TasksUiState {
        var found: TasksUiState? = null
        vm.state.test {
            var s = awaitItem()
            while (!predicate(s)) s = awaitItem()
            found = s
            cancelAndIgnoreRemainingEvents()
        }
        return found!!
    }

    private suspend fun awaitRequest(method: String, path: String): Triple<String, String, String> = withContext(Dispatchers.IO) {
        val deadline = System.currentTimeMillis() + 5_000
        while (System.currentTimeMillis() < deadline) {
            requests.firstOrNull { it.first == method && it.second.startsWith(path) }?.let { return@withContext it }
            Thread.sleep(10)
        }
        throw AssertionError("no $method $path, got ${requests.map { it.first + " " + it.second }}")
    }

    private fun body(request: Triple<String, String, String>): JsonObject = Json.parseToJsonElement(request.third).jsonObject

    @Test
    fun `loads every list and its tasks`() = runTest {
        val s = until { it.loaded }
        assertEquals(listOf("work", "home"), s.lists.map { it.id })
        assertEquals(setOf("t1", "t2", "t3", "t4"), s.tasks.map { it.id }.toSet())
        assertTrue(s.failedLists.isEmpty())
    }

    @Test
    fun `a list that cannot be read is named and the others are kept`() = runTest {
        routes["GET /api/tasks/lists/home/tasks"] = 500 to """{"error":"boom"}"""
        val s = until { it.loaded }
        assertEquals(listOf("Maison"), s.failedLists)
        assertEquals(setOf("t1", "t2", "t4"), s.tasks.map { it.id }.toSet())
    }

    @Test
    fun `rows put open tasks first by due date, and a subtask under its parent`() = runTest {
        val s = until { it.loaded }
        assertEquals(listOf("t2", "t4", "t1"), s.rows.map { it.task.id })
        assertEquals(listOf(false, true, false), s.rows.map { it.indented })
    }

    @Test
    fun `done tasks are hidden until the filter shows them`() = runTest {
        until { it.loaded }
        assertFalse(vm.state.value.rows.any { it.task.done })
        vm.toggleShowDone()
        assertTrue(until { it.showDone }.rows.any { it.task.done })
    }

    @Test
    fun `ticking a repeating task sends complete with its etag and keeps the one the server sends back`() = runTest {
        routes["POST /api/tasks/items/t1/complete"] = 200 to Fixtures.task("t1", "work", "Rapport", due = "2027-03-17", etag = "e2")
        until { it.loaded }
        vm.toggle(vm.state.value.tasks.first { it.id == "t1" })
        val sent = awaitRequest("POST", "/api/tasks/items/t1/complete")
        assertEquals("e1", body(sent)["etag"]!!.jsonPrimitive.content)
        val s = until { it.tasks.first { t -> t.id == "t1" }.etag == "e2" }
        val task = s.tasks.first { it.id == "t1" }
        assertFalse(task.done)
        assertEquals("2027-03-17", task.due!!.value)
        assertNotNull(undo.toast.value)
    }

    @Test
    fun `Annuler after a tick opens the task again and puts back the due date a repeating task moved on`() = runTest {
        routes["POST /api/tasks/items/t1/complete"] = 200 to Fixtures.task("t1", "work", "Rapport", due = "2027-03-17", etag = "e2")
        routes["PUT /api/tasks/items/t1"] = 200 to Fixtures.task("t1", "work", "Rapport", due = "2027-03-12", etag = "e3")
        until { it.loaded }
        vm.toggle(vm.state.value.tasks.first { it.id == "t1" })
        until { it.tasks.first { t -> t.id == "t1" }.etag == "e2" }
        assertTrue(undo.undo())
        val put = awaitRequest("PUT", "/api/tasks/items/t1")
        val json = body(put)
        assertEquals("e2", json["etag"]!!.jsonPrimitive.content)
        assertEquals("NEEDS-ACTION", json["status"]!!.jsonPrimitive.content)
        assertEquals("2027-03-12", json["due"]!!.jsonObject["value"]!!.jsonPrimitive.content)
        until { it.tasks.first { t -> t.id == "t1" }.etag == "e3" }
    }

    @Test
    fun `a task of a read-only list is not ticked`() = runTest {
        until { it.loaded }
        vm.toggle(vm.state.value.tasks.first { it.id == "t3" })
        withContext(Dispatchers.IO) { Thread.sleep(150) }
        assertTrue(requests.none { it.second.contains("/complete") || it.first == "PUT" })
    }

    @Test
    fun `a new task goes to the list shown, with its due day and notes`() = runTest {
        routes["POST /api/tasks/lists/work/tasks"] = 201 to Fixtures.task("t9", "work", "Pain", due = "2027-03-12", etag = "n1")
        until { it.loaded }
        vm.filter("work")
        vm.newTask()
        vm.updateEditor { it.copy(title = "  Pain ", notes = "Complet", due = LocalDate.of(2027, 3, 12)) }
        vm.save()
        val sent = body(awaitRequest("POST", "/api/tasks/lists/work/tasks"))
        assertEquals("Pain", sent["summary"]!!.jsonPrimitive.content)
        assertEquals("Complet", sent["description"]!!.jsonPrimitive.content)
        assertEquals("2027-03-12", sent["due"]!!.jsonObject["value"]!!.jsonPrimitive.content)
        assertEquals(true, sent["due"]!!.jsonObject["dateOnly"]!!.jsonPrimitive.content.toBoolean())
        val s = until { s -> s.tasks.any { it.id == "t9" } && s.editor == null }
        assertEquals("Pain", s.tasks.first { it.id == "t9" }.title)
    }

    @Test
    fun `clearing the due date and the notes sends an explicit null, an unchanged field is not sent`() = runTest {
        routes["PUT /api/tasks/items/t1"] = 200 to Fixtures.task("t1", "work", "Rapport", due = null, etag = "e2")
        until { it.loaded }
        vm.edit(vm.state.value.tasks.first { it.id == "t1" })
        vm.updateEditor { it.copy(due = null, notes = "") }
        vm.save()
        val json = body(awaitRequest("PUT", "/api/tasks/items/t1"))
        assertEquals(JsonNull, json["due"])
        assertEquals(JsonNull, json["description"])
        assertEquals("e1", json["etag"]!!.jsonPrimitive.content)
        assertFalse("summary" in json)
        assertFalse("status" in json)
        until { it.tasks.first { t -> t.id == "t1" }.due == null && it.editor == null }
    }

    @Test
    fun `renaming a task sends the title only`() = runTest {
        routes["PUT /api/tasks/items/t1"] = 200 to Fixtures.task("t1", "work", "Rapport final", due = "2027-03-12", etag = "e2")
        until { it.loaded }
        vm.edit(vm.state.value.tasks.first { it.id == "t1" })
        vm.updateEditor { it.copy(title = "Rapport final") }
        vm.save()
        val json = body(awaitRequest("PUT", "/api/tasks/items/t1"))
        assertEquals("Rapport final", json["summary"]!!.jsonPrimitive.content)
        assertFalse("due" in json)
        assertFalse("description" in json)
    }

    @Test
    fun `a conflict on save closes the editor and reads the lists again`() = runTest {
        routes["PUT /api/tasks/items/t1"] = 409 to """{"error":"etag","code":"conflict"}"""
        until { it.loaded }
        vm.edit(vm.state.value.tasks.first { it.id == "t1" })
        vm.updateEditor { it.copy(title = "Autre") }
        vm.save()
        awaitRequest("PUT", "/api/tasks/items/t1")
        withContext(Dispatchers.IO) {
            val deadline = System.currentTimeMillis() + 5_000
            while (requests.count { it.second == "/api/tasks/lists" } < 2 && System.currentTimeMillis() < deadline) Thread.sleep(10)
        }
        assertEquals(2, requests.count { it.second == "/api/tasks/lists" })
        assertNull(until { it.editor == null }.editor)
    }

    @Test
    fun `a deleted task and its subtasks leave the list at once and the server hears of it after the toast`() = runTest {
        until { it.loaded }
        vm.delete(vm.state.value.tasks.first { it.id == "t2" })
        val s = until { "t2" in it.hidden && "t4" in it.hidden }
        assertEquals(listOf("t1"), s.rows.map { it.task.id })
        assertTrue(requests.none { it.first == "DELETE" })
        val sent = awaitRequest("DELETE", "/api/tasks/items/t2")
        assertTrue(sent.second.endsWith("?etag=e2"), sent.second)
        assertTrue(awaitRequest("DELETE", "/api/tasks/items/t4").second.endsWith("?etag=e4"))
        until { s -> s.tasks.none { it.id == "t2" || it.id == "t4" } && s.hidden.isEmpty() }
    }

    @Test
    fun `Annuler after a delete sends nothing and brings the task back`() = runTest {
        until { it.loaded }
        vm.delete(vm.state.value.tasks.first { it.id == "t1" })
        until { "t1" in it.hidden }
        assertTrue(undo.undo())
        until { it.hidden.isEmpty() }
        withContext(Dispatchers.IO) { Thread.sleep(600) }
        assertTrue(requests.none { it.first == "DELETE" })
        assertTrue(vm.state.value.rows.any { it.task.id == "t1" })
    }
}
