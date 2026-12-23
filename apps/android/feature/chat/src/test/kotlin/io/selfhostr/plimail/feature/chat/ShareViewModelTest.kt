package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.api.io.TempDir
import java.io.File

private const val OWNER = "https://s.ch|noe"

class ShareViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    @TempDir
    lateinit var dir: File
    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val recents = RecentChats()
    private val repository = ChatRepository(mock.api<ChatApi>(), recents)
    private val network = TestNetwork()
    private val store by lazy { ShareStore(dir) }
    private val scheduler = object : ShareScheduler {
        val sent = mutableListOf<Pair<String, Boolean>>()
        val cancelled = mutableListOf<String>()
        override fun send(id: String, again: Boolean) { sent += id to again }
        override fun cancel(id: String) { cancelled += id }
    }

    @AfterEach
    fun close() = mock.close()

    private val list = """{"conversations":[
      {"id":"$TEAM","kind":"team","name":"annonces","lastMessageAt":"2026-12-20T10:00:00Z"},
      {"id":"$DM","kind":"direct","name":"Léa","lastMessageAt":"2026-12-22T10:00:00Z","peer":${member(LEA, "Léa", "lea")}},
      {"id":"h1","kind":"team","name":"caché","lastMessageAt":"2026-12-23T10:00:00Z","hidden":true}]}"""

    private fun answers(max: Long = 1000) {
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o1","name":"A"},"userId":"$ME","features":{"maxAttachmentBytes":$max}}""")
        routes.on("GET /api/chat/conversations", 200, list)
        routes.on("GET /api/chat/members", 200, """{"members":[${member(ME, "Noé", "noe")},${member(LEA, "Léa", "lea")},${member(OMAR, "Omar", "omar")}]}""")
    }

    private fun item(text: String = "", files: Int = 0, target: String? = null): String {
        val id = store.newId()
        val copies = (0 until files).map { store.file(id, "f$it").writeText("abc"); SharedFile("f$it", "n$it.txt", "text/plain", 3) }
        store.save(SharedItem(id, System.currentTimeMillis(), text, "Titre", copies, target = target, owner = OWNER, toOpen = false))
        return id
    }

    private fun vm(id: String) = ShareViewModel(SavedStateHandle(mapOf("id" to id)), repository, store, scheduler, network, NoMedia)

    /** What the system does when the screen leaves the stack. */
    private fun ShareViewModel.clear() = ViewModelStore().also { it.put("vm", this) }.clear()

    @Test
    fun `everyone is proposed, the latest conversations first`() = runTest {
        answers()
        val s = vm(item("https://b.ch")).state.until { !it.loading }
        assertEquals(listOf("Léa", "annonces", "caché", "Omar"), s.targets.map { it.name })
        assertEquals("https://b.ch", s.text)
        assertFalse(s.canSend)
        assertEquals(listOf("Léa"), s.copy(query = "LEA").shown.map { it.name })
    }

    @Test
    fun `sending hands the item to the worker and keeps its files`() = runTest {
        answers()
        val id = item(files = 1)
        val vm = vm(id)
        val s = vm.state.until { !it.loading }
        vm.send()
        assertNull(vm.end.value)
        vm.select(s.targets.first { it.name == "Omar" })
        vm.onText("Regarde ")
        vm.send()
        vm.send()
        assertEquals(listOf(id to false), scheduler.sent)
        assertTrue(vm.end.value is ShareEnd.Chat)
        vm.clear()
        val kept = store.item(id)!!
        assertEquals(Outgoing("Omar", peerId = OMAR), kept.outgoing)
        assertEquals("Regarde", kept.text)
        assertTrue(store.file(id, "f0").isFile)
    }

    @Test
    fun `a mail takes the item with the text typed, a close deletes it`() = runTest {
        answers()
        val id = item("lien", files = 2)
        val vm = vm(id)
        vm.state.until { !it.loading }
        vm.onText("lien et mot")
        vm.removeFile(vm.state.value.files.first())
        vm.mail()
        assertEquals(ShareEnd.Mail(id), vm.end.value)
        vm.clear()
        assertEquals("lien et mot", store.item(id)!!.text)
        assertEquals(listOf("f1"), store.item(id)!!.files.map { it.key })
        assertTrue(scheduler.sent.isEmpty())

        val dropped = item(files = 1)
        val other = vm(dropped)
        other.state.until { !it.loading }
        other.onText("pas fini")
        other.clear()
        // The system took the screen back, or a tab closed it: the share is still there, with its text.
        assertEquals("pas fini", store.item(dropped)!!.text)
        val back = vm(dropped)
        assertEquals("pas fini", back.state.value.text)
        back.close()
        back.clear()
        assertNull(store.item(dropped))
        assertFalse(File(dir, dropped).exists())
    }

    @Test
    fun `the limits are said before sending`() = runTest {
        answers(max = 2)
        val vm = vm(item(files = 1, target = TEAM))
        val s = vm.state.until { !it.loading }
        assertEquals("annonces", s.target?.name)
        assertEquals(ShareProblem.FileTooLarge, s.problem)
        assertFalse(s.canSend)
        assertNull(s.copy(files = emptyList()).problem)
        assertEquals(ShareProblem.TooManyFiles, s.copy(maxBytes = 10, files = List(11) { SharedFile("f$it", "a", "text/plain", 1) }).problem)
        assertEquals(ShareProblem.TextTooLong, s.copy(files = emptyList(), text = "x".repeat(4001)).problem)
    }

    @Test
    fun `without network the item stays, and a mail is still possible`() = runTest {
        val id = item(files = 1)
        val vm = vm(id)
        assertNotNull(vm.state.until { !it.loading }.error)
        assertNotNull(store.item(id))
        answers()
        listOf("me", "conversations", "members").forEach { routes.reset("GET /api/chat/$it") }
        answers()
        vm.retry()
        assertEquals(4, vm.state.until { it.targets.isNotEmpty() }.targets.size)
    }

    @Test
    fun `a subject alone is not written twice in a mail`() = runTest {
        answers()
        val id = item()
        val vm = vm(id)
        assertEquals("Titre", vm.state.until { !it.loading }.text)
        vm.mail()
        assertEquals("", store.item(id)!!.text)
        assertEquals("Titre", store.item(id)!!.subject)
    }

    /** Closes the connection instead of answering, as without network. */
    private fun cut() {
        network.online.value = false
        mock.server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) =
                okhttp3.mockwebserver.MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)
        }
    }

    @Test
    fun `without network, the conversations last known are offered and the send waits`() = runTest {
        answers()
        vm(item("a")).state.until { !it.loading }
        cut()
        val id = item("b", files = 1)
        val vm = vm(id)
        val s = vm.state.until { !it.loading }
        assertEquals(ChatError.Network, s.error)
        assertEquals(listOf("Léa", "annonces", "caché", "Omar"), s.targets.map { it.name })
        assertEquals(1000, s.maxBytes)
        vm.select(s.targets.first())
        vm.send()
        assertEquals(listOf(id to false), scheduler.sent)

        // Another account, or none: nothing of the last one.
        recents.clear()
        assertTrue(vm(item("c")).state.until { !it.loading }.targets.isEmpty())
    }

    @Test
    fun `nothing known - the list comes by itself when the network is back`() = runTest {
        val real = mock.server.dispatcher
        cut()
        val vm = vm(item("a"))
        assertEquals(ChatError.Network, vm.state.until { !it.loading }.error)
        assertTrue(vm.state.value.targets.isEmpty())
        answers()
        mock.server.dispatcher = real
        network.online.value = true
        assertEquals(4, vm.state.until { it.targets.isNotEmpty() }.targets.size)
        assertNull(vm.state.until { !it.loading }.error)
    }

    @Test
    fun `an answer asked before a sign-out is not kept`() {
        val asked = recents.turn
        recents.clear()
        recents.read(asked, conversations = listOf(ChatConversation("1", "team", "x")))
        assertNull(recents.known.conversations)
    }

    @Test
    fun `an item already gone closes the screen`() {
        assertEquals(ShareEnd.Closed, vm("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa").end.value)
    }

    @Test
    fun `a failed share is tried again or deleted from the bar`() = runTest {
        val id = item("a", files = 1)
        store.update(id) { it.copy(outgoing = Outgoing("Léa", DM, failure = ShareFailure.Closed), files = it.files.map { f -> f.copy(attachmentId = "u1") }) }
        val auth = MutableStateFlow<AuthState>(AuthState.SignedIn(StoredSession("https://s.ch", "t", "d", "lea")))
        val box = ShareOutboxViewModel(store, scheduler, repository, ShareProgress(), auth)
        assertTrue(box.rows.value.isEmpty())
        auth.value = AuthState.SignedIn(StoredSession("https://s.ch", "t", "d", "noe"))
        assertEquals(ShareFailure.Closed, box.rows.until { it.isNotEmpty() }.single().failure)
        box.retry(id)
        assertEquals(listOf(id to true), scheduler.sent)
        assertNull(store.item(id)!!.outgoing!!.failure)
        box.delete(id)
        assertEquals(listOf(id), scheduler.cancelled)
        assertNull(store.item(id))
        routes.awaitCalls("DELETE /api/chat/conversations/$DM/attachments/u1")
        assertTrue(box.rows.until { it.isEmpty() }.isEmpty())
    }
}
