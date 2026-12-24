package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

private const val ID = "7d0c3f9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f"

private fun share(id: String, permission: String) =
    """{"id":"$id","kind":"user","email":"$id@exemple.ch","name":null,"permission":"$permission","status":"active"}"""

private fun invitation(key: String, status: String) =
    """{"key":"$key","uid":"u-$key","recurrenceId":null,"sequence":0,"source":"mail","status":"$status","answeredAt":null,
       "summary":"Point $key","location":null,"description":null,"allDay":false,"start":"2026-12-30T10:00:00.000Z",
       "end":"2026-12-30T11:00:00.000Z","timezone":null,"isRecurring":false,"organizer":{"name":null,"email":"o@exemple.ch"},
       "invitedAs":"a@exemple.ch","messageId":null,"messageIds":[],"accountId":null,"accountEmail":null,"accountName":null,
       "eventId":null,"calendarId":null,"readOnly":false,"verified":true,"conflicts":[]}"""

/**
 * A later server may send a word an enumeration of the contract does not have: three real answers, read as the app
 * reads them (the generated API, through the real converter). Before [decodeLenient], each of the first two was a
 * SerializationException, which counts as « no server »: every item was lost for one new word.
 */
class LaterServerTest {
    @Test
    fun `a share list keeps the shares it knows when one has a new permission`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(200, """{"shares":[${share("a", "read")},${share("b", "admin")},${share("c", "write")}],"publicLink":null}""")
            val shares = mock.api<CalendarApi>().calendarListShares("cal-1").bodyOrThrow().shares
            // The one the app cannot name is left out; none is read as « read » or « write ».
            assertEquals(listOf("a", "c"), shares.map { it.id })
        }
    }

    @Test
    fun `an invitation with a new state is not shown as waiting, the others are`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(
                200,
                """{"invitations":[${invitation("k1", "NEEDS-ACTION")},${invitation("k2", "SNOOZED")},${invitation("k3", "NEEDS-ACTION")}],
                    "answered":[${invitation("k4", "ACCEPTED")},${invitation("k5", "WITHDRAWN")}]}""",
            )
            val answer = mock.api<CalendarApi>().calendarListInvitations().bodyOrThrow()
            assertEquals(listOf("k1", "k3"), answer.invitations.map { it.key })
            assertEquals(listOf("k4"), answer.answered.map { it.key })
        }
    }

    @Test
    fun `an answer that is itself unreadable still fails, nothing is invented`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(200, """{"enabled":true,"source":"cloud","instance":null,"provider":null,"model":null,"baseUrl":null,"hasKey":false,"translateTo":"fr","providers":[]}""")
            assertThrows<kotlinx.serialization.SerializationException> { mock.api<io.selfhostr.plimail.api.endpoints.AiApi>().aiGetSettings().bodyOrThrow() }
        }
    }

    @Test
    fun `a known answer is read as before`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(200, """{"shares":[${share("a", "read")}],"publicLink":null}""")
            val shares = mock.api<CalendarApi>().calendarListShares("cal-1").bodyOrThrow().shares
            assertEquals(1, shares.size)
            assertTrue(shares.single().permission.value == "read")
        }
    }
}
