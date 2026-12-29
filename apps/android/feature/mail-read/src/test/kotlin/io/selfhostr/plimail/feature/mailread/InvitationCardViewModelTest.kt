package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CalendarReplyInvitationRequest
import io.selfhostr.plimail.core.network.CreateKeys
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

    private fun vm(keys: CreateKeys = CreateKeys { false }, reply: () -> okhttp3.mockwebserver.MockResponse): InvitationCardViewModel {
        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = json(200, INVITATION)
        routes.routes["POST /api/calendar/invitations/reply"] = reply
        return InvitationCardViewModel(mock.api<CalendarApi>(), keys).also { it.load(MESSAGE) }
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
    fun `an answer kept without its mail to the organizer says so`() {
        val vm = vm { json(200, """{"ok":true,"inviteError":"Sending is off","inviteErrorCode":"smtp_disabled"}""") }
        vm.settled { it.invitation != null }
        val s = vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertTrue(s.untold)
        assertFalse(s.failed)
        routes.routes[reply] = { json(200, """{"ok":true}""") }
        assertFalse(vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED).untold)
    }

    @Test
    fun `an answer that went into an agenda says nothing more`() {
        val vm = vm { json(200, """{"ok":true,"eventId":"11111111-1111-4111-8111-111111111111","calendarId":"c"}""") }
        vm.settled { it.invitation != null }
        vm.answer(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertEquals(false, vm.settled { !it.busy && routes.calls("POST /api/calendar/invitations/reply").isNotEmpty() }.noCalendar)
    }

    private val reply = "POST /api/calendar/invitations/reply"
    private val silence = okhttp3.mockwebserver.MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun InvitationCardViewModel.send(status: CalendarReplyInvitationRequest.Status): InvitationCardState {
        answer(status)
        return settled { !it.busy }
    }

    @Test
    fun `an answer that arrived without one is looked for, not sent again`() {
        val vm = vm { silence }
        vm.settled { it.invitation != null }
        assertTrue(vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED).failed)

        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = silence
        val unchecked = vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertTrue(unchecked.unchecked)
        assertFalse(unchecked.failed)
        assertEquals(1, routes.calls(reply).size)

        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = json(200, INVITATION.replace("NEEDS-ACTION", "ACCEPTED"))
        val done = vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertFalse(done.failed || done.unchecked)
        assertEquals("ACCEPTED", done.invitation!!.status.value)
        assertEquals(1, routes.calls(reply).size)
    }

    @Test
    fun `an answer met by one still being sent says so, reads again, and goes the next time whatever the calendar says`() {
        val vm = vm { json(409, """{"error":"An answer is being sent","code":"busy"}""") }
        vm.settled { it.invitation != null }
        val s = vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertTrue(s.sending)
        assertFalse(s.failed || s.gone)
        val end = System.nanoTime() + 5_000_000_000
        while (routes.calls("GET /api/calendar/invitations/by-message/$MESSAGE").size < 2 && System.nanoTime() < end) Thread.sleep(5)
        assertEquals(2, routes.calls("GET /api/calendar/invitations/by-message/$MESSAGE").size)
        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = json(200, INVITATION.replace("NEEDS-ACTION", "ACCEPTED"))
        // Written, but the mail under way may have failed: only the server can tell.
        routes.routes[reply] = { json(200, """{"ok":true,"unchanged":true}""") }
        val done = vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertFalse(done.sending || done.failed)
        assertEquals(2, routes.calls(reply).size)
    }

    @Test
    fun `an answer without one goes again where the server knows who was told, and not when it cannot be asked`() {
        var me: () -> Boolean = { throw java.io.IOException() }
        val vm = vm(keys = { me() }) { silence }
        vm.settled { it.invitation != null }
        vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = json(200, INVITATION.replace("NEEDS-ACTION", "ACCEPTED"))
        assertTrue(vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED).unchecked)
        assertEquals(1, routes.calls(reply).size)
        me = { true }
        vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertEquals(2, routes.calls(reply).size)
    }

    @Test
    fun `an answer that did not arrive goes again, and another one goes without a look`() {
        val vm = vm { silence }
        vm.settled { it.invitation != null }
        vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED)
        assertEquals(2, routes.calls(reply).size)
        routes["GET /api/calendar/invitations/by-message/$MESSAGE"] = silence
        vm.send(CalendarReplyInvitationRequest.Status.DECLINED)
        assertEquals(3, routes.calls(reply).size)
    }

    @Test
    fun `a refused answer is not looked into`() {
        val vm = vm { json(400, """{"error":"No sender","code":"no_sender"}""") }
        vm.settled { it.invitation != null }
        repeat(2) { vm.send(CalendarReplyInvitationRequest.Status.ACCEPTED) }
        assertEquals(2, routes.calls(reply).size)
        assertEquals(1, routes.calls("GET /api/calendar/invitations/by-message/$MESSAGE").size)
    }
}
