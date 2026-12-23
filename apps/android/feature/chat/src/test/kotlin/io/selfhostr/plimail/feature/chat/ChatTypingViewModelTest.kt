package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.feature.rooms.ChatLive
import io.selfhostr.plimail.feature.rooms.LiveEvent
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** The socket of the thread, faked: what the server says, and what the phone said. */
private class TypingFakeLive : ChatLive {
    val bus = MutableSharedFlow<LiveEvent>(extraBufferCapacity = 64)
    val sent = mutableListOf<Pair<String, String?>>()
    var accepts = true

    override fun events() = bus

    override fun sendTyping(conversationId: String, parentId: String?): Boolean = accepts.also { if (it) sent += conversationId to parentId }
}

/** « est en train d'écrire » in the thread's view model. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatTypingViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val base = "/api/chat/conversations/$TEAM"
    private val live = TypingFakeLive()

    @AfterEach
    fun close() = mock.close()

    private fun reply(id: String, excerpt: String = "Salut") =
        """{"id":"$id","seq":"9","authorId":"$OMAR","authorName":"Omar","botId":null,"excerpt":"$excerpt","attachment":null,"deleted":false}"""

    private fun serve(vararg messages: String, conversation: String? = null) {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST $base/read", 200, """{"ok":true}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation ?: conversation(TEAM, "team", "support")}]}""")
        routes.on("GET $base/members", 200, """{"members":[]}""")
        routes.on("GET $base/messages", 200, page(*messages))
    }

    private fun vm(postId: String? = null, direct: Boolean = false): ChatThreadViewModel {
        val args = buildMap<String, Any?> {
            put("id", TEAM); put("name", "support"); put("kind", if (direct) "direct" else "team")
            if (postId != null) put("postId", postId)
        }
        return ChatThreadViewModel(SavedStateHandle(args), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), live = live)
    }

    private suspend fun open(vm: ChatThreadViewModel): ChatThreadUiState = vm.run {
        sync()
        state.until { !it.loading }
    }

    private val m8 = message("m8", 8, LEA, "Léa", "Bonjour", reply = "null")
    private val m9 = message("m9", 9, OMAR, "Omar", "Salut", reply = "null")

    // --- Typing: what the phone says ---

    private fun clockAt(vm: ChatThreadViewModel, now: () -> Long) {
        vm.clock = now
    }

    @Test
    fun `typing is said at most every 4 seconds and only while the screen follows the socket`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        var now = 10_000L
        clockAt(vm) { now }
        // Not on the front: nothing leaves.
        vm.onDraft("B")
        assertTrue(live.sent.isEmpty())
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        vm.onDraft("Bo")
        vm.onDraft("Bon")
        assertEquals(listOf(TEAM to null), live.sent)
        now += 3_999
        vm.onDraft("Bonj")
        assertEquals(1, live.sent.size)
        now += 1
        vm.onDraft("Bonjo")
        assertEquals(2, live.sent.size)
    }

    @Test
    fun `nothing is said for an emptied field, an edit, a bot's command or a text that is only there`() = runTest {
        serve(m8, message("m9", 9, ME, "Noé", "Mon texte", reply = "null"))
        val vm = vm()
        open(vm)
        var now = 0L
        clockAt(vm) { now }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        vm.onDraft("")
        vm.onDraft("   ")
        assertTrue(live.sent.isEmpty())
        // The edit's own text going into the field is not typing, nor what the user changes in it.
        vm.startEdit("m9")
        now += 10_000
        vm.onDraft("Mon texte corrigé")
        assertTrue(live.sent.isEmpty())
        vm.cancelEdit()
        // A shortening is not typing either.
        vm.onDraft("Bonjour")
        assertEquals(1, live.sent.size)
        now += 10_000
        vm.onDraft("Bonjou")
        assertEquals(1, live.sent.size)
    }

    @Test
    fun `in a post the signal names the post, in the list of posts nothing is said`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[{"id":"$TEAM","kind":"team","name":"annonces","unread":0,"mentioned":false,"lastReadSeq":"0","posts":true}]}""")
        routes.on("GET $base/members", 200, """{"members":[]}""")
        routes.on("GET $base/posts/p1", 200, """{"post":${message("p1", 5, OMAR, "Omar", "Annonce", reply = "null")},"replies":[]}""")
        routes.on("GET $base/posts", 200, """{"posts":[],"hasMore":false}""")
        routes.on("GET $base/messages", 200, page())
        val post = vm("p1")
        post.sync()
        post.state.until { !it.loading }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { post.follow() }
        post.onDraft("Merci")
        assertEquals(listOf(TEAM to "p1"), live.sent)
        live.sent.clear()
        val list = ChatThreadViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "annonces", "kind" to "team", "posts" to true)), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), live = live)
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { list.follow() }
        list.onDraft("Un nouveau post")
        assertTrue(live.sent.isEmpty())
    }

    @Test
    fun `a signal the socket could not carry is not counted, and the next key tries again`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        clockAt(vm) { 0L }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.accepts = false
        vm.onDraft("B")
        live.accepts = true
        vm.onDraft("Bo")
        assertEquals(1, live.sent.size)
    }

    // --- Typing: what the phone shows ---

    @Test
    fun `someone typing shows for 7 seconds, and their message takes it off at once`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        assertEquals(TypingLine.One("Léa"), vm.state.value.typingLine)
        main.dispatcher.scheduler.advanceTimeBy(6_900)
        assertEquals(1, vm.state.value.typing.size)
        // A new signal starts the 7 seconds again.
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        main.dispatcher.scheduler.advanceTimeBy(6_900)
        assertEquals(1, vm.state.value.typing.size)
        main.dispatcher.scheduler.advanceTimeBy(200)
        main.dispatcher.scheduler.runCurrent()
        assertTrue(vm.state.value.typing.isEmpty())

        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, OMAR, "Omar"))
        assertEquals(TypingLine.Two("Léa", "Omar"), vm.state.value.typingLine)
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, "u3", "Zoé"))
        assertEquals(TypingLine.Several, vm.state.value.typingLine)
        // A message of Léa (the socket's `message` frame) takes only her off.
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, message("m10", 10, LEA, "Léa", "Voilà", reply = "null")))
        live.bus.tryEmit(LiveEvent.Posted(TEAM, LEA, null))
        assertEquals(listOf(OMAR, "u3"), vm.state.value.typing.map { it.userId })
        // ... and the thread reads it at once.
        vm.state.until { it.messages.size == 3 }
    }

    @Test
    fun `a message the poll brings takes its author off too`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, message("m10", 10, LEA, "Léa", "Voilà", reply = "null")))
        vm.sync()
        vm.state.until { it.messages.size == 3 }
        assertTrue(vm.state.value.typing.isEmpty())
    }

    @Test
    fun `a signal of another conversation, of a post, or of the user themself shows nowhere`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Typing("other", null, LEA, "Léa"))
        live.bus.tryEmit(LiveEvent.Typing(TEAM, "p1", LEA, "Léa"))
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, ME, "Noé"))
        assertTrue(vm.state.value.typing.isEmpty())
    }

    @Test
    fun `inside a post only the signals with its id show`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[{"id":"$TEAM","kind":"team","name":"annonces","unread":0,"mentioned":false,"lastReadSeq":"0","posts":true}]}""")
        routes.on("GET $base/members", 200, """{"members":[]}""")
        routes.on("GET $base/posts/p1", 200, """{"post":${message("p1", 5, OMAR, "Omar", "Annonce", reply = "null")},"replies":[]}""")
        val vm = vm("p1")
        vm.sync()
        vm.state.until { !it.loading }
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        assertTrue(vm.state.value.typing.isEmpty())
        live.bus.tryEmit(LiveEvent.Typing(TEAM, "p1", LEA, "Léa"))
        assertEquals(1, vm.state.value.typing.size)
    }

    @Test
    fun `a reconnection forgets who was typing and reads the thread again, leaving the screen closes the follow`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        val job = backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        val reads = routes.calls("GET $base/messages").size
        live.bus.tryEmit(LiveEvent.Reconnected)
        assertTrue(vm.state.value.typing.isEmpty())
        vm.state.until { routes.calls("GET $base/messages").size > reads }
        live.bus.tryEmit(LiveEvent.Typing(TEAM, null, LEA, "Léa"))
        job.cancel()
        // Off the front: nothing stays on, and nothing is sent.
        assertTrue(vm.state.value.typing.isEmpty())
        vm.onDraft("Salut")
        assertTrue(live.sent.isEmpty())
    }
}
