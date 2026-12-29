package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** A channel someone else put the reader in (specs/api/chat.md, New channels): a dot until it is opened. */
class NewChannelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val base = "/api/chat/conversations/$TEAM"

    @AfterEach
    fun close() = mock.close()

    private fun channel(more: String) = """{"id":"$TEAM","kind":"team","name":"projet","unread":0,"mentioned":false,"lastReadSeq":"9"$more}"""

    private fun server(conversation: String, vararg messages: String) {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, """{"members":[]}""")
        routes.on("GET $base/members", 200, """{"members":[]}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[$conversation]}""")
        routes.on("GET $base/webhooks", 200, """{"webhooks":[]}""")
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(*messages))
        routes.on("GET $base/posts", 200, """{"posts":[],"hasMore":false}""")
        routes.on("POST $base/read", 200, """{"ok":true}""")
    }

    private fun thread(posts: Boolean = false): ChatThreadViewModel {
        val args = mapOf<String, Any?>("id" to TEAM, "name" to "projet", "kind" to "team", "posts" to posts)
        return ChatThreadViewModel(SavedStateHandle(args), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback())
    }

    private fun marks() = routes.calls("POST $base/read")

    /** Long enough for a mark that would follow to arrive. */
    private suspend fun settle() = withContext(Dispatchers.Default) { delay(400) }

    private suspend fun TestScope.opened(vm: ChatThreadViewModel) = backgroundScope.launch { vm.follow() }.also {
        vm.state.until { s -> !s.loading && s.own != null }
    }

    private suspend fun saidOnce(vm: ChatThreadViewModel, seq: String) {
        assertEquals("""{"seq":"$seq"}""", routes.awaitCalls("POST $base/read").first().body.readUtf8())
        vm.sync()
        settle()
        assertEquals(1, marks().size)
    }

    @Test
    fun `a dot and no count, the count wins, nothing from an older server, none when muted or hidden`() {
        val new = Json { ignoreUnknownKeys = true }.decodeFromString(ChatConversation.serializer(), channel(""","isNew":true"""))
        assertTrue(new.newDot)
        assertEquals(0, badgeCount(listOf(new)))
        assertFalse(new.copy(unread = 2).newDot)
        assertFalse(ChatConversation(TEAM, "team", "projet").newDot)
        assertFalse(new.withSettings(notifications = NOTIFY_NONE).newDot)
        assertFalse(new.withSettings(hidden = true).newDot)
    }

    @Test
    fun `a tap on the row takes the dot away at once`() = runTest {
        server(channel(""","isNew":true"""))
        val vm = ChatListViewModel(repository, ChatStrings(you = "Vous"), NoMedia)
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.teams.single().conversation.newDot)
        vm.opening(TEAM)
        assertFalse(vm.state.value.teams.single().conversation.newDot)
    }

    @Test
    fun `an empty new channel is marked 0, once`() = runTest {
        server(channel(""","isNew":true"""))
        val vm = thread()
        val front = opened(vm)
        saidOnce(vm, "0")
        front.cancel()
    }

    @Test
    fun `a new channel with messages and nothing unread is marked up to the newest, once`() = runTest {
        server(channel(""","isNew":true"""), message("m9", 9, OMAR, "Omar", "Salut"))
        val vm = thread()
        val front = opened(vm)
        saidOnce(vm, "9")
        front.cancel()
    }

    @Test
    fun `an empty new posts channel is marked 0, once`() = runTest {
        server(channel(""","isNew":true,"posts":true"""))
        val vm = thread(posts = true)
        val front = opened(vm)
        saidOnce(vm, "0")
        front.cancel()
    }

    @Test
    fun `nothing is marked while the screen is not on the front, it is on the way back`() = runTest {
        for (messages in listOf(emptyArray<String>(), arrayOf(message("m9", 9, OMAR, "Omar", "Salut")))) {
            server(channel(""","isNew":true"""), *messages)
            val before = marks().size
            val vm = thread()
            vm.state.until { it.own != null }
            vm.sync()
            vm.state.until { !it.loading }
            settle()
            assertEquals(before, marks().size)
            val front = backgroundScope.launch { vm.follow() }
            routes.awaitCalls("POST $base/read", before + 1)
            front.cancel()
        }
    }

    @Test
    fun `a read under way when the app goes away marks nothing, and is marked once on the way back`() = runTest {
        val m9 = message("m9", 9, OMAR, "Omar", "Salut")
        server(channel(""), m9)
        val vm = thread()
        val front = opened(vm)
        routes.awaitCalls("POST $base/read")
        settle()
        assertEquals(1, marks().size)
        val read = routes.calls("GET $base/messages").size
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(m9, message("m10", 10, OMAR, "Omar", "Encore")), lateMs = 500)
        vm.sync()
        routes.awaitCalls("GET $base/messages", read + 1)
        front.cancelAndJoin()
        vm.state.until { it.messages.size == 2 }
        settle()
        assertEquals(1, marks().size)
        val again = backgroundScope.launch { vm.follow() }
        assertEquals("""{"seq":"10"}""", routes.awaitCalls("POST $base/read", 2).last().body.readUtf8())
        settle()
        assertEquals(2, marks().size)
        again.cancel()
    }

    @Test
    fun `an empty channel that is not new is not marked`() = runTest {
        server(channel(""))
        val vm = thread()
        val front = opened(vm)
        vm.sync()
        settle()
        assertTrue(marks().isEmpty())
        front.cancel()
    }
}
