package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private val strings = ChatStrings(you = "Vous")

class ChatListViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())

    @AfterEach
    fun close() = mock.close()

    private fun conversations(vararg c: String) = """{"conversations":[${c.joinToString(",")}]}"""

    @Test
    fun `without an organisation the list says so and reads nothing else`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_NO_ORG)
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertTrue(s.noOrg)
        assertTrue(s.rows.isEmpty())
        assertFalse(s.empty)
        assertTrue(routes.calls("GET /api/chat/conversations").isEmpty())
    }

    @Test
    fun `teams and directs come with their unread counts and last message`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on(
            "GET /api/chat/conversations",
            200,
            conversations(
                conversation(TEAM, "team", "support", unread = 2),
                conversation(DM, "direct", "Léa Martin", unread = 1, peer = member(LEA, "Léa Martin", "lea")),
            ),
        )
        routes.on("GET /api/chat/conversations/$TEAM/messages", 200, page(message("m1", 5, OMAR, "Omar", "Le serveur est revenu\\nmerci")))
        routes.on("GET /api/chat/conversations/$DM/messages", 200, page(message("m2", 6, LEA, "Léa Martin", "On se voit demain ?", conversation = DM)))
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        val s = vm.state.until { it.rows.size == 2 && it.rows.all { r -> r.preview != null } }
        assertEquals("Atelier Lac", s.org!!.name)
        assertEquals(listOf("support"), s.teams.map { it.conversation.name })
        assertEquals(listOf("Léa Martin"), s.directs.map { it.conversation.name })
        assertEquals(3, s.unread)
        assertEquals("Omar : Le serveur est revenu", s.teams.single().preview)
        assertEquals("On se voit demain ?", s.directs.single().preview)
        // One message per conversation is enough for the line.
        assertEquals("1", routes.calls("GET /api/chat/conversations/$TEAM/messages").single().requestUrl!!.queryParameter("limit"))
    }

    @Test
    fun `a preview is read again only when the conversation moved`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations(conversation(TEAM, "team", "support", last = "2026-12-17T09:00:00.000Z")))
        routes.on("GET /api/chat/conversations/$TEAM/messages", 200, page(message("m1", 5, OMAR, "Omar", "Un")))
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        vm.state.until { it.rows.singleOrNull()?.preview == "Omar : Un" }
        vm.sync()
        vm.state.until { !it.loading && it.rows.singleOrNull()?.preview == "Omar : Un" }
        assertEquals(1, routes.calls("GET /api/chat/conversations/$TEAM/messages").size)

        routes.reset("GET /api/chat/conversations")
        routes.on("GET /api/chat/conversations", 200, conversations(conversation(TEAM, "team", "support", unread = 1, last = "2026-12-17T10:00:00.000Z")))
        routes.reset("GET /api/chat/conversations/$TEAM/messages")
        routes.on("GET /api/chat/conversations/$TEAM/messages", 200, page(message("m2", 6, OMAR, "Omar", "Deux")))
        vm.sync()
        vm.state.until { it.rows.singleOrNull()?.preview == "Omar : Deux" }
        assertEquals(2, routes.calls("GET /api/chat/conversations/$TEAM/messages").size)
    }

    @Test
    fun `no conversation yet is an empty list, not an error`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.empty)
    }

    @Test
    fun `a failed refresh keeps the rows, a first failure offers a retry`() = runTest {
        routes.on("GET /api/chat/me", 500, """{"error":"boom"}""")
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        assertEquals(ChatError.Load, vm.state.until { !it.loading }.error)

        routes.reset("GET /api/chat/me")
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations(conversation(TEAM, "team", "support", last = null)))
        vm.retry()
        vm.state.until { it.rows.size == 1 && it.error == null }

        routes.reset("GET /api/chat/conversations")
        routes.on("GET /api/chat/conversations", 500, """{"error":"boom"}""")
        vm.refresh()
        val s = vm.state.until { !it.refreshing && routes.calls("GET /api/chat/conversations").size >= 2 }
        assertEquals(1, s.rows.size)
        assertNull(s.error)
    }

    @Test
    fun `an organisation left meanwhile empties the chat`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = ChatListViewModel(repository, strings)
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.noOrg)
    }
}

class ChatThreadViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val messages = "GET /api/chat/conversations/$TEAM/messages"

    @AfterEach
    fun close() = mock.close()

    private fun vm(kind: String = "team") = ChatThreadViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to kind)), repository)

    private fun open(): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour"), message("m9", 9, OMAR, "Omar", "Salut"), hasMore = true))
        return vm()
    }

    @Test
    fun `the newest page is read, shown oldest first, and marked read up to the last seq`() = runTest {
        val vm = open()
        vm.sync()
        val s = vm.state.until { !it.loading }
        val reads = routes.awaitCalls("POST /api/chat/conversations/$TEAM/read")
        assertEquals("support", s.title)
        assertEquals(ME, s.myId)
        assertEquals(listOf("m8", "m9"), s.messages.map { it.id })
        assertTrue(s.hasMore)
        val body = reads.single().body.readUtf8()
        assertEquals("""{"seq":"9"}""", body)
        assertNull(routes.calls(messages).single().requestUrl!!.queryParameter("before"))
    }

    @Test
    fun `older messages are asked before the oldest seq and put in front`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset(messages)
        routes.on(messages, 200, page(message("m6", 6, LEA, "Léa", "Avant"), message("m7", 7, LEA, "Léa", "Avant 2"), hasMore = false))
        vm.loadOlder()
        val s = vm.state.until { it.messages.size == 4 && !it.loadingMore }
        assertEquals(listOf("m6", "m7", "m8", "m9"), s.messages.map { it.id })
        assertFalse(s.hasMore)
        assertEquals("8", routes.calls(messages).last().requestUrl!!.queryParameter("before"))
        // Nothing older: the top of the list asks for nothing more.
        val before = routes.calls(messages).size
        vm.loadOlder()
        assertEquals(before, routes.calls(messages).size)
    }

    @Test
    fun `a later tick adds the new messages without duplicating or forgetting the old ones`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset(messages)
        routes.on(messages, 200, page(message("m9", 9, OMAR, "Omar", "Salut"), message("m10", 10, LEA, "Léa", "Encore"), hasMore = false))
        vm.sync()
        val s = vm.state.until { it.messages.size == 3 }
        assertEquals(listOf("m8", "m9", "m10"), s.messages.map { it.id })
        // `hasMore` is the first read's: a tick of the poll does not forget older messages exist.
        assertTrue(s.hasMore)
    }

    @Test
    fun `sending posts the trimmed text, shows the message and clears the draft`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("POST /api/chat/conversations/$TEAM/messages", 201, """{"message":${message("m10", 10, ME, "Noé", "Merci")}}""")
        vm.onDraft("  Merci \n")
        assertTrue(vm.state.value.canSend)
        vm.send()
        val s = vm.state.until { !it.sending && it.messages.size == 3 }
        assertEquals("", s.draft)
        assertEquals("m10", s.messages.last().id)
        assertEquals("""{"text":"Merci"}""", routes.calls("POST /api/chat/conversations/$TEAM/messages").single().body.readUtf8())
    }

    @Test
    fun `a blank draft or one over 4000 characters cannot be sent`() = runTest {
        val vm = open()
        vm.onDraft("   \n ")
        assertFalse(vm.state.value.canSend)
        vm.onDraft("a".repeat(4001))
        assertFalse(vm.state.value.canSend)
        assertTrue(vm.state.value.tooLong)
        vm.onDraft("a".repeat(4000))
        assertTrue(vm.state.value.canSend)
        vm.onDraft("a".repeat(4001))
        vm.send()
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
    }

    @Test
    fun `a failed send keeps the draft and says so`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("POST /api/chat/conversations/$TEAM/messages", 500, """{"error":"boom"}""")
        vm.onDraft("Bonjour")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals("Bonjour", s.draft)
        assertEquals(ChatError.Send, s.notice)
        assertEquals(2, s.messages.size)
    }

    @Test
    fun `a direct message whose other person left refuses to send`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on(
            "POST /api/chat/conversations/$TEAM/messages",
            409,
            """{"error":"The other person is no longer in this conversation","code":"chat_direct_closed"}""",
        )
        vm.onDraft("Coucou")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals(ChatError.DirectClosed, s.notice)
        assertEquals("Coucou", s.draft)
        assertFalse(s.canSend)
    }

    @Test
    fun `a conversation that is gone says so`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on(messages, 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = vm()
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertEquals(ChatError.Gone, s.error)
        assertNotNull(s.error)
    }
}

class NewDirectViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())

    @AfterEach
    fun close() = mock.close()

    private fun members() = """{"members":[${member(ME, "Noé", "noe")},${member(OMAR, "Émile Roux", "emile")},${member(LEA, null, "lea", online = true)}]}"""

    @Test
    fun `the people are the organisation without the user, sorted, and the field narrows them without accents`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        val vm = NewDirectViewModel(repository)
        val s = vm.state.until { !it.loading }
        assertEquals(listOf("Émile Roux", "lea"), s.people.map { it.label })
        vm.onQuery("emile")
        assertEquals(listOf("Émile Roux"), vm.state.value.shown.map { it.label })
        vm.onQuery("zz")
        assertTrue(vm.state.value.shown.isEmpty())
    }

    @Test
    fun `choosing someone opens the conversation of the pair`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        routes.on("POST /api/chat/directs", 200, """{"conversation":${conversation(DM, "direct", "lea", peer = member(LEA, null, "lea"))}}""")
        val vm = NewDirectViewModel(repository)
        val lea = vm.state.until { !it.loading }.people.first { it.id == LEA }
        vm.open(lea)
        val s = vm.state.until { it.opened != null }
        assertEquals(DM, s.opened!!.id)
        assertEquals("""{"userId":"$LEA"}""", routes.calls("POST /api/chat/directs").single().body.readUtf8())
        vm.openedHandled()
        assertNull(vm.state.value.opened)
    }

    @Test
    fun `a person who left the organisation meanwhile is an error, not a crash`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        routes.on("POST /api/chat/directs", 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = NewDirectViewModel(repository)
        vm.open(vm.state.until { !it.loading }.people.first())
        val s = vm.state.until { it.error != null }
        assertEquals(ChatError.Gone, s.error)
        assertNull(s.opening)
    }
}
