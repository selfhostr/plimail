package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.feature.rooms.ChatLive
import io.selfhostr.plimail.feature.rooms.LiveEvent
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun last(author: String?) = ChatLastMessage("5", author, "x", "x", "2026-12-17T09:30:00.000Z")

private val team = ChatConversation(TEAM, "team", "support", createdBy = LEA, lastMessage = last(OMAR), lastMessageAt = "2026-12-17T09:30:00.000Z")
private val direct = ChatConversation(DM, "direct", "Léa", lastMessage = last(LEA), lastMessageAt = "2026-12-17T09:30:00.000Z")

/** Who is offered to mark unread, leave and delete (specs/api/chat.md). */
class ChatEndRightsTest {
    @Test
    fun `an older server offers none of the three new ones, deleting a channel stays`() {
        val old = PlimailHttp.json.decodeFromString<ChatFeatures>("""{"gifs":false}""")
        assertFalse(old.conversationActions)
        assertTrue(PlimailHttp.json.decodeFromString<ChatFeatures>("""{"conversationActions":true}""").conversationActions)
        assertFalse(team.canMarkUnread(false, ME))
        assertFalse(team.canLeave(false, false))
        assertFalse(direct.canDeleteDirect(false))
        assertTrue(team.canDelete(LEA, false))
    }

    @Test
    fun `unread is offered when nothing is unread and the last message is someone else's`() {
        assertTrue(team.canMarkUnread(true, ME))
        assertTrue(direct.canMarkUnread(true, ME))
        // A webhook's message has no author: someone else's.
        assertTrue(team.copy(lastMessage = last(null)).canMarkUnread(true, ME))
        assertFalse(team.copy(lastMessage = last(ME)).canMarkUnread(true, ME))
        assertFalse(team.copy(lastMessage = null).canMarkUnread(true, ME))
        assertFalse(team.copy(unread = 1).canMarkUnread(true, ME))
        assertFalse(team.copy(hasNew = true).canMarkUnread(true, ME))
        assertFalse(team.copy(bots = true).canMarkUnread(true, ME))
    }

    @Test
    fun `an admin stays, the bot channel stays, who manages deletes`() {
        assertTrue(team.canLeave(true, false))
        assertFalse(team.canLeave(true, true))
        assertFalse(team.copy(bots = true).canLeave(true, false))
        assertFalse(direct.canLeave(true, false))
        assertTrue(team.canDelete(LEA, false))
        assertTrue(team.canDelete(ME, true))
        assertFalse(team.canDelete(ME, false))
        assertFalse(team.copy(bots = true).canDelete(ME, true))
        assertFalse(direct.canDelete(ME, true))
        assertTrue(direct.canDeleteDirect(true))
        assertFalse(team.canDeleteDirect(true))
    }

    @Test
    fun `marked unread counts one, a muted one shows its dot`() {
        assertEquals(1, team.unreadAgain().unread)
        val muted = team.copy(notifications = NOTIFY_NONE).unreadAgain()
        assertEquals(0, muted.unread)
        assertTrue(muted.hasNew)
    }
}

class RecentChatsGoneTest {
    @Test
    fun `a conversation that left the list is told, a late answer brings nothing back`() = runTest {
        val recents = RecentChats()
        val gone = mutableListOf<String>()
        val job = launch(kotlinx.coroutines.Dispatchers.Unconfined) { recents.gone.collect { gone += it } }
        val early = recents.ask()
        recents.read(recents.turn, conversations = listOf(team, direct), order = recents.ask())
        recents.read(recents.turn, conversations = emptyList(), order = early)
        assertEquals(emptyList<String>(), gone)
        assertEquals(2, recents.known.conversations!!.size)

        val late = recents.ask()
        recents.forget(DM)
        assertEquals(listOf(DM), gone)
        assertEquals(listOf(TEAM), recents.chats.value!!.map { it.id })
        recents.read(recents.turn, conversations = listOf(team, direct), order = late)
        assertEquals(listOf(TEAM), recents.known.conversations!!.map { it.id })

        recents.read(recents.turn, conversations = emptyList(), order = recents.ask())
        assertEquals(listOf(DM, TEAM), gone)
        job.cancel()
    }

