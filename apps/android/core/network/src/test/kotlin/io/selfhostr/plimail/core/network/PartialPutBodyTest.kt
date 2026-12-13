package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.TasksApi
import io.selfhostr.plimail.api.models.TasksUpdateTaskRequest
import io.selfhostr.plimail.api.models.TasksUpdateTaskRequestStart
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** `tasks.updateTask` is a PUT that only changes what the body holds: its nullable fields are [Patch] too. */
class PartialPutBodyTest {
    private suspend fun sent(body: TasksUpdateTaskRequest): JsonObject = MockServer().use { mock ->
        mock.enqueueJson(500, """{"error":"boom"}""")
        mock.api<TasksApi>().tasksUpdateTask("t-1", body)
        val request = mock.server.takeRequest()
        assertEquals("PUT", request.method)
        Json.parseToJsonElement(request.body.readUtf8()) as JsonObject
    }

    @Test
    fun `only the etag is sent when nothing changes`() = runTest {
        assertEquals(Json.parseToJsonElement("""{"etag":"e1"}"""), sent(TasksUpdateTaskRequest(etag = "e1")))
    }

    @Test
    fun `Null clears the due date and the notes`() = runTest {
        val body = TasksUpdateTaskRequest(etag = "e1", description = Patch.Null, due = Patch.Null)
        assertEquals(Json.parseToJsonElement("""{"etag":"e1","description":null,"due":null}"""), sent(body))
    }

    @Test
    fun `Value sets the due date`() = runTest {
        val body = TasksUpdateTaskRequest(etag = "e1", due = Patch.Value(TasksUpdateTaskRequestStart("2027-03-12", dateOnly = true)))
        assertEquals(Json.parseToJsonElement("""{"etag":"e1","due":{"value":"2027-03-12","dateOnly":true}}"""), sent(body))
    }
}
