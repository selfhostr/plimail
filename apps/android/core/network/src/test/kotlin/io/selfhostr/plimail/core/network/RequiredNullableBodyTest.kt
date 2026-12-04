package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.AuthUpdateProfileRequest
import io.selfhostr.plimail.api.models.AuthUpdateRecoveryEmailRequest
import io.selfhostr.plimail.api.models.CalendarSetEventRecurrenceRequest
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/**
 * A required nullable property of a request body goes out as `null`, not left out: the server refuses a body
 * without the key. Optional properties left at their default are still not sent.
 */
class RequiredNullableBodyTest {
    private suspend fun sent(call: suspend (MockServer) -> Unit): Pair<RecordedRequest, JsonElement> = MockServer().use { mock ->
        mock.enqueueJson(500, """{"error":"boom"}""")
        call(mock)
        val request = mock.server.takeRequest()
        request to Json.parseToJsonElement(request.body.readUtf8())
    }

    @Test
    fun `clearing the display name sends displayName null`() = runTest {
        val (request, body) = sent { it.api<AuthApi>().authUpdateProfile(AuthUpdateProfileRequest(displayName = null)) }
        assertEquals("/api/auth/profile", request.path)
        assertEquals(Json.parseToJsonElement("""{"displayName":null}"""), body)
    }

    @Test
    fun `removing the recovery email sends email null and leaves the password out`() = runTest {
        val (_, body) = sent { it.api<AuthApi>().authUpdateRecoveryEmail(AuthUpdateRecoveryEmailRequest(email = null)) }
        assertEquals(Json.parseToJsonElement("""{"email":null}"""), body)
    }

    @Test
    fun `ending a recurrence sends rule null`() = runTest {
        val (request, body) = sent {
            it.api<CalendarApi>().calendarSetEventRecurrence("ev-1", CalendarSetEventRecurrenceRequest(rule = null, scope = "all"))
        }
        assertEquals("PUT", request.method)
        assertEquals(Json.parseToJsonElement("""{"rule":null,"scope":"all"}"""), body)
    }

    @Test
    fun `optional nulls are still left out of a request body`() = runTest {
        val (_, body) = sent {
            it.api<CalendarApi>().calendarCreateEvent(
                CreateEventBody(calendarId = "cal", summary = "S", start = "2026-12-04", end = "2026-12-05", location = null),
            )
        }
        assertEquals(false, "location" in body.toString(), body.toString())
    }

    @Test
    fun `answers still read a missing nullable key as null`() {
        val decoded = PlimailHttp.json.decodeFromString(AuthUpdateProfileRequest.serializer(), "{}")
        assertEquals(null, decoded.displayName)
    }
}
