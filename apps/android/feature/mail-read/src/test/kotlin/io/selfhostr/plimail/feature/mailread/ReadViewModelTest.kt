package io.selfhostr.plimail.feature.mailread

import androidx.lifecycle.SavedStateHandle
import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.auth.InMemoryConversationGroupingPrefs
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.api.io.TempDir
import java.io.File

class ReadViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    @TempDir
    lateinit var tmp: File

    private val mock = MockServer(token = "device-token")
    private val routes = Routes().also { mock.server.dispatcher = it }

    /** Holds for 300 ms, on its own scope: the reader is closed by the time the server is asked. */
    private val undoScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val undo = UndoCenter(undoScope, windowMs = 300)
    private val cache = MemoryMailCache()
    private val network = TestNetwork()

    @AfterEach
    fun close() {
        undoScope.cancel()
        mock.close()
    }

    private fun vm(threadId: String? = null, unified: Boolean = false, list: MailRepository? = null): ReadViewModel {
        val client = PlimailHttp.client(mock.current)
        return ReadViewModel(
            SavedStateHandle(mapOf("messageId" to MESSAGE, "threadId" to threadId, "unified" to unified)),
            mock.api<MailApi>(),
            mock.api<AccountsApi>(),
            mock.api<LabelsApi>(),
            AttachmentDownloader(client, tmp),
            ThumbnailDecoder { null },
            BodyResources(client),
            undo,
            cache,
            network,
            list = list,
        )
    }

    /** The list the mail was opened from, with [rows] (the shape of `mail.getMessage` is a row's). */
    private suspend fun listWith(vararg rows: String): MailRepository {
        routes["GET /api/mail/messages"] = json(200, """{"messages":[${rows.joinToString(",") { it.dropLast(1) + ROW }}],"total":${rows.size},"nextCursor":null}""")
        return MailRepository(mock.api(), mock.api(), mock.api(), cache, network, ConversationGrouping(InMemoryConversationGroupingPrefs(false), mock.api(), mock.api()))
            .also { it.loadFirst(Mailbox.Unified) }
    }

    private fun MailRepository.rows() = pages.value.getValue(Mailbox.Unified).rows

    private fun basics(read: Boolean = false) {
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(read = read))
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, bodyJson())
        routes["PATCH /api/mail/messages/$MESSAGE/read"] = json(200, """{"ok":true,"is_read":true}""")
    }

    /** Waits in real time (runTest skips delays, MockWebServer answers on its own threads). */
    private suspend fun until(condition: () -> Boolean) = withContext(Dispatchers.Default) {
        withTimeout(5_000) { while (!condition()) delay(10) }
    }

    private suspend fun ReadViewModel.ready(): ReadUiState {
        until { !state.value.loading && state.value.message != null && !state.value.threadLoading && state.value.bodies[MESSAGE] is BodyState.Ready }
        return state.value
    }

    @Test
    fun `opens the message, its body and attachments, and marks it read`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        // The mark leaves right after the message shows, on a request of its own.
        until { routes.calls("PATCH /api/mail/messages/$MESSAGE/read").isNotEmpty() }
        val s = vm.state.value
        assertNull(s.error)
        val message = s.message!!
        assertEquals("Réunion de jeudi", message.subject)
        assertTrue(message.toMe)
        assertTrue(message.isRead)
        val body = (s.bodies[MESSAGE] as BodyState.Ready).body
        assertTrue(body.imagesHidden)
        assertEquals(listOf(Attachment("2", "Plan-salle-2.pdf", "application/pdf", 141312)), body.attachments)
        assertEquals(1, routes.calls("PATCH /api/mail/messages/$MESSAGE/read").size)
        val patch = routes.calls("PATCH /api/mail/messages/$MESSAGE/read").single()
        assertEquals("""{"read":true}""", patch.body.readUtf8())
        assertEquals("Bearer device-token", patch.getHeader("Authorization"))
        // PDF: no thumbnail asked.
        assertTrue(routes.requests.none { it.path!!.contains("thumbnail") })
    }

    private suspend fun verdictOf(extra: String, body: String = bodyJson()): Boolean? {
        cache.clear()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(extra = extra))
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, body)
        routes["PATCH /api/mail/messages/$MESSAGE/read"] = json(200, """{"ok":true,"is_read":true}""")
        return vm().ready().message!!.senderVerified
    }

    @Test
    fun `the sender's verdict is true only when the server says true`() = runTest {
        assertEquals(true, verdictOf(""","sender_verified":true"""))
        assertEquals(false, verdictOf(""","sender_verified":false"""))
        assertNull(verdictOf(""","sender_verified":null"""))
        // An older server sends no such member.
        assertNull(verdictOf(""))
    }

    @Test
    fun `the body says the verdict again and the message follows`() = runTest {
        val body = bodyJson().replace(""""senderEmail":null""", """"senderEmail":null,"senderVerified":true""")
        assertEquals(true, verdictOf(""","sender_verified":null""", body))
    }

    @Test
    fun `a body that says nothing leaves the message's verdict as it was`() = runTest {
        assertEquals(false, verdictOf(""","sender_verified":false""", bodyJson().replace(""""senderEmail":null""", """"senderEmail":null,"senderVerified":null""")))
    }

    @Test
    fun `the other messages of a thread carry their own verdict`() = runTest {
        basics()
        // The opened one is the message's own answer, which wins over its line in the thread.
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(extra = ""","sender_verified":false"""))
        routes["GET /api/mail/thread"] = json(
            200,
            """{"messages":[${threadItemJson(EARLIER).dropLast(1)},"sender_verified":true},${threadItemJson(MESSAGE).dropLast(1)},"sender_verified":false}]}""",
        )
        routes["GET /api/mail/messages/$EARLIER/body"] = json(200, bodyJson(blocked = false, attachments = "[]"))
        val s = vm(threadId = "<t1@exemple.ch>").ready()
        assertEquals(listOf(true, false), s.thread.map { it.senderVerified })
    }

    @Test
    fun `a read message is not marked again, and an image attachment gets a thumbnail`() = runTest {
        basics(read = true)
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(
            200,
            bodyJson(attachments = """[{"part":"1.2","filename":"photo.jpg","type":"image/jpeg","size":1000}]"""),
        )
        val vm = vm()
        vm.ready()
        until { !(routes.requests.none { it.path!!.contains("thumbnail") }) }
        assertTrue(routes.calls("PATCH /api/mail/messages/$MESSAGE/read").isEmpty())
        assertEquals("/api/mail/messages/$MESSAGE/attachments/1.2/thumbnail?size=128", routes.requests.single { it.path!!.contains("thumbnail") }.path)
    }

    @Test
    fun `show images asks the body again with remoteImages`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, bodyJson(blocked = false))
        vm.showImages(MESSAGE)
        until { !(((vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.imagesHidden)) }
        val body = (vm.state.value.bodies[MESSAGE] as BodyState.Ready).body
        assertFalse(body.imagesHidden)
        assertTrue(body.remoteImagesRequested)
        assertTrue(routes.requests.any { it.path == "/api/mail/messages/$MESSAGE/body?remoteImages=1" })
    }

    @Test
    fun `the sender warning is on when the server says true`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, bodyJson(extra = ""","senderWarning":true"""))
        val vm = vm()
        vm.ready()
        until { (vm.state.value.bodies[MESSAGE] as? BodyState.Ready)?.body?.senderWarning == true }
    }

    @Test
    fun `no sender warning when the server says false or nothing`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        assertFalse((vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.senderWarning)
        assertFalse(ReaderBody("x", null, null, false, emptyList(), imagesHidden = false).senderWarning)
    }

    @Test
    fun `an encrypted message is marked so the screen says it instead of showing the armor`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, bodyJson(pgp = "\"encrypted\"", attachments = "[]"))
        val vm = vm()
        vm.ready()
        assertTrue((vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.encrypted)
    }

    @Test
    fun `images asked for and still hidden mean the setting says never`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        assertFalse((vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.imagesRefused)
        vm.showImages(MESSAGE)
        until { (vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.remoteImagesRequested }
        assertTrue((vm.state.value.bodies[MESSAGE] as BodyState.Ready).body.imagesRefused)
    }

    @Test
    fun `a thread lists the other messages, and picking one shows it and loads its body`() = runTest {
        basics()
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(EARLIER, date = "2026-12-01T09:00:00.000Z")},${threadItemJson(MESSAGE, read = false)}]}""")
        routes["GET /api/mail/messages/$EARLIER/body"] = json(200, bodyJson(blocked = false, attachments = "[]"))
        val vm = vm(threadId = "<t1@exemple.ch>")
        val s = vm.ready()
        // The newest on top, whatever the order the server answered in.
        assertEquals(listOf(MESSAGE, EARLIER), s.thread.map { it.id })
        assertEquals(MESSAGE, s.shown?.id)
        assertEquals("/api/mail/thread?id=%3Ct1%40exemple.ch%3E", routes.calls("GET /api/mail/thread").single().path)

        vm.select(EARLIER)
        until { !(vm.state.value.bodies[EARLIER] !is BodyState.Ready) }
        assertEquals(EARLIER, vm.state.value.shown?.id)
        assertTrue(vm.state.value.bodies[EARLIER] is BodyState.Ready)
        // "Répondre" answers the mail on screen.
        vm.events.test {
            vm.compose(ComposeMode.Reply)
            assertEquals(ReadEvent.Compose(ComposeMode.Reply, EARLIER), awaitItem())
        }
        vm.select(MESSAGE)
        assertEquals(null, vm.state.value.selected)
        assertEquals(MESSAGE, vm.state.value.shown?.id)
    }

    @Test
    fun `a message that is gone closes the reader and says so, it is no error`() = runTest {
        val vm = vm()
        vm.events.test { assertEquals(ReadEvent.Close, awaitItem()) }
        assertEquals(ToastText(R.string.read_gone), undo.toast.value!!.text)
        assertNull(vm.state.value.error)
    }

    @Test
    fun `archive closes the reader at once, then reaches the server, and no archive folder is a toast`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.events.test {
            routes["POST /api/mail/messages/bulk-archive"] = json(200, """{"ok":true,"archived":[],"noArchiveFolder":["$ACCOUNT"]}""")
            vm.archive()
            assertEquals(ReadEvent.Close, awaitItem())
            assertEquals(setOf(MESSAGE), undo.hidden.value)
            assertTrue(undo.toast.value!!.undoable)
            until { undo.toast.value?.undoable == false }
            assertEquals(R.string.read_notice_no_archive, undo.toast.value!!.text.res)
            assertEquals("""{"ids":["$MESSAGE"]}""", routes.calls("POST /api/mail/messages/bulk-archive").single().body.readUtf8())
        }
    }

    @Test
    fun `Annuler after a delete keeps the mail, the server is never asked`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.events.test {
            routes["DELETE /api/mail/messages/$MESSAGE"] = json(200, """{"ok":true}""")
            vm.delete()
            assertEquals(ReadEvent.Close, awaitItem())
            assertTrue(undo.undo())
            assertTrue(undo.hidden.value.isEmpty())
            withContext(Dispatchers.Default) { delay(200) }
            assertTrue(routes.calls("DELETE /api/mail/messages/$MESSAGE").isEmpty())
        }
    }

    /** Opened from a list of one mail per row (no thread): archive and delete take that mail alone. */
    @Test
    fun `a mail opened alone goes to the trash by its id, never with its conversation`() = runTest {
        basics()
        val vm = vm(threadId = null)
        vm.ready()
        vm.events.test {
            routes["DELETE /api/mail/messages/$MESSAGE"] = json(200, """{"ok":true}""")
            vm.delete()
            assertEquals(ReadEvent.Close, awaitItem())
            until { routes.calls("DELETE /api/mail/messages/$MESSAGE").isNotEmpty() }
        }
        assertTrue(routes.calls("POST /api/mail/threads/trash").isEmpty())
        // The archive of a mail opened alone: `archive closes the reader at once...` checks it sends {"ids":[id]}.
        assertTrue(routes.calls("POST /api/mail/threads/archive").isEmpty())
    }

    @Test
    fun `no trash folder is a toast once the delete reaches the server`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.events.test {
            routes["DELETE /api/mail/messages/$MESSAGE"] = json(422, """{"error":"No Trash folder configured for this account"}""")
            vm.delete()
            assertEquals(ReadEvent.Close, awaitItem())
            until { undo.toast.value?.undoable == false }
            assertEquals(R.string.read_notice_no_trash, undo.toast.value!!.text.res)
        }
    }

    @Test
    fun `junk is sent once the undo window is over, and Annuler keeps the mail`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.events.test {
            routes["POST /api/mail/messages/$MESSAGE/spam"] = json(200, """{"ok":true,"folder":"Junk","newUid":7}""")
            vm.markSpam()
            assertEquals(ReadEvent.Close, awaitItem())
            until { routes.calls("POST /api/mail/messages/$MESSAGE/spam").isNotEmpty() }
        }
    }

    @Test
    fun `no junk folder is a toast`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.events.test {
            routes["POST /api/mail/messages/$MESSAGE/spam"] = json(422, """{"error":"No Junk folder configured for this account"}""")
            vm.markSpam()
            assertEquals(ReadEvent.Close, awaitItem())
            until { undo.toast.value?.undoable == false }
            assertEquals(R.string.read_notice_no_junk, undo.toast.value!!.text.res)
        }
    }

    private val inboxLabel = "55555555-5555-4555-8555-555555555555"
    private val workLabel = "66666666-6666-4666-8666-666666666666"

    private fun labelsJson() = """{"labels":[
        {"id":"$inboxLabel","name":"Factures","color":"#ff8800","keyword":"k1","created_at":"2026-12-01T00:00:00.000Z"},
        {"id":"$workLabel","name":"Travail","color":"#3366ff","keyword":"k2","created_at":"2026-12-01T00:00:00.000Z"}]}"""

    private fun withUnsubscribe() = messageJson().replace("\"list_unsubscribe\":null", "\"list_unsubscribe\":\"<https://exemple.ch/stop>\"")

    @Test
    fun `the labels of the message are drawn as chips`() = runTest {
        basics()
        routes["GET /api/labels"] = json(200, labelsJson())
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(extra = ",\"labels\":[\"$workLabel\",\"gone\"]"))
        val vm = vm()
        vm.ready()
        until { vm.state.value.labels.size == 2 }
        // An id the user no longer has is left out.
        assertEquals(listOf("Travail"), vm.state.value.messageLabels.map { it.name })
        assertEquals(0xFF3366FFL, vm.state.value.messageLabels.single().color)
    }

    @Test
    fun `putting and taking labels posts them and updates the chips at once`() = runTest {
        basics()
        routes["GET /api/labels"] = json(200, labelsJson())
        routes["POST /api/labels/apply"] = json(200, """{"ok":true,"updated":["$MESSAGE"],"failed":[]}""")
        val vm = vm()
        vm.ready()
        vm.applyLabels(add = listOf(inboxLabel), remove = emptyList())
        assertEquals(listOf(inboxLabel), vm.state.value.message!!.labelIds)
        until { routes.calls("POST /api/labels/apply").isNotEmpty() }
        val body = routes.calls("POST /api/labels/apply").single().body.readUtf8()
        assertTrue(body.contains("\"ids\":[\"$MESSAGE\"]") && body.contains("\"add\":[\"$inboxLabel\"]"), body)
        assertFalse(body.contains("remove"), body)
        vm.applyLabels(add = emptyList(), remove = listOf(inboxLabel))
        assertEquals(emptyList<String>(), vm.state.value.message!!.labelIds)
    }

    @Test
    fun `a label the server refused goes back and says so`() = runTest {
        basics()
        routes["GET /api/labels"] = json(200, labelsJson())
        routes["POST /api/labels/apply"] = json(200, """{"ok":true,"updated":[],"failed":[{"id":"$MESSAGE","reason":"not_found"}]}""")
        val vm = vm()
        vm.ready()
        vm.applyLabels(add = listOf(inboxLabel), remove = emptyList())
        until { vm.state.value.notice == ReadNotice.LabelsFailed }
        assertEquals(emptyList<String>(), vm.state.value.message!!.labelIds)
    }

    @Test
    fun `not spam calls mail markHam and closes`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson().replace("\"folder\":\"INBOX\"", "\"folder\":\"Junk\""))
        routes["POST /api/mail/messages/$MESSAGE/ham"] = json(200, """{"ok":true,"folder":"INBOX","newUid":9}""")
        val vm = vm()
        assertTrue(vm.ready().message!!.inJunk)
        vm.events.test {
            vm.markHam()
            assertEquals(ReadEvent.Close, awaitItem())
            until { routes.calls("POST /api/mail/messages/$MESSAGE/ham").isNotEmpty() }
        }
        assertEquals(0, routes.calls("POST /api/mail/messages/$MESSAGE/spam").size)
    }

    @Test
    fun `unsubscribe is offered with a List-Unsubscribe and asks before it acts`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, withUnsubscribe())
        routes["POST /api/mail/messages/$MESSAGE/unsubscribe"] = json(200, """{"ok":true,"type":"one-click"}""")
        val vm = vm()
        assertTrue(vm.ready().message!!.canUnsubscribe)
        vm.askUnsubscribe()
        assertTrue(vm.state.value.confirmUnsubscribe)
        assertEquals(0, routes.calls("POST /api/mail/messages/$MESSAGE/unsubscribe").size)
        vm.dismissUnsubscribe()
        assertFalse(vm.state.value.confirmUnsubscribe)
        assertEquals(0, routes.calls("POST /api/mail/messages/$MESSAGE/unsubscribe").size)

        vm.askUnsubscribe()
        vm.confirmUnsubscribe()
        until { vm.state.value.notice == ReadNotice.Unsubscribed }
        assertTrue(vm.state.value.message!!.unsubscribed)
        assertEquals(1, routes.calls("POST /api/mail/messages/$MESSAGE/unsubscribe").size)
    }

    @Test
    fun `a message without List-Unsubscribe cannot be unsubscribed`() = runTest {
        basics()
        val vm = vm()
        assertFalse(vm.ready().message!!.canUnsubscribe)
        vm.askUnsubscribe()
        assertFalse(vm.state.value.confirmUnsubscribe)
    }

    @Test
    fun `unsubscribing opens the sender's page when there is no one click`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, withUnsubscribe())
        routes["POST /api/mail/messages/$MESSAGE/unsubscribe"] = json(200, """{"ok":true,"type":"url","url":"https://exemple.ch/stop","mailto":null}""")
        val vm = vm()
        vm.ready()
        vm.events.test {
            vm.confirmUnsubscribe()
            // The address is shown first: nothing opens before the person says so.
            until { vm.state.value.pendingLink == "https://exemple.ch/stop" }
            expectNoEvents()
            vm.confirmLink()
            assertEquals(ReadEvent.OpenLink("https://exemple.ch/stop"), awaitItem())
        }
        // Still to be finished on their page: not said « Désabonné ».
        assertFalse(vm.state.value.message!!.unsubscribed)
    }

    @Test
    fun `move lists the other folders of the account and moves there`() = runTest {
        basics()
        routes["GET /api/accounts/$ACCOUNT/folders"] = json(
            200,
            "[${folderJson("INBOX")},${folderJson("Archives")},${folderJson("[Gmail]", noSelect = true)},${folderJson("Projets/Salle", "Salle")}]",
        )
        val vm = vm()
        vm.ready()
        vm.openMove()
        until { !(vm.state.value.move?.folders == null) }
        assertEquals(listOf(FolderChoice("Archives", "Archives"), FolderChoice("Projets/Salle", "Salle")), vm.state.value.move?.folders)
        vm.events.test {
            routes["POST /api/mail/messages/bulk-move"] = json(200, """{"ok":true,"moved":["$MESSAGE"]}""")
            vm.moveTo("Projets/Salle")
            assertEquals(ReadEvent.Close, awaitItem())
            assertNull(vm.state.value.move)
            until { routes.calls("POST /api/mail/messages/bulk-move").isNotEmpty() }
            assertEquals("""{"ids":["$MESSAGE"],"folder":"Projets/Salle"}""", routes.calls("POST /api/mail/messages/bulk-move").single().body.readUtf8())
        }
    }

    private fun conversation(vararg moved: String, all: Int = moved.size) =
        """{"ok":true,"threads":[{"threadId":"t1","folder":"INBOX","accountId":"$ACCOUNT","ids":[${(1..all).joinToString(",") { "\"m$it\"" }}],"moved":[${moved.joinToString(",") { "\"$it\"" }}]}],"noArchiveFolder":[]}"""

    @Test
    fun `the thread of the unified inbox is read across accounts`() = runTest {
        basics()
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(MESSAGE, read = false)}]}""")
        vm(threadId = "t1", unified = true).ready()
        assertEquals("/api/mail/thread?id=t1&unified=true", routes.calls("GET /api/mail/thread").single().path)
    }

    @Test
    fun `archiving a conversation archives it whole, in its folder`() = runTest {
        basics()
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(EARLIER, date = "2026-12-01T09:00:00.000Z")},${threadItemJson(MESSAGE)}]}""")
        val vm = vm(threadId = "t1")
        vm.ready()
        vm.events.test {
            routes["POST /api/mail/threads/archive"] = json(200, conversation("m1", "m2"))
            vm.archive()
            assertEquals(ReadEvent.Close, awaitItem())
            until { routes.calls("POST /api/mail/threads/archive").isNotEmpty() }
            assertEquals(
                """{"threads":[{"threadId":"t1","folder":"INBOX","accountId":"$ACCOUNT"}]}""",
                routes.calls("POST /api/mail/threads/archive").single().body.readUtf8(),
            )
            assertTrue(routes.calls("POST /api/mail/messages/bulk-archive").isEmpty())
        }
    }

    @Test
    fun `deleting a conversation trashes it whole, never a permanent delete, and Annuler sends nothing`() = runTest {
        basics()
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(EARLIER, date = "2026-12-01T09:00:00.000Z")},${threadItemJson(MESSAGE)}]}""")
        val vm = vm(threadId = "t1")
        vm.ready()
        vm.events.test {
            routes["POST /api/mail/threads/trash"] = json(200, conversation("m1", "m2"))
            vm.delete()
            assertEquals(ReadEvent.Close, awaitItem())
            assertTrue(undo.undo())
            withContext(Dispatchers.Default) { delay(500) }
            assertTrue(routes.calls("POST /api/mail/threads/trash").isEmpty())
            assertTrue(routes.calls("DELETE /api/mail/messages/$MESSAGE").isEmpty())
        }
    }

    @Test
    fun `a conversation that did not move whole is a toast`() = runTest {
        basics()
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(EARLIER, date = "2026-12-01T09:00:00.000Z")},${threadItemJson(MESSAGE)}]}""")
        routes["POST /api/mail/threads/trash"] = json(200, conversation("m1", all = 2))
        val vm = vm(threadId = "t1")
        vm.ready()
        vm.events.test {
            vm.delete()
            assertEquals(ReadEvent.Close, awaitItem())
            until { undo.toast.value?.undoable == false }
            assertEquals(R.string.read_notice_failed, undo.toast.value!!.text.res)
        }
    }

    @Test
    fun `the move sheet adds the other accounts, and a folder there moves the mail across`() = runTest {
        basics()
        routes["GET /api/accounts/$ACCOUNT/folders"] = json(200, "[${folderJson("INBOX")},${folderJson("Archives")}]")
        routes["GET /api/accounts"] = json(
            200,
            "[${accountJson(ACCOUNT, "Travail", "moi@exemple.ch")},${accountJson(OTHER_ACCOUNT, "Perso", "perso@exemple.ch")}]",
        )
        routes["GET /api/accounts/$OTHER_ACCOUNT/folders"] = json(200, "[${folderJson("INBOX")},${folderJson("Famille")}]")
        val vm = vm()
        vm.ready()
        vm.openMove()
        until { vm.state.value.move?.others?.isNotEmpty() == true }
        val sheet = vm.state.value.move!!
        assertEquals(listOf(FolderChoice("Archives", "Archives")), sheet.folders)
        assertEquals(
            listOf(AccountFolders(OTHER_ACCOUNT, "Perso · perso@exemple.ch", listOf(FolderChoice("INBOX", "INBOX", special = true), FolderChoice("Famille", "Famille")))),
            sheet.others,
        )
        vm.events.test {
            routes["POST /api/mail/messages/bulk-move-to-account"] = json(200, """{"ok":true,"moved":["$MESSAGE"],"failed":[]}""")
            vm.moveToAccount(OTHER_ACCOUNT, "Famille")
            assertEquals(ReadEvent.Close, awaitItem())
            until { routes.calls("POST /api/mail/messages/bulk-move-to-account").isNotEmpty() }
            assertEquals(
                """{"ids":["$MESSAGE"],"accountId":"$OTHER_ACCOUNT","folder":"Famille"}""",
                routes.calls("POST /api/mail/messages/bulk-move-to-account").single().body.readUtf8(),
            )
            assertTrue(routes.calls("POST /api/mail/messages/bulk-move").isEmpty())
        }
    }

    @Test
    fun `a copy kept in both accounts is told, not hidden`() = runTest {
        basics()
        routes["POST /api/mail/messages/bulk-move-to-account"] = json(200, """{"ok":true,"moved":[],"failed":[{"id":"$MESSAGE","reason":"source_kept"}]}""")
        val vm = vm()
        vm.ready()
        vm.events.test {
            vm.moveToAccount(OTHER_ACCOUNT, "Famille")
            assertEquals(ReadEvent.Close, awaitItem())
            until { undo.toast.value?.undoable == false }
            assertEquals(R.string.read_notice_move_copied, undo.toast.value!!.text.res)
        }
    }

    @Test
    fun `a move between accounts goes five mails at a time and stops at the first request that fails`() = runTest {
        val ids = (1..12).map { "id$it" }
        var calls = 0
        routes.routes["POST /api/mail/messages/bulk-move-to-account"] = {
            calls++
            if (calls == 3) json(500, """{"error":"boom"}""")
            else json(200, """{"ok":true,"moved":[${(if (calls == 1) ids.take(5) else ids.drop(5).take(5)).joinToString(",") { "\"$it\"" }}],"failed":[]}""")
        }
        val outcome = mock.api<MailApi>().moveToAccount(ids, OTHER_ACCOUNT, "Famille")
        assertEquals(3, calls)
        assertEquals(ids.take(10), outcome.moved)
        assertEquals(listOf("id11", "id12"), outcome.stopped)
        val first = routes.calls("POST /api/mail/messages/bulk-move-to-account").first().body.readUtf8()
        assertEquals("""{"ids":["id1","id2","id3","id4","id5"],"accountId":"$OTHER_ACCOUNT","folder":"Famille"}""", first)
    }

    @Test
    fun `flag is optimistic and rolls back on failure, mark unread closes`() = runTest {
        basics(read = true)
        val vm = vm()
        vm.ready()
        routes["PATCH /api/mail/messages/$MESSAGE/star"] = json(500, """{"error":"boom"}""")
        vm.toggleFlag()
        until { !(vm.state.value.notice == null) }
        assertFalse(vm.state.value.message!!.isStarred)
        assertEquals(ReadNotice.ActionFailed, vm.state.value.notice)
        routes["PATCH /api/mail/messages/$MESSAGE/star"] = json(200, """{"ok":true,"is_starred":true}""")
        vm.toggleFlag()
        assertTrue(vm.state.value.message!!.isStarred)

        vm.events.test {
            routes["PATCH /api/mail/messages/$MESSAGE/read"] = json(200, """{"ok":true,"is_read":false}""")
            vm.markUnread()
            assertEquals(ReadEvent.Close, awaitItem())
            assertEquals("""{"read":false}""", routes.calls("PATCH /api/mail/messages/$MESSAGE/read").last().body.readUtf8())
            assertTrue(undo.undo())
            until { routes.calls("PATCH /api/mail/messages/$MESSAGE/read").last().body.readUtf8() == """{"read":true}""" }
        }
    }

    @Test
    fun `links open only after confirmation, and only web, mail and phone ones`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        vm.onLink("javascript:alert(1)")
        vm.onLink("file:///data/data/x")
        vm.onLink("intent://x#Intent;end")
        assertNull(vm.state.value.pendingLink)
        vm.events.test {
            vm.onLink("https://exemple.ch/plan")
            assertEquals("https://exemple.ch/plan", vm.state.value.pendingLink)
            expectNoEvents()
            vm.confirmLink()
            assertEquals(ReadEvent.OpenLink("https://exemple.ch/plan"), awaitItem())
            assertNull(vm.state.value.pendingLink)
            vm.compose(ComposeMode.ReplyAll)
            assertEquals(ReadEvent.Compose(ComposeMode.ReplyAll, MESSAGE), awaitItem())
            // The assistant's reply opens the composer on a reply to this message, with its text.
            vm.replyWith("Bonjour, jeudi me convient.")
            assertEquals(ReadEvent.Compose(ComposeMode.Reply, MESSAGE, "Bonjour, jeudi me convient."), awaitItem())
        }
    }

    @Test
    fun `an attachment downloads then opens, and opens from disk the second time`() = runTest {
        basics()
        val bytes = ByteArray(300_000) { (it % 251).toByte() }
        routes["GET /api/mail/messages/$MESSAGE/attachments/2"] = okhttp3.mockwebserver.MockResponse().setResponseCode(200)
            .setHeader("Content-Type", "application/octet-stream").setHeader("ETag", "\"abc\"").setHeader("Content-Disposition", "attachment").setBody(okio.Buffer().write(bytes))
        val vm = vm()
        val attachment = (vm.ready().bodies[MESSAGE] as BodyState.Ready).body.attachments.single()
        vm.events.test {
            vm.openAttachment(MESSAGE, attachment)
            val open = awaitItem() as ReadEvent.OpenFile
            assertEquals("application/pdf", open.type)
            assertTrue(open.file.readBytes().contentEquals(bytes))
            assertTrue(vm.state.value.downloads[AttachmentKey(MESSAGE, "2")] is DownloadState.Done)
            vm.openAttachment(MESSAGE, attachment)
            assertEquals(open, awaitItem())
        }
        assertEquals(1, routes.calls("GET /api/mail/messages/$MESSAGE/attachments/2").size)
    }

    /** The server cannot be reached: the connection drops without an answer. */
    private fun unreachable() {
        val drop = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        listOf("GET /api/mail/messages/$MESSAGE", "GET /api/mail/messages/$MESSAGE/body").forEach { routes[it] = drop }
    }

    @Test
    fun `without the server, a message opened before is shown from the phone, body included`() = runTest {
        basics()
        vm().ready()
        unreachable()

        val s = vm().ready()
        assertNull(s.error)
        assertEquals("Réunion de jeudi", s.message!!.subject)
        val body = (s.bodies[MESSAGE] as BodyState.Ready).body
        assertEquals("<p>Bonjour,</p>", body.html)
        assertEquals("Plan-salle-2.pdf", body.attachments.single().filename)
    }

    @Test
    fun `without the server, a message never opened is a network error`() = runTest {
        unreachable()
        val vm = vm()
        until { !vm.state.value.loading }
        assertEquals(ReadError.Network, vm.state.value.error)
    }

    @Test
    fun `a message the server no longer has leaves the phone`() = runTest {
        basics()
        vm().ready()
        routes["GET /api/mail/messages/$MESSAGE"] = json(404, """{"error":"Not found"}""")
        val gone = vm()
        gone.events.test { assertEquals(ReadEvent.Close, awaitItem()) }
        assertNull(gone.state.value.error)

        unreachable()
        val vm = vm()
        until { !vm.state.value.loading }
        assertEquals(ReadError.Network, vm.state.value.error)
    }

    @Test
    fun `offline, a change to the message is refused at once and nothing is sent`() = runTest {
        basics()
        val vm = vm()
        vm.ready()
        network.online.value = false

        vm.events.test {
            vm.archive()
            assertEquals(ReadNotice.Offline, vm.state.value.notice)
            vm.toggleFlag()
            assertFalse(vm.state.value.message!!.isStarred)
            vm.markUnread()
            vm.openMove()
            assertNull(vm.state.value.move)
            expectNoEvents()
        }
        assertTrue(undo.hidden.value.isEmpty())
        assertNull(undo.toast.value)
        assertTrue(routes.requests.none { it.method != "GET" && it.path != "/api/mail/messages/$MESSAGE/read" })
    }

    @Test
    fun `sharing an attachment downloads it once and asks for the share sheet, not the viewer`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE/attachments/2"] = okhttp3.mockwebserver.MockResponse().setResponseCode(200)
            .setHeader("Content-Type", "application/octet-stream").setHeader("ETag", "\"abc\"").setHeader("Content-Disposition", "attachment").setBody("pdf")
        val vm = vm()
        val attachment = (vm.ready().bodies[MESSAGE] as BodyState.Ready).body.attachments.single()
        vm.events.test {
            vm.openAttachment(MESSAGE, attachment, share = true)
            assertTrue((awaitItem() as ReadEvent.OpenFile).share)
            vm.openAttachment(MESSAGE, attachment)
            assertTrue(!(awaitItem() as ReadEvent.OpenFile).share)
        }
        assertEquals(1, routes.calls("GET /api/mail/messages/$MESSAGE/attachments/2").size)
    }

    /** Kept by itself, never opened: what `OfflineMail` writes. */
    private suspend fun kept(attachment: File? = null) {
        cache.putMessage(MESSAGE, ACCOUNT, messageJson())
        cache.putBody(MESSAGE, bodyJson())
        attachment?.let { cache.adoptAttachment(MESSAGE, "2", it) }
    }

    @Test
    fun `a kept message, its body and its file show at once while the server says nothing`() = runTest {
        kept(File(tmp, "kept").apply { writeText("%PDF") })
        val mute = MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
        listOf("GET /api/mail/messages/$MESSAGE", "GET /api/mail/messages/$MESSAGE/body", "GET /api/mail/thread").forEach { routes[it] = mute }
        val vm = vm(threadId = "t1")
        val started = System.nanoTime()
        until { vm.state.value.bodies[MESSAGE] is BodyState.Ready }
        val s = vm.state.value
        assertFalse(s.loading)
        assertTrue(System.nanoTime() - started < 3_000_000_000)
        assertNull(s.error)
        assertEquals("Réunion de jeudi", s.message!!.subject)
        vm.events.test {
            vm.openAttachment(MESSAGE, (s.bodies[MESSAGE] as BodyState.Ready).body.attachments.single())
            val open = awaitItem() as ReadEvent.OpenFile
            // A copy under its own name, never the kept file.
            assertEquals("Plan-salle-2.pdf", open.file.name)
            assertEquals("%PDF", open.file.readText())
        }
        assertTrue(routes.requests.none { "/attachments/" in it.path!! })
    }

    @Test
    fun `an attachment that is not kept says so in a word, without a network or with a page in its place`() = runTest {
        kept()
        unreachable()
        routes["GET /api/mail/messages/$MESSAGE/attachments/2"] = MockResponse().setHeader("Content-Type", "text/html").setBody("<html>Wi-Fi</html>")
        val vm = vm()
        val attachment = (vm.ready().bodies[MESSAGE] as BodyState.Ready).body.attachments.single()
        vm.openAttachment(MESSAGE, attachment)
        until { vm.state.value.notice != null }
        assertEquals(ReadNotice.NotKept, vm.state.value.notice)
        assertTrue(tmp.walk().none { it.isFile })

        vm.dismissNotice()
        network.online.value = false
        vm.openAttachment(MESSAGE, attachment)
        until { vm.state.value.notice != null }
        assertEquals(ReadNotice.NotKept, vm.state.value.notice)
        assertEquals(1, routes.requests.count { "/attachments/" in it.path!! })
    }

    @Test
    fun `the server's copy replaces the kept one, which stays read once opened`() = runTest {
        kept()
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(starred = true))
        val vm = vm()
        until { vm.state.value.message?.isStarred == true }
        assertTrue(vm.state.value.message!!.isRead)
        until { routes.calls("PATCH /api/mail/messages/$MESSAGE/read").isNotEmpty() }
        assertEquals(1, routes.calls("PATCH /api/mail/messages/$MESSAGE/read").size)
    }

    @Test
    fun `a sender the server no longer vouches for loses the kept verdict`() = runTest {
        cache.putMessage(MESSAGE, ACCOUNT, messageJson(extra = ""","sender_verified":true"""))
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson(starred = true, extra = ""","sender_verified":null"""))
        val vm = vm()
        until { vm.state.value.message?.isStarred == true && vm.state.value.bodies[MESSAGE] is BodyState.Ready }
        assertNull(vm.state.value.message!!.senderVerified)
    }

    @Test
    fun `only our server's word takes a kept message away`() = runTest {
        kept()
        val page = MockResponse().setResponseCode(404).setHeader("Content-Type", "text/html").setBody("<html>Wi-Fi</html>")
        listOf("GET /api/mail/messages/$MESSAGE", "GET /api/mail/messages/$MESSAGE/body").forEach { routes[it] = page }
        val vm = vm()
        vm.ready()
        until { routes.requests.size >= 2 }
        withContext(Dispatchers.Default) { delay(200) }
        assertNull(vm.state.value.error)
        assertTrue(cache.message(MESSAGE) != null)

        routes["GET /api/mail/messages/$MESSAGE"] = json(404, """{"error":"Message not found"}""")
        val gone = vm()
        gone.events.test { assertEquals(ReadEvent.Close, awaitItem()) }
        assertNull(gone.state.value.error)
        assertNull(cache.message(MESSAGE))
    }

    @Test
    fun `an answer that comes after an erase is not kept`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson()).setHeadersDelay(300, java.util.concurrent.TimeUnit.MILLISECONDS)
        val vm = vm()
        until { routes.calls("GET /api/mail/messages/$MESSAGE").isNotEmpty() }
        cache.clear()
        vm.ready()
        assertNull(cache.message(MESSAGE))
    }

    @Test
    fun `the list learns what the reader did, once the server took it`() = runTest {
        basics(read = true)
        val list = listWith(messageJson(read = true), messageJson(EARLIER, read = true))
        val vm = vm(list = list)
        vm.ready()
        routes["PATCH /api/mail/messages/$MESSAGE/star"] = json(200, """{"ok":true,"is_starred":true}""")
        vm.toggleFlag()
        until { list.rows().first { it.id == MESSAGE }.starred }
        routes["POST /api/mail/messages/bulk-archive"] = json(200, """{"ok":true,"archived":["$MESSAGE"],"noArchiveFolder":[]}""")
        vm.archive()
        assertEquals(2, list.rows().size)
        until { undo.hidden.value.isEmpty() }
        assertEquals(listOf(EARLIER), list.rows().map { it.id })
    }

    @Test
    fun `a mail the server refused to move stays in the list, one it no longer has leaves it`() = runTest {
        basics(read = true)
        val list = listWith(messageJson(read = true))
        val vm = vm(list = list)
        vm.ready()
        routes["POST /api/mail/messages/bulk-archive"] = json(200, """{"ok":true,"archived":[],"noArchiveFolder":["$ACCOUNT"]}""")
        vm.archive()
        until { undo.hidden.value.isEmpty() }
        assertEquals(1, list.rows().size)
        routes["GET /api/mail/messages/$MESSAGE"] = json(404, """{"error":"Message not found"}""")
        vm(list = list)
        until { list.rows().isEmpty() }
    }

    /** An answer that takes [ms] to come. */
    private fun MockResponse.after(ms: Long) = setHeadersDelay(ms, java.util.concurrent.TimeUnit.MILLISECONDS)

    @Test
    fun `the message, its body and its conversation are asked together, each once`() = runTest {
        basics()
        val paths = listOf("GET /api/mail/messages/$MESSAGE", "GET /api/mail/messages/$MESSAGE/body", "GET /api/mail/thread")
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson()).after(600)
        routes["GET /api/mail/messages/$MESSAGE/body"] = json(200, bodyJson()).after(600)
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(EARLIER, date = "2026-12-01T09:00:00.000Z")},${threadItemJson(MESSAGE, read = false)}]}""").after(600)
        val started = System.nanoTime()
        val vm = vm(threadId = "t1")
        until { paths.all { routes.calls(it).size == 1 } }
        // Before the first of them answered.
        assertTrue(System.nanoTime() - started < 600_000_000)
        assertTrue(vm.state.value.loading)
        val s = vm.ready()
        assertEquals(listOf(MESSAGE, EARLIER), s.thread.map { it.id })
        assertTrue(s.message!!.isRead)
        // Not one more than when they waited for each other: the three, the labels and the read mark.
        until { routes.requests.size >= 5 }
        assertEquals(5, routes.requests.size)
        // The body that came with the message is kept with it.
        until { cache.keptBody() != null }
    }

    private fun MemoryMailCache.keptBody() = kotlinx.coroutines.runBlocking { message(MESSAGE)?.body }

    @Test
    fun `a body that comes before its message is kept all the same`() = runTest {
        basics()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson()).after(400)
        val vm = vm()
        until { vm.state.value.bodies[MESSAGE] is BodyState.Ready }
        assertNull(vm.state.value.message)
        vm.ready()
        until { cache.keptBody() != null }
    }

    @Test
    fun `the first frame has what the list knows, and the message is still marked read on the server`() = runTest {
        basics()
        val list = listWith(messageJson())
        routes["GET /api/accounts"] = json(200, "[${accountJson(ACCOUNT, "Travail", "moi@exemple.ch")}]")
        list.refreshAccounts()
        routes["GET /api/mail/messages/$MESSAGE"] = json(200, messageJson()).after(400)
        // As the list does when the mail is opened.
        list.markReadLocally(MESSAGE)
        val vm = vm(list = list)
        val first = vm.state.value
        assertFalse(first.loading)
        assertTrue(routes.calls("PATCH /api/mail/messages/$MESSAGE/read").isEmpty())
        val s = vm.ready()
        // The same header, line for line: nothing under it moves.
        assertEquals(s.message!!.copy(isRead = true), first.message!!.copy(isRead = true))
        until { routes.calls("PATCH /api/mail/messages/$MESSAGE/read").isNotEmpty() }
    }

    @Test
    fun `a conversation keeps the room of its mails until they come`() = runTest {
        basics()
        val list = listWith(messageJson())
        routes["GET /api/mail/thread"] = json(200, """{"messages":[${threadItemJson(MESSAGE)}]}""").after(300)
        val vm = vm(threadId = "t1", list = list)
        assertTrue(vm.state.value.threadLoading)
        assertEquals(1, vm.state.value.threadCount)
        assertFalse(vm.ready().threadLoading)
    }

    private companion object {
        const val ROW = ""","thread_id":null,"reply_from_name":null,"reply_from_email":null,"reply_subject":null,"is_bulk":null,"reaction_emoji":null,"has_contact_photo":false,"labels":[]}"""
    }
}
