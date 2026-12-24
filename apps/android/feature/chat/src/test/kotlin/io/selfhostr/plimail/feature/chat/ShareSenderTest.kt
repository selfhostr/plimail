package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** A share against a server that stores what it is sent, and can lose its answers. */
@OptIn(ExperimentalCoroutinesApi::class)
class ShareSenderTest {
    @TempDir
    lateinit var dir: File
    private var now = 1_000_000L
    private val session = StoredSession("https://s.ch", "plmd_t", "d1", "noe")
    private var auth: AuthState = AuthState.SignedIn(session)
    private val mock = MockServer(token = "plmd_t")
    private val chat = FakeChat().also { mock.server.dispatcher = it }
    private val store by lazy { ShareStore(dir) { now } }
    private fun sender(store: ShareStore = this.store) =
        ShareSender(ChatRepository(mock.api<ChatApi>()), store, ShareProgress(), { auth }, { now })

    @AfterEach
    fun close() = mock.close()

    /** The part of the chat a share uses: messages kept, a file accepted in one message only, as the real server does. */
    private class FakeChat : Dispatcher() {
        val texts = CopyOnWriteArrayList<Pair<String, List<String>>>()
        val uploads = CopyOnWriteArrayList<RecordedRequest>()
        val unsent = CopyOnWriteArrayList<String>()
        var sends = 0
        var directs = 0

        /** The next sends are stored, but the connection drops before the answer. */
        var loseAnswers = 0
        var loseUploads = 0
        val deleted = CopyOnWriteArrayList<Int>()
        var sendError: Pair<Int, String>? = null
        var max = 1000L

        private fun json(status: Int, body: String) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

        private fun stored(index: Int) = texts[index].let { (text, files) ->
            message("m${index + 1}", index + 1L, ME, "Noé", text, attachments = if (index + 1 in deleted) emptyList() else files.map { attachment(it, "a.txt") },
                deletedAt = if (index + 1 in deleted) "2026-12-23T10:00:00.000Z" else null)
        }