    @Test
    fun `an empty direct message the other one opened is not a deletion, another account tells nothing`() = runTest {
        val recents = RecentChats()
        val gone = mutableListOf<String>()
        val job = launch(kotlinx.coroutines.Dispatchers.Unconfined) { recents.gone.collect { gone += it } }
        recents.read(recents.turn, conversations = listOf(direct.copy(lastMessage = null, lastMessageAt = null)), order = recents.ask())
        recents.read(recents.turn, conversations = emptyList(), order = recents.ask())
        recents.read(recents.turn, conversations = listOf(team), order = recents.ask())
        recents.clear()
        recents.read(recents.turn, conversations = emptyList(), order = recents.ask())
        assertEquals(emptyList<String>(), gone)
        job.cancel()
    }
}

private class Socket : ChatLive {
    val bus = MutableSharedFlow<LiveEvent>(extraBufferCapacity = 16)
    override val connected = MutableStateFlow(true)
    override fun events() = bus
    override fun sendTyping(conversationId: String, parentId: String?) = true
}

/** The requests, what the screens show after, and what is dropped. */
class ChatEndViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val list = "GET /api/chat/conversations"
    private val me = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"member","userId":"$ME","features":{"conversationActions":true},"unreadTotal":0}"""

    @AfterEach
    fun close() = mock.close()

    private fun conversations(vararg c: String) = """{"conversations":[${c.joinToString(",")}]}"""

    private val support = conversation(TEAM, "team", "support", lastMessage = lastOf(OMAR, "Omar", "Bonjour"))
    private val lea = conversation(DM, "direct", "Léa", lastMessage = lastOf(LEA, "Léa", "Salut"), peer = member(LEA, "Léa", "lea"))

    private suspend fun listVm(): ChatListViewModel {
        routes.on("GET /api/chat/me", 200, me)
        routes.on(list, 200, conversations(support, lea))
        val vm = ChatListViewModel(repository, ChatStrings(you = "Vous"), NoMedia)
        vm.sync()
        vm.state.until { it.rows.size == 2 }
        return vm
    }

    private fun ChatListViewModel.row(id: String) = state.value.rows.single { it.conversation.id == id }.conversation

    @Test
    fun `leaving, deleting a channel and a direct message ask their routes and take the row away`() = runTest {
        val cases = listOf(
            Triple(ConversationEnd.Leave, "POST /api/chat/teams/$TEAM/leave", TEAM),
            Triple(ConversationEnd.Delete, "DELETE /api/chat/teams/$TEAM", TEAM),
            Triple(ConversationEnd.DeleteDirect, "DELETE /api/chat/directs/$DM", DM),
        )
        val vm = listVm()
        for ((end, route, id) in cases) {
            routes.reset(list)
            routes.on(list, 200, conversations(support, lea))
            vm.sync()
            vm.state.until { it.rows.size == 2 }
            routes.reset(list)
            routes.on(list, 200, conversations(if (id == TEAM) lea else support))
            routes.on(route, 200, """{"ok":true}""")
            vm.end(vm.row(id), end)
            vm.state.until { s -> s.rows.none { it.conversation.id == id } }
            routes.awaitCalls(route)
            assertTrue(repository.known().conversations!!.none { it.id == id })
        }
    }

    @Test
    fun `a refusal keeps the row and says why, one already gone is taken away`() = runTest {
        val vm = listVm()
        routes.on("POST /api/chat/teams/$TEAM/leave", 409, """{"error":"x","code":"chat_admin_stays"}""")
        vm.end(vm.row(TEAM), ConversationEnd.Leave)
        assertEquals(ChatError.AdminStays, vm.state.until { it.notice != null }.notice)
        assertEquals(2, vm.state.value.rows.size)

        routes.on("DELETE /api/chat/directs/$DM", 404, """{"error":"x","code":"chat_not_found"}""")
        routes.reset(list)
        routes.on(list, 200, conversations(support))
        vm.end(vm.row(DM), ConversationEnd.DeleteDirect)
        vm.state.until { s -> s.rows.none { it.conversation.id == DM } }
    }

    @Test
    fun `marked unread stays unread, nothing marks it read, a refusal gives it back`() = runTest {
        val vm = listVm()
        routes.on("POST /api/chat/conversations/$TEAM/unread", 200, """{"ok":true}""")
        routes.reset(list)
        routes.on(list, 200, conversations(conversation(TEAM, "team", "support", unread = 1, lastMessage = lastOf(OMAR, "Omar", "Bonjour")), lea))
        vm.markUnread(vm.row(TEAM))
        assertEquals(1, vm.row(TEAM).unread)
        routes.awaitCalls("POST /api/chat/conversations/$TEAM/unread")
        routes.awaitCalls(list, 2)
        routes.settledCalls(list)
        assertEquals(1, vm.row(TEAM).unread)
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/read").isEmpty())

        routes.on("POST /api/chat/conversations/$DM/unread", 500, """{"error":"boom"}""")
        vm.markUnread(vm.row(DM))
        vm.state.until { it.notice != null }
        assertEquals(0, vm.row(DM).unread)
    }

    private fun thread(kind: String, id: String, live: ChatLive = NoChatLive): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, me)
        routes.on("GET /api/chat/conversations/$id/messages", 200, page(message("m8", 8, LEA, "Léa", "Bonjour", conversation = id)))
        routes.on("POST /api/chat/conversations/$id/read", 200, """{"ok":true}""")
        return ChatThreadViewModel(SavedStateHandle(mapOf("id" to id, "name" to "x", "kind" to kind)), repository, FakeFiles(emptyMap()), NoMedia, NoVoiceCapture, idlePlayback(), live = live)
    }

    @Test
    fun `deleting the open direct message closes it and drops its messages, opened again it is empty`() = runTest {
        routes.on(list, 200, conversations(lea))
        val vm = thread("direct", DM)
        vm.sync()
        vm.state.until { it.messages.isNotEmpty() }
        routes.on("DELETE /api/chat/directs/$DM", 200, """{"ok":true}""")
        vm.deleteDiscussion()
        val closed = vm.state.until { it.closed }
        assertTrue(closed.messages.isEmpty())
        routes.awaitCalls("DELETE /api/chat/directs/$DM")

        routes.reset("GET /api/chat/conversations/$DM/messages")
        val again = thread("direct", DM)
        routes.reset("GET /api/chat/conversations/$DM/messages")
        routes.on("GET /api/chat/conversations/$DM/messages", 500, """{"error":"offline"}""")
        again.sync()
        assertTrue(again.state.until { !it.loading }.messages.isEmpty())
    }

    @Test
    fun `deleted on another device, the open conversation closes at the conversations event`() = runTest {
        routes.on(list, 200, conversations(lea))
        val socket = Socket()
        val vm = thread("direct", DM, socket)
        val following = launch { vm.follow() }
        vm.sync()
        vm.state.until { it.messages.isNotEmpty() }
        repository.conversations()
        socket.bus.subscribed()
        routes.reset(list)
        routes.on(list, 200, conversations())
        socket.bus.emit(LiveEvent.Changed(people = false))
        assertTrue(vm.state.until { it.closed }.messages.isEmpty())
        following.cancel()
    }

    @Test
    fun `the group page leaves for a member, never for an admin nor the bot channel`() = runTest {
        fun page(meBody: String, conversation: String): GroupInfoViewModel {
            routes.reset("GET /api/chat/me")
            routes.reset(list)
            routes.on("GET /api/chat/me", 200, meBody)
            routes.on(list, 200, conversations(conversation))
            routes.on("GET /api/chat/conversations/$TEAM/members", 200, """{"members":[${member(ME, "Nina", "nina")}]}""")
            routes.on("GET /api/chat/members", 200, """{"members":[]}""")
            return GroupInfoViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "support")), ChatRepository(mock.api<ChatApi>()), NoMedia)
        }
        val vm = page(me, support)
        assertTrue(vm.state.until { !it.loading }.canLeave)
        assertFalse(vm.state.value.canDelete)
        routes.on("POST /api/chat/teams/$TEAM/leave", 200, """{"ok":true}""")
        vm.leave()
        vm.state.until { it.deleted }
        routes.awaitCalls("POST /api/chat/teams/$TEAM/leave")

        val admin = page(me.replace("\"member\"", "\"admin\""), support)
        val s = admin.state.until { !it.loading }
        assertFalse(s.canLeave)
        assertTrue(s.canDelete)

        val bot = page(me.replace("\"member\"", "\"admin\""), conversation(TEAM, "team", "bots", bots = true))
        val b = bot.state.until { !it.loading }
        assertFalse(b.canLeave || b.canDelete)
        assertNull(b.error)
    }
}
