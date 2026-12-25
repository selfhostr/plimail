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
private class FakeLive : ChatLive {
    val bus = MutableSharedFlow<LiveEvent>(extraBufferCapacity = 64)

    override fun events() = bus

    override fun sendTyping(conversationId: String, parentId: String?): Boolean = false
}

/** « Répondre » in the thread's view model. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatReplyViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val base = "/api/chat/conversations/$TEAM"
    private val live = FakeLive()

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

    // --- Replies ---

    @Test
    fun `answering shows the bar and the next message carries the id, then the bar goes`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        vm.startReply("m9")
        val s = vm.state.value
        assertEquals("m9", s.replyingTo?.id)
        assertEquals("Omar", s.replyBar!!.authorName)
        assertEquals("Salut", s.replyBar!!.excerpt)
        assertEquals("", s.draft)
        routes.on("POST $base/messages", 201, """{"message":${message("m10", 10, ME, "Noé", "Oui", reply = reply("m9"))}}""")
        vm.onDraft("Oui")
        vm.send()
        val sent = vm.state.until { !it.sending && it.messages.size == 3 }
        assertNull(sent.replyingTo)
        assertEquals("""{"text":"Oui","replyTo":"m9"}""", routes.calls("POST $base/messages").single().body.readUtf8())
        assertEquals("m9", sent.messages.last().replyTo!!.id)
    }

    @Test
    fun `a failed send keeps the bar and the text, the cross takes the bar off`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        vm.startReply("m8")
        routes.on("POST $base/messages", 500, """{"error":"boom"}""")
        vm.onDraft("Oui")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals("m8", s.replyingTo?.id)
        assertEquals("Oui", s.draft)
        vm.cancelReply()
        assertNull(vm.state.value.replyingTo)
        assertEquals("Oui", vm.state.value.draft)
    }

    @Test
    fun `an original that is gone drops the answer's link, keeps the text and says so`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        vm.startReply("m9")
        routes.on("POST $base/messages", 400, """{"error":"x","code":"chat_reply_to_invalid"}""")
        vm.onDraft("Oui")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals(ChatError.ReplyGone, s.notice)
        assertNull(s.replyingTo)
        assertEquals("Oui", s.draft)
    }

    @Test
    fun `the bar shows the original as it is now, deleted included`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        vm.startReply("m9")
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, message("m9", 9, OMAR, "Omar", "", deletedAt = "2026-12-23T10:00:00.000Z", reply = "null")))
        vm.sync()
        val s = vm.state.until { it.messages.last().deleted }
        assertTrue(s.replyBar!!.deleted)
        assertEquals("", s.replyBar!!.excerpt)
    }

    @Test
    fun `a deleted message and a posts channel offer no answer`() = runTest {
        serve(m8, message("m9", 9, OMAR, "Omar", "", deletedAt = "2026-12-23T10:00:00.000Z", reply = "null"))
        val vm = vm()
        open(vm)
        vm.startReply("m9")
        assertNull(vm.state.value.replyingTo)
        assertFalse(vm.state.value.canReply(vm.state.value.messages.last()))
        // A post's replies answer the post itself: nothing to quote.
        val posts = vm("p1")
        routes.on("GET $base/posts/p1", 200, """{"post":${message("p1", 5, OMAR, "Omar", "Annonce", reply = "null")},"replies":[${message("m6", 6, LEA, "Léa", "ok", reply = "null", parentId = "p1")}]}""")
        posts.sync()
        posts.state.until { !it.loading }
        assertFalse(posts.state.value.canReply(posts.state.value.messages.last()))
        posts.startReply("m6")
        assertNull(posts.state.value.replyingTo)
    }

    @Test
    fun `a server that knows no replies gets the older quote in the field`() = runTest {
        serve(message("m9", 9, OMAR, "Omar", "Salut\\nla suite"))
        val vm = vm()
        open(vm)
        vm.onDraft("Oui")
        vm.startReply("m9")
        assertEquals("> Omar: Salut\n\nOui", vm.state.value.draft)
        assertNull(vm.state.value.replyingTo)
        // Answering again replaces the quote instead of piling them up.
        vm.startReply("m9")
        assertEquals("> Omar: Salut\n\nOui", vm.state.value.draft)
    }

    @Test
    fun `a tap on the original of a reply on hand asks the screen to go to it`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        vm.openOriginal("8")
        assertEquals("8", vm.state.value.focusSeq)
        vm.focusHandled()
        assertNull(vm.state.value.focusSeq)
        assertTrue(routes.calls("GET $base/messages").size == 1)
    }

    @Test
    fun `an original not on hand is read around its seq and the thread then waits for the newest`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        routes.reset("GET $base/messages")
        routes.on(
            "GET $base/messages", 200,
            """{"messages":[${message("m2", 2, LEA, "Léa", "Vieux", reply = "null")},${message("m3", 3, LEA, "Léa", "Plus vieux", reply = "null")}],"hasMore":true,"hasBefore":true,"hasAfter":true}""",
        )
        vm.openOriginal("2")
        val s = vm.state.until { it.focusSeq != null }
        assertEquals("2", routes.calls("GET $base/messages").last().requestUrl!!.queryParameter("around"))
        assertEquals(listOf("m2", "m3"), s.messages.map { it.id })
        assertTrue(s.detached)
        assertTrue(s.hasMore)
        // The poll does not put a hole in the page, and nothing is marked read from the middle of the history.
        val reads = routes.calls("GET $base/messages").size
        vm.sync()
        assertEquals(reads, routes.calls("GET $base/messages").size)
        // Reading down: the messages after the last one, until the newest are in.
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, """{"messages":[${message("m4", 4, LEA, "Léa", "Suite", reply = "null")}],"hasMore":false,"hasBefore":true,"hasAfter":false}""")
        // While the jump has not landed (the screen has not said so) nothing newer is read.
        vm.loadNewer()
        kotlinx.coroutines.delay(200)
        assertTrue(vm.state.value.detached)
        assertTrue(routes.calls("GET $base/messages").none { it.requestUrl!!.queryParameter("after") != null })
        vm.focusHandled()
        vm.loadNewer()
        val down = vm.state.until { !it.detached }
        assertEquals("3", routes.calls("GET $base/messages").first { it.requestUrl!!.queryParameter("after") != null }.requestUrl!!.queryParameter("after"))
        assertEquals(listOf("m2", "m3", "m4"), down.messages.map { it.id })
    }

    @Test
    fun `back to the newest drops the old page and reads the newest again`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, """{"messages":[${message("m2", 2, LEA, "Léa", "Vieux", reply = "null")}],"hasMore":true,"hasBefore":true,"hasAfter":true}""")
        vm.openOriginal("2")
        vm.state.until { it.detached }
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9))
        vm.backToLatest()
        val s = vm.state.until { !it.loading && it.messages.size == 2 }
        assertFalse(s.detached)
        assertEquals(listOf("m8", "m9"), s.messages.map { it.id })
    }

    @Test
    fun `an original that the page around it does not hold is said gone`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, """{"messages":[${message("m3", 3, LEA, "Léa", "Autre", reply = "null")}],"hasMore":false,"hasBefore":false,"hasAfter":true}""")
        vm.openOriginal("2")
        val s = vm.state.until { it.notice != null }
        assertEquals(ChatError.OriginalGone, s.notice)
        assertEquals(listOf("m8", "m9"), s.messages.map { it.id })
        assertFalse(s.detached)
    }

    @Test
    fun `the quote of an edit or a delete event updates the replies on hand`() = runTest {
        serve(m8, message("m9", 9, OMAR, "Omar", "Oui", reply = reply("m8", "Bonjour")))
        val vm = vm()
        open(vm)
        backgroundScope.launch(main.dispatcher, start = CoroutineStart.UNDISPATCHED) { vm.follow() }
        live.bus.tryEmit(LiveEvent.Quote(TEAM, """{"id":"m8","seq":"8","authorId":"$LEA","authorName":"Léa","botId":null,"excerpt":"Bonsoir","attachment":null,"deleted":false}"""))
        assertEquals("Bonsoir", vm.state.value.messages.last().replyTo!!.excerpt)
        live.bus.tryEmit(LiveEvent.Quote(TEAM, """{"id":"m8","seq":"8","authorId":"$LEA","authorName":"Léa","botId":null,"excerpt":"","attachment":null,"deleted":true}"""))
        assertTrue(vm.state.value.messages.last().replyTo!!.deleted)
        // Another conversation's event is none of this thread's business.
        live.bus.tryEmit(LiveEvent.Quote("other", """{"id":"m8","seq":"8","authorName":"x","excerpt":"zzz"}"""))
        assertTrue(vm.state.value.messages.last().replyTo!!.deleted)
    }

    // --- Once ---

    private val oui = message("m10", 10, ME, "Noé", "Oui", reply = "null")

    @Test
    fun `an answer lost on a kept connection is not a second message, and the first one is found`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        // The server took it, then the connection dropped: OkHttp would send it again by itself.
        routes.on("POST $base/messages", 0, "")
        routes.on("POST $base/messages", 201, """{"message":${message("m11", 11, ME, "Noé", "Oui", reply = "null")}}""")
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, oui))
        vm.onDraft("Oui")
        vm.send()
        val s = vm.state.until { !it.sending && it.draft.isEmpty() }
        assertEquals(1, routes.calls("POST $base/messages").size)
        assertEquals(listOf("m8", "m9", "m10"), s.messages.map { it.id })
        assertNull(s.notice)
    }

    @Test
    fun `a text corrected after a lost answer waits when the first one had arrived, and goes at once when it had not`() = runTest {
        for (there in listOf(true, false)) {
            routes.reset("POST $base/messages")
            routes.reset("GET $base/messages")
            serve(m8, m9)
            val vm = vm()
            open(vm)
            val before = routes.calls("POST $base/messages").size
            routes.on("POST $base/messages", 0, "")
            routes.reset("GET $base/messages")
            routes.on("GET $base/messages", 500, """{"error":"boom"}""")
            vm.onDraft("Oui")
            vm.send()
            vm.state.until { !it.sending && it.notice != null }
            vm.onDraft("Non")
            // The server still cannot say: the correction does not go either.
            vm.send()
            vm.state.until { !it.sending && it.notice != null }
            assertEquals(before + 1, routes.calls("POST $base/messages").size)
            routes.reset("POST $base/messages")
            routes.on("POST $base/messages", 201, """{"message":${message("m11", 11, ME, "Noé", "Non")}}""")
            routes.reset("GET $base/messages")
            routes.on("GET $base/messages", 200, if (there) page(m8, m9, oui) else page(m8, m9))
            vm.send()
            if (there) {
                val s = vm.state.until { !it.sending && it.notice == ChatError.EarlierSent }
                assertEquals("Non", s.draft)
                assertTrue(s.messages.any { it.id == "m10" })
                assertEquals(before + 1, routes.calls("POST $base/messages").size)
                vm.send()
            }
            vm.state.until { !it.sending && it.messages.any { m -> m.id == "m11" } }
            assertEquals(before + 2, routes.calls("POST $base/messages").size)
        }
    }

    @Test
    fun `a second tap after a lost answer looks for the message before it sends`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        routes.on("POST $base/messages", 0, "")
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 500, """{"error":"boom"}""")
        vm.onDraft("Oui")
        vm.send()
        vm.state.until { !it.sending && it.notice != null }
        // The server still cannot say: nothing is sent.
        vm.send()
        vm.state.until { !it.sending && it.notice != null }
        assertEquals(1, routes.calls("POST $base/messages").size)
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m8, m9, oui))
        vm.send()
        vm.state.until { !it.sending && it.messages.any { m -> m.id == "m10" } }
        assertEquals(1, routes.calls("POST $base/messages").size)
        assertEquals("", vm.state.value.draft)
    }

    @Test
    fun `a message that never arrived goes with the second tap, and the same words later are a new message`() = runTest {
        serve(m8, m9)
        val vm = vm()
        open(vm)
        routes.on("POST $base/messages", 0, "")
        routes.on("POST $base/messages", 201, """{"message":$oui}""")
        vm.onDraft("Oui")
        vm.send()
        vm.state.until { !it.sending && it.notice != null }
        vm.send()
        vm.state.until { !it.sending && it.messages.size == 3 }
        assertEquals(2, routes.calls("POST $base/messages").size)
        vm.onDraft("Oui")
        vm.send()
        vm.state.until { !it.sending && it.draft.isEmpty() }
        assertEquals(3, routes.calls("POST $base/messages").size)
    }
}
