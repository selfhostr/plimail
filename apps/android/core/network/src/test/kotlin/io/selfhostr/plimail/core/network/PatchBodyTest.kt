package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBodyRecurrence
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** An optional nullable property of a PATCH body is a [Patch]: absent, an explicit `null`, or a value. */
class PatchBodyTest {
    private suspend fun sent(body: UpdateEventBody): JsonObject = MockServer().use { mock ->
        mock.enqueueJson(500, """{"error":"boom"}""")
        mock.api<CalendarApi>().calendarUpdateEvent("ev-1", body)
        val request = mock.server.takeRequest()
        assertEquals("PATCH", request.method)
        Json.parseToJsonElement(request.body.readUtf8()) as JsonObject
    }

    @Test
    fun `absent fields are left out of the PATCH body`() = runTest {
        assertEquals(Json.parseToJsonElement("""{"summary":"Standup"}"""), sent(UpdateEventBody(summary = "Standup")))
    }

    @Test
    fun `Null sends an explicit null that clears the field`() = runTest {
        val body = UpdateEventBody(
            location = Patch.Null,
            description = Patch.Null,
            recurrence = Patch.Null,
            reminderMinutes = Patch.Null,
        )
        assertEquals(
            Json.parseToJsonElement("""{"location":null,"description":null,"recurrence":null,"reminderMinutes":null}"""),
            sent(body),
        )
    }

    @Test
    fun `Value sends the value with its own serializer`() = runTest {
        val body = UpdateEventBody(
            location = Patch.Value("Salle 2"),
            reminderMinutes = Patch.Value(15),
            recurrence = Patch.Value(UpdateEventBodyRecurrence(UpdateEventBodyRecurrence.Freq.WEEKLY, interval = 2)),
        )
        assertEquals(
            Json.parseToJsonElement("""{"location":"Salle 2","recurrence":{"freq":"WEEKLY","interval":2},"reminderMinutes":15}"""),
            sent(body),
        )
    }

    @Test
    fun `absent, null and value mix in one body`() = runTest {
        val body = UpdateEventBody(summary = "Revue", location = Patch.Null, reminderMinutes = Patch.Value(0))
        assertEquals(Json.parseToJsonElement("""{"summary":"Revue","location":null,"reminderMinutes":0}"""), sent(body))
    }

    @Test
    fun `the tree encoder agrees with the wire`() {
        val body = UpdateEventBody(location = Patch.Null, description = Patch.Value("x"))
        assertEquals(
            Json.parseToJsonElement("""{"location":null,"description":"x"}"""),
            PlimailHttp.json.encodeToJsonElement(body),
        )
    }

    @Test
    fun `a body decodes back to the same three states`() {
        val decoded = PlimailHttp.json.decodeFromString(
            UpdateEventBody.serializer(),
            """{"location":null,"reminderMinutes":30}""",
        )
        assertEquals(Patch.Null, decoded.location)
        assertEquals(Patch.Value(30), decoded.reminderMinutes)
        assertEquals(Patch.Absent, decoded.description)
    }

    @Test
    fun `factories map a nullable value to clear or to unchanged`() {
        assertEquals(Patch.Null, Patch.of<String>(null))
        assertEquals(Patch.Value("a"), Patch.of("a"))
        assertEquals(Patch.Absent, Patch.ofNotNull<String>(null))
        assertEquals("a", Patch.ofNotNull("a").valueOrNull)
    }

    @Test
    fun `other bodies keep T or null, and still leave nulls out`() {
        val create = CreateEventBody(calendarId = "cal", summary = "S", start = "2026-12-04", end = "2026-12-05", location = null)
        val out = PlimailHttp.json.encodeToString(CreateEventBody.serializer(), create)
        assertEquals(false, "location" in out, out)
    }
}
