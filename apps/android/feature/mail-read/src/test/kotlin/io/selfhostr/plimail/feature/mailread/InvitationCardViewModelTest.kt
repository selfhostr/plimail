package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CalendarReplyInvitationRequest
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private const val INVITATION = """{"invitation":{"key":"k","uid":"u","recurrenceId":null,"sequence":1,"source":"mail","status":"NEEDS-ACTION",
"answeredAt":null,"summary":"Réunion","location":"Salle 2","description":null,"allDay":false,"start":"2026-12-10T09:00:00Z",
"end":"2026-12-10T10:00:00Z","timezone":null,"isRecurring":false,"organizer":{"name":"Camille","email":"camille@exemple.ch"},
"invitedAs":"moi@exemple.ch","messageId":"m","messageIds":["m"],"accountId":"a","accountEmail":"moi@exemple.ch","accountName":"Travail",
"eventId":null,"calendarId":"c","readOnly":false,"verified":true,"conflicts":[],"method":"REQUEST","updated":false,"previousStart":null,"replier":null}}"""

class InvitationCardViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "device-token")
    private val routes = Routes().also { mock.server.dispatcher = it }

    @AfterEach
    fun close() = mock.close()

    private fun vm(reply: () -> okhttp3.mockwebserver.MockResponse): InvitationCardViewModel {
        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = json(200, INVITATION)
        routes.routes["POST /api/calendar/invitations/reply"] = reply
        return InvitationCardViewModel(mock.api<CalendarApi>()).also { it.load(MESSAGE) }
    }

    private fun InvitationCardViewModel.settled(done: (InvitationCardState) -> Boolean) = runBlocking {
        withContext(Dispatchers.Default) { withTimeout(5_000) { state.first(done) } }
    }

    @Test
    fun `an invitation the server calls gone takes the buttons away with its own sentence, not a failure`() {
        val vm = vm { json(404, """{"error":"This invitation is no longer open","code":"gone"}""") }
        vm.settled { it.invitation != null }
        vm.answer(CalendarReplyInvitationRequest.Status.ACCEPTED)
        val s = vm.settled { !it.busy && (it.gone || it.failed) }
        assertTrue(s.gone)
        assertFalse(s.failed)
    }

    @Test
    fun `any other refusal stays the failed answer`() {
        val vm = vm { json(502, """{"error":"Could not send"}""") }
        vm.settled { it.invitation != null }
        vm.answer(CalendarReplyInvitationRequest.Status.ACCEPTED)
        val s = vm.settled { !it.busy && (it.gone || it.failed) }
        assertTrue(s.failed)
        assertFalse(s.gone)
    }

    @Test
    fun `an accepted invitation that no agenda could take says nothing was put in an agenda`() {
        val vm = vm { json(200, """{"ok":true,"noCalendar":true}""") }
        vm.settled { it.invitation != null }
        vm.answer(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertTrue(vm.settled { !it.busy && it.noCalendar }.noCalendar)
    }

    @Test
    fun `an answer that went into an agenda says nothing more`() {
        val vm = vm { json(200, """{"ok":true,"eventId":"11111111-1111-4111-8111-111111111111","calendarId":"c"}""") }
        vm.settled { it.invitation != null }
        vm.answer(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertEquals(false, vm.settled { !it.busy && routes.calls("POST /api/calendar/invitations/reply").isNotEmpty() }.noCalendar)
    }
}