        @Synchronized
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.requestUrl!!.encodedPath
            return when ("${request.method} $path") {
                "GET /api/chat/me" -> json(200, """{"org":{"id":"o1","name":"A"},"userId":"$ME","features":{"maxAttachmentBytes":$max}}""")
                "POST /api/chat/directs" -> json(200, """{"conversation":{"id":"$TEAM","kind":"direct","name":"Léa"}}""").also { directs++ }
                "POST /api/chat/conversations/$TEAM/attachments" -> {
                    uploads += request
                    if (loseUploads-- > 0) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    val id = "u${uploads.size}".also(unsent::add)
                    json(201, """{"attachment":${attachment(id, "a.txt")}}""")
                }
                "GET /api/chat/conversations/$TEAM/messages" -> {
                    val after = request.requestUrl!!.queryParameter("after")?.toInt()
                    val limit = request.requestUrl!!.queryParameter("limit")!!.toInt()
                    val all = texts.indices.toList()
                    val shown = if (after != null) all.filter { it + 1 > after }.take(limit) else all.takeLast(limit)
                    json(200, page(*shown.map(::stored).toTypedArray()))
                }
                "POST /api/chat/conversations/$TEAM/messages" -> {
                    sends++
                    sendError?.let { (status, code) -> return json(status, """{"error":"no","code":"$code"}""") }
                    val body = PlimailHttp.json.decodeFromString<SendBody>(request.body.readUtf8())
                    val files = body.attachmentIds.orEmpty()
                    if (!unsent.containsAll(files)) return json(400, """{"error":"Unknown attachment","code":"chat_attachment_invalid"}""")
                    unsent.removeAll(files)
                    texts += body.text to files
                    if (loseAnswers-- > 0) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    json(201, """{"message":${stored(texts.lastIndex)}}""")
                }
                else -> json(500, """{"error":"no route $path"}""")
            }
        }
    }

    private fun share(text: String = "", files: List<String> = emptyList(), out: Outgoing = Outgoing("annonces", TEAM)): String {
        val id = store.newId()
        val copies = files.mapIndexed { i, content ->
            store.file(id, "f$i").writeText(content)
            SharedFile("f$i", "note $i.txt", "text/plain", content.length.toLong())
        }
        store.save(SharedItem(id, now, text, files = copies, owner = session.shareOwner, outgoing = out))
        return id
    }

    @Test
    fun `sends the files and the text in one message, then deletes the copies`() = runTest {
        val id = share(" Voici\r\nla note ", listOf("abc", "defg"))
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(listOf("Voici\nla note" to listOf("u1", "u2")), chat.texts.toList())
        assertEquals("note%200.txt", chat.uploads[0].getHeader("X-Filename"))
        assertEquals("abc", chat.uploads[0].body.readUtf8())
        assertNull(store.item(id))
        assertFalse(File(dir, id).exists())
    }

    @Test
    fun `a lost answer is never a second message, with files`() = runTest {
        val id = share("Voici", listOf("abc"))
        chat.loseAnswers = 1
        assertEquals(ShareOutcome.Retry, sender().send(id))
        assertTrue(store.item(id)!!.outgoing!!.waiting)
        // The app was killed meanwhile: only what is on the disk counts.
        val restarted = ShareStore(dir) { now }
        assertEquals(ShareOutcome.Done, sender(restarted).send(id))
        assertEquals(1, chat.texts.size)
        assertEquals(1, chat.sends)
        assertEquals(1, chat.uploads.size)
        assertNull(restarted.item(id))
    }

    @Test
    fun `a lost answer is never a second message, text alone`() = runTest {
        // The same words sent earlier are not this message.
        chat.texts += "https://b.ch" to emptyList()
        val id = share("https://b.ch")
        chat.loseAnswers = 1
        assertEquals(ShareOutcome.Retry, sender().send(id))
        assertEquals("1", store.item(id)!!.outgoing!!.attempt!!.afterSeq)
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(2, chat.texts.size)
        assertEquals(1, chat.sends)
    }

    @Test
    fun `a request that never arrived is sent by the next try`() = runTest {
        val id = share("Bonjour", listOf("abc"))
        chat.sendError = 503 to "down"
        assertEquals(ShareOutcome.Retry, sender().send(id))
        assertNotNull(store.item(id)!!.outgoing!!.attempt)
        chat.sendError = null
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(1, chat.texts.size)
        // The file was already up: not again.
        assertEquals(1, chat.uploads.size)
    }

    @Test
    fun `the network dropping during an upload keeps the file`() = runTest {
        val id = share(files = listOf("abc"))
        chat.loseUploads = 2
        assertEquals(ShareOutcome.Retry, sender().send(id))
        assertEquals("abc", store.file(id, "f0").readText())
        chat.loseUploads = 0
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(1, chat.texts.size)
    }

    @Test
    fun `files the server dropped go up again, once`() = runTest {
        val id = share(files = listOf("abc"))
        chat.sendError = 503 to "down"
        sender().send(id)
        chat.sendError = null
        chat.unsent.clear()
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(2, chat.uploads.size)
        assertEquals(1, chat.texts.size)

        val refused = share(files = listOf("abc"))
        chat.sendError = 400 to "chat_attachment_invalid"
        assertEquals(ShareOutcome.Failed, sender().send(refused))
        assertEquals(ShareFailure.Refused, store.item(refused)!!.outgoing!!.failure)
    }

    @Test
    fun `a file over the server's limit is said before any upload`() = runTest {
        chat.max = 2
        val id = share(files = listOf("abc"))
        assertEquals(ShareOutcome.Failed, sender().send(id))
        assertEquals(ShareFailure.TooLarge, store.item(id)!!.outgoing!!.failure)
        assertTrue(chat.uploads.isEmpty())
        // Failed: nothing more goes until the user asks.
        chat.max = 1000
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(0, chat.sends)
    }

    @Test
    fun `a refusal waits for the user, a busy server for the next try`() = runTest {
        val id = share("a")
        chat.sendError = 409 to "chat_direct_closed"
        assertEquals(ShareOutcome.Failed, sender().send(id))
        assertEquals(ShareFailure.Closed, store.item(id)!!.outgoing!!.failure)
        assertNull(store.item(id)!!.outgoing!!.attempt)
        val busy = share("b")
        chat.sendError = 429 to "rate_limited"
        assertEquals(ShareOutcome.Retry, sender().send(busy))
        assertNull(store.item(busy)!!.outgoing!!.attempt)
    }

    @Test
    fun `a person without a conversation gets one`() = runTest {
        val id = share("Salut", out = Outgoing("Léa", peerId = LEA))
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(1, chat.directs)
        assertEquals(1, chat.texts.size)
    }

    @Test
    fun `another account, or none, never sends it`() = runTest {
        val id = share("secret", listOf("abc"))
        auth = AuthState.Unavailable
        assertEquals(ShareOutcome.Retry, sender().send(id))
        auth = AuthState.SignedIn(session.copy(deviceId = "d2", username = "lea"))
        assertEquals(ShareOutcome.Held, sender().send(id))
        auth = AuthState.SignedOut
        assertEquals(ShareOutcome.Held, sender().send(id))
        assertEquals(0, chat.sends + chat.uploads.size)
        // The same person, signed in again: another device of the server, the same shares.
        auth = AuthState.SignedIn(session.copy(deviceId = "d3"))
        assertEquals(ShareOutcome.Done, sender().send(id))
        assertEquals(1, chat.texts.size)
    }

    @Test
    fun `a file the connection never finishes stops after a few tries, and says so`() = runTest {
        chat.max = 10_000_000
        val id = share(files = listOf("x".repeat(2_000_000)))
        chat.loseUploads = 100
        repeat(5) { assertEquals(ShareOutcome.Retry, sender(ShareStore(dir) { now }).send(id)) }
        val after = ShareStore(dir) { now }
        assertEquals(ShareOutcome.Failed, sender(after).send(id))
        assertEquals(ShareFailure.TooSlow, after.item(id)!!.outgoing!!.failure)
        assertEquals(5, chat.uploads.size)
        assertTrue(after.file(id, "f0").isFile)
    }

    @Test
    fun `a message deleted meanwhile leaves a doubt, never a second message`() = runTest {
        val id = share(files = listOf("abc"))
        chat.loseAnswers = 1
        sender().send(id)
        chat.deleted += 1
        assertEquals(ShareOutcome.Failed, sender().send(id))
        assertEquals(ShareFailure.Unknown, store.item(id)!!.outgoing!!.failure)
        assertEquals(1, chat.texts.size)
    }

    @Test
    fun `the end of a session stops the shares, says it once, and the same account goes on`() = runTest {
        val id = share("a")
        store.save(store.item(id)!!.copy(owner = session.shareOwner))
        val state = MutableStateFlow<AuthState>(AuthState.SignedOut)
        val events = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) {
            followShares(state, store, onStop = { events += "stop" }, onHeld = { events += "held" }) { events += "in" }
        }
        // Opened signed out: nothing new to say.
        assertEquals(listOf("stop"), events)
        state.value = AuthState.SignedIn(session)
        state.value = AuthState.SignedOut
        state.value = AuthState.SignedIn(session.copy(deviceId = "d2"))
        assertEquals(listOf("stop", "in", "held", "stop", "in"), events)
        assertNotNull(store.item(id))
        // The user signs out: erased first, so nothing is kept nor said.
        events.clear()
        store.erase(session.shareOwner)
        state.value = AuthState.SignedOut
        assertTrue(events.isEmpty())
        assertTrue(dir.list().orEmpty().isEmpty())
        job.cancel()
    }

    @Test
    fun `after a day it is over`() = runTest {
        val id = share("a", listOf("abc"))
        now += ShareStore.LIFE_MS
        assertEquals(ShareOutcome.Expired, sender().send(id))
        assertFalse(File(dir, id).exists())
        assertEquals(0, chat.sends)
    }

    @Test
    fun `a session refused while a share is sent keeps the share for the same account`() = runTest {
        val id = share("Salut")
        val sender = ShareSender(ChatRepository(mock.api<ChatApi>()), store, ShareProgress(), { auth }, { now })
        // As SessionRepository does, before the answer comes back.
        mock.current.onInvalidToken = { auth = AuthState.SignedOut }
        val before = mock.server.dispatcher
        mock.server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) =
                okhttp3.mockwebserver.MockResponse().setResponseCode(401).setHeader("Content-Type", "application/json").setBody("""{"error":"Not authenticated","code":"invalid_token"}""")
        }
        val signedIn = auth
        assertEquals(ShareOutcome.Held, sender.send(id))
        assertTrue(store.item(id)!!.outgoing!!.waiting)
        mock.server.dispatcher = before
        auth = signedIn
        assertEquals(ShareOutcome.Done, sender.send(id))
    }
}
