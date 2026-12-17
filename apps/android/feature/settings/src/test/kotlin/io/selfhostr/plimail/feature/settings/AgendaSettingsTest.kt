package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class AgendaSettingsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)

    @AfterEach
    fun close() = mock.close()

    private suspend fun patches(n: Int) = withContext(Dispatchers.Default) {
        withTimeout(5_000) { while (routes.calls("PATCH /api/auth/preferences").size < n) delay(10) }
        // Recorded before it is answered: the answer and its handling, before the next route is set.
        delay(300)
    }

    @Test
    fun `the default reminder is read, written by PATCH, and goes back when the server refuses`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{"eventReminderMinutes":15}""")
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        val vm = AgendaSettingsViewModel(mock.api<AuthApi>())
        assertEquals(DefaultReminder.Min15, vm.state.until { it.reminder != null }.reminder)

        vm.select(DefaultReminder.Day1)
        assertEquals(DefaultReminder.Day1, vm.state.value.reminder)
        patches(1)
        val body = Json.parseToJsonElement(routes.calls("PATCH /api/auth/preferences").single().body.readUtf8()).jsonObject
        assertEquals(setOf("eventReminderMinutes"), body.keys)
        assertEquals(1440, body["eventReminderMinutes"]!!.jsonPrimitive.int)

        // « Aucun » is 0.
        vm.select(DefaultReminder.None)
        patches(2)
        assertEquals(0, Json.parseToJsonElement(routes.calls("PATCH /api/auth/preferences").last().body.readUtf8()).jsonObject["eventReminderMinutes"]!!.jsonPrimitive.int)

        routes.reset("PATCH /api/auth/preferences")
        routes.on("PATCH /api/auth/preferences", 400, """{"error":"boom"}""")
        vm.select(DefaultReminder.Min5)
        val back = vm.state.until { it.error != null }
        assertEquals(DefaultReminder.None, back.reminder)
        assertEquals(SettingsError.Save, back.error)
    }

    @Test
    fun `never set, or not a choice, reads as an hour before`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{}""")
        assertEquals(DefaultReminder.Hour1, AgendaSettingsViewModel(mock.api<AuthApi>()).state.until { it.reminder != null }.reminder)
        assertEquals(DefaultReminder.Hour1, DefaultReminder.of(7))
        assertEquals(listOf(0, 5, 10, 15, 30, 60, 120, 1440), DefaultReminder.entries.map { it.minutes })
    }
}
