package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.feature.rooms.ChatLive
import io.selfhostr.plimail.feature.rooms.LiveEvent
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private class HeldSocket : ChatLive {
    val bus = MutableSharedFlow<LiveEvent>(extraBufferCapacity = 64)
    override val connected = MutableStateFlow(true)

    override fun events() = bus

    override fun sendTyping(conversationId: String, parentId: String?) = true
}

/** What the socket says keeps the list and the thread current, with fewer requests than the poll made. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatLiveReadsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val live = HeldSocket()
    private val base = "/api/chat/conversations/$TEAM"

    @AfterEach
    fun close() = mock.close()

    /** Real time for the requests on their way: the clock of the test does not wait for them. */
    private suspend fun settle() = withContext(Dispatchers.Default) { delay(250) }

    /** [seconds] of the screen's life, the answers let in as they come. */
    private suspend fun TestScope.live(seconds: Int, each: suspend (Int) -> Unit = {}) = repeat(seconds) {
        each(it)
        advanceTimeBy(1_000)
        withContext(Dispatchers.Default) { delay(15) }
    }

    private fun serveList(unread: Int = 0) {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation(DM, "direct", "Léa", unread = unread, peer = member(LEA, "Léa", "lea"))}]}""")
        routes.on("GET /api/chat/members", 200, """{"members":[${member(LEA, "Léa", "lea")}]}""")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
    }

    private suspend fun TestScope.list(): ChatListViewModel {
        serveList()
        val vm = ChatListViewModel(repository, ChatStrings(you = "Vous"), NoMedia, live)
        vm.sync()
        vm.state.until { !it.loading }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        settle()
        return vm
    }

    @Test
    fun `the list reads its preferences once`() = runTest {
        list()
        // The conversations, the user, the members and the preferences: one each (the preferences were read twice).
        assertEquals(4, routes.requests.size)
    }

    @Test
    fun `a quiet list asks nothing, a message only the conversations and the count`() = runTest {
        val vm = list()
        val before = routes.requests.size
        live(120)
        assertEquals(before, routes.requests.size)
        routes.reset("GET /api/chat/conversations")
        serveList(unread = 1)
        live.bus.emit(LiveEvent.Posted(DM, LEA, null, "m1"))
        vm.state.until { it.rows.single().conversation.unread == 1 }
        settle()
        assertEquals(before + 2, routes.requests.size)
        assertEquals(1, routes.calls("GET /api/chat/members").size)
    }

    @Test
    fun `however much is said, the list asks less than its poll did`() = runTest {
        list()
        val before = routes.requests.size
        val started = testScheduler.currentTime
        live(60) { live.bus.emit(if (it % 2 == 0) LiveEvent.Posted(DM, LEA, null, "m$it") else LiveEvent.Changed(people = true)) }
        settle()
        val asked = routes.requests.size - before
        // The clock of the test also moves while the answers are waited for: what counts is what it says. A poll was five
        // requests at least.
        val polled = (testScheduler.currentTime - started) / ChatListViewModel.POLL_MS * 5
        assertTrue(polled >= 20 && asked in 2..polled.toInt(), "$asked requests, the poll made $polled")
    }

    @Test
    fun `a member's status changes on the row without a request`() = runTest {
        val vm = list()
        val before = routes.requests.size
        live.bus.emit(LiveEvent.Presence(LEA, "away"))
        val s = vm.state.until { it.presence[LEA] == ChatStatus.Away }
        assertEquals(ChatStatus.Away, s.members.single().presence)
        assertEquals(ChatStatus.Away, s.rows.single().conversation.peer?.presence)
        settle()
        assertEquals(before, routes.requests.size)
    }

    private suspend fun TestScope.thread(vararg messages: String): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST $base/read", 200, """{"ok":true}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation(TEAM, "team", "support")}]}""")
        routes.on("GET $base/members", 200, """{"members":[${member(OMAR, "Omar", "omar")}]}""")
        routes.on("GET $base/messages", 200, page(*messages))
        val vm = ChatThreadViewModel(
            SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to "team")),
            repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), live = live,
        )
        vm.sync()
        vm.state.until { !it.loading && it.people.isNotEmpty() }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        settle()
        return vm
    }

    private val m8 = message("m8", 8, OMAR, "Omar", "Bonjour")

    @Test
    fun `reactions and statuses change in place, without a request`() = runTest {
        val vm = thread(m8)
        val before = routes.requests.size
        live.bus.emit(LiveEvent.Reaction(TEAM, "m8", """[{"emoji":"👍","count":2,"me":false,"users":[]}]"""))
        live.bus.emit(LiveEvent.Presence(OMAR, "dnd"))
        val s = vm.state.until { it.presence[OMAR] == ChatStatus.Dnd }
        assertEquals(2, s.messages.single().reactions.single().count)
        settle()
        assertEquals(before, routes.requests.size)
    }

    @Test
    fun `an event reads the thread once, a burst not once each, the user's own message not at all`() = runTest {
        val vm = thread(m8)
        fun reads() = routes.calls("GET $base/messages").size
        val before = reads()
        // Sent from here: the answer of the send had it.
        live.bus.emit(LiveEvent.Posted(TEAM, ME, null, "m8"))
        settle()
        assertEquals(before, reads())
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, message("m9", 9, OMAR, "Omar", "Salut")))
        live.bus.emit(LiveEvent.Posted(TEAM, OMAR, null, "m9"))
        vm.state.until { it.messages.size == 2 }
        settle()
        assertEquals(before + 1, reads())
        repeat(30) { live.bus.emit(LiveEvent.Edited(TEAM)) }
        settle()
        assertTrue(reads() - before - 1 in 1..3, "${reads() - before - 1} reads for 30 events")
        // Written on the user's other device: this one has not seen it.
        val now = reads()
        live.bus.emit(LiveEvent.Posted(TEAM, ME, null, "m10"))
        settle()
        assertEquals(now + 1, reads())
    }

    @Test
    fun `a changed profile reads the members again`() = runTest {
        thread(m8)
        val before = routes.calls("GET $base/members").size
        live.bus.emit(LiveEvent.Changed(people = true))
        settle()
        assertEquals(before + 1, routes.calls("GET $base/members").size)
    }

    private val m9 = message("m9", 9, OMAR, "Omar", "Salut")
    private val m10 = message("m10", 10, OMAR, "Omar", "Vous êtes là ?")
    private val m11 = message("m11", 11, OMAR, "Omar", "Le devis")
    private val mine = message("m12", 12, ME, "Noé", "Oui")

    @Test
    fun `what came while the connection was cut is new, the line goes above the first, the count says how many, own ones are not counted`() = runTest {
        val vm = thread(m8)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, m10, m11, mine))
        live.bus.emit(LiveEvent.Reconnected)
        val s = vm.state.until { it.messages.size == 5 }
        assertEquals("m9", s.newFrom)
        assertEquals(3, s.newCount)
        vm.newSeen()
        assertEquals(null, vm.state.value.newFrom)
        assertEquals(0, vm.state.value.newCount)
    }

    @Test
    fun `the poll that reads before the socket is back marks what came during the cut`() = runTest {
        val vm = thread(m8)
        live.connected.value = false
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, m10))
        vm.sync()
        vm.state.until { it.messages.size == 3 }
        // Then the socket: nothing more to read, and the line stays.
        live.connected.value = true
        live.bus.emit(LiveEvent.Reconnected)
        settle()
        assertEquals("m9", vm.state.value.newFrom)
        assertEquals(2, vm.state.value.newCount)
    }

    @Test
    fun `what comes after a read that failed is new, even if the socket never said it was cut`() = runTest {
        val vm = thread(m8)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 0, "")
        vm.sync()
        settle()
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9))
        vm.sync()
        val s = vm.state.until { it.messages.size == 2 }
        assertEquals("m9", s.newFrom)
        assertEquals(1, s.newCount)
    }

    @Test
    fun `once read again without the socket, what the poll brings is not marked`() = runTest {
        val vm = thread(m8)
        live.connected.value = false
        vm.sync()
        settle()
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9))
        vm.sync()
        val s = vm.state.until { it.messages.size == 2 }
        assertEquals(null, s.newFrom)
        assertEquals(0, s.newCount)
    }

    @Test
    fun `a message that arrives without a cut is not marked as new`() = runTest {
        val vm = thread(m8)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9))
        live.bus.emit(LiveEvent.Posted(TEAM, OMAR, null, "m9"))
        val s = vm.state.until { it.messages.size == 2 }
        assertEquals(null, s.newFrom)
        assertEquals(0, s.newCount)
    }

    @Test
    fun `the line of a thread of answers goes above the first new reply`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST $base/read", 200, """{"ok":true}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation(TEAM, "team", "support")}]}""")
        routes.on("GET $base/members", 200, """{"members":[${member(OMAR, "Omar", "omar")}]}""")
        val post = message("p1", 1, OMAR, "Omar", "Question", reply = "null")
        val r1 = message("r1", 2, OMAR, "Omar", "Une réponse").replace("\"webhook\":false", "\"webhook\":false,\"parentId\":\"p1\"")
        val r2 = message("r2", 3, OMAR, "Omar", "Une autre").replace("\"webhook\":false", "\"webhook\":false,\"parentId\":\"p1\"")
        routes.on("GET $base/posts/p1", 200, """{"post":$post,"replies":[$r1]}""")
        val vm = ChatThreadViewModel(
            SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to "team", "postId" to "p1")),
            repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), live = live,
        )
        vm.sync()
        vm.state.until { !it.loading }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        settle()
        routes.reset("GET $base/posts/p1")
        routes.on("GET $base/posts/p1", 200, """{"post":$post,"replies":[$r1,$r2]}""")
        live.bus.emit(LiveEvent.Reconnected)
        val s = vm.state.until { it.messages.size == 3 }
        assertEquals("r2", s.newFrom)
        assertEquals(1, s.newCount)
    }

    @Test
    fun `the line saying there is no connection goes as soon as the socket is back, and the refused text stays`() = runTest {
        val vm = thread(m8)
        routes.on("POST $base/messages", 0, "")
        vm.onDraft("Bonjour tout le monde")
        vm.send()
        vm.state.until { it.notice == ChatError.Network }
        live.connected.value = false
        live.connected.value = true
        val s = vm.state.until { it.notice == null }
        assertEquals("Bonjour tout le monde", s.draft)
    }

    @Test
    fun `a read that succeeds also takes the line away`() = runTest {
        val vm = thread(m8)
        routes.on("POST $base/messages", 0, "")
        vm.onDraft("Texte")
        vm.send()
        vm.state.until { it.notice == ChatError.Network }
        vm.sync()
        assertEquals("Texte", vm.state.until { it.notice == null }.draft)
    }
}
