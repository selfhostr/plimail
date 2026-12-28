package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.compose.DraftFinder
import io.selfhostr.plimail.feature.compose.DraftRef
import io.selfhostr.plimail.feature.compose.HeldReopen
import io.selfhostr.plimail.feature.compose.HttpAttachmentUploader
import io.selfhostr.plimail.feature.compose.R
import io.selfhostr.plimail.feature.compose.ReopenOptions
import io.selfhostr.plimail.feature.compose.SendWatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

private const val TOKEN = "88888888-8888-4888-8888-888888888888"
private const val LIST = """{"messages":[{"id":"$ID","accountId":"a1","status":"uncertain","sendAt":"2026-12-28T07:00:00Z","dueAt":"2026-12-28T07:00:00Z",
"timeZone":null,"version":1,"attempts":1,"restoreUntil":null,"sendingNow":false,"sentAt":null,"sentLate":null,"pauseReason":null,"failureCode":"connection_lost",
"failureDetail":null,"summary":{"subject":"Rapport","to":["camille@exemple.ch"],"ccCount":0,"bccCount":0,"snippet":"","attachmentCount":0},"result":null},
{"id":"99999999-9999-4999-8999-999999999999","accountId":"a1","status":"a_later_status","sendAt":"2026-12-28T07:00:00Z","dueAt":"2026-12-28T07:00:00Z",
"timeZone":null,"version":1,"attempts":1,"restoreUntil":null,"sendingNow":false,"sentAt":null,"sentLate":null,"pauseReason":null,"failureCode":null,
"failureDetail":null,"summary":null,"result":null}],"moreSent":false}"""
private const val DETAIL = """{"id":"$ID","accountId":"a1","status":"editing","sendAt":"2026-12-28T07:00:00Z","dueAt":"2026-12-28T07:00:00Z","timeZone":null,
"version":1,"attempts":0,"restoreUntil":null,"sendingNow":false,"sentAt":null,"sentLate":null,"pauseReason":null,"failureCode":null,"failureDetail":null,
"summary":null,"result":null,"spec":{"v":1,"messageId":"<m@x>","aliasId":null,"to":["camille@exemple.ch"],"cc":["lea@exemple.ch"],"bcc":["moi@exemple.ch"],
"subject":"Rapport","body":"<p>Bonjour</p>","bodyIsHtml":true,"quotedBody":"> a","quotedBodyHtml":"<blockquote>a</blockquote>","signature":"<p>Noé</p>",
"plaintextEmail":false,"inReplyTo":"<o@x>","references":"<o@x>","priority":"high","readReceipt":true},
"attachments":[{"index":0,"filename":"plan.pdf","contentType":"application/pdf","size":5,"kind":"upload"}]}"""

class ScheduledSendsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val routes = ConcurrentHashMap<String, MockResponse>()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val mock = MockServer().apply {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                return routes["${request.method} ${request.requestUrl!!.encodedPath}"] ?: MockResponse().setResponseCode(404).setBody("""{"error":"no route"}""")
            }
        }
    }
    private val client = PlimailHttp.client(mock.current)
    private val network = TestNetwork()
    private val scope = CoroutineScope(Job() + Dispatchers.IO)
    private val undo = UndoCenter(scope, 60_000)
    private val watcher = SendWatcher({ error("no question") }, undo, scope, 1, 1)
    private val repo = ScheduledRepository(mock.api(), mock.api(), client)
    private val store = MemoryTakeBacks()
    private val sends = process(scope, undo)

    /** The app as one process has it: [store] is what stays between two. */
    private fun process(scope: CoroutineScope, undo: UndoCenter) = ScheduledSends(
        repo, HttpAttachmentUploader(client), network, undo, watcher, DraftFinder(mock.api(), mock.api()), store, scope, { true }, patienceMs = 0,
    )

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

    private fun on(route: String, status: Int, body: String) {
        routes[route] = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
    }

    private fun asked(route: String) = requests.filter { "${it.method} ${it.requestUrl!!.encodedPath}" == route }
    private fun json(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.readUtf8()).jsonObject
    private fun said() = undo.toast.value?.text?.res
    private val base = "/api/mail/scheduled/$ID"
    private val waiting = scheduled(ScheduledSendStatus.SCHEDULED)

    private fun until(what: String, condition: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!condition()) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what" }
            Thread.sleep(5)
        }
    }

    @Test
    fun `sent now, it can be taken back with the server's token`() = runBlocking<Unit> {
        on("POST $base/send-now", 200, """{"status":"scheduled","sendAt":"2026-12-26T10:00:10Z","undoToken":"sealed","undoUntil":"2026-12-26T10:00:10Z"}""")
        on("POST $base/send-now/undo", 200, """{"status":"scheduled","sendAt":"2026-12-28T07:00:00Z"}""")
        assertEquals(ScheduledOutcome.Done, sends.sendNow(waiting).await())
        assertEquals(R.string.scheduled_done_now, said())
        assertTrue(undo.undo())
        until("undone") { asked("POST $base/send-now/undo").isNotEmpty() }
        assertEquals("sealed", json(asked("POST $base/send-now/undo").single())["undoToken"]!!.jsonPrimitive.content)
    }

    @Test
    fun `one that may have gone is asked about first, and nothing is told as refused`() = runBlocking<Unit> {
        on("POST $base/send-now", 409, """{"error":"May have been sent","code":"confirm_uncertain"}""")
        val m = scheduled(ScheduledSendStatus.UNCERTAIN)
        assertEquals(ScheduledOutcome.AskFirst, sends.sendNow(m).await())
        assertNull(said())
        on("POST $base/send-now", 200, """{"status":"scheduled","sendAt":"2026-12-26T10:00:10Z","undoToken":"t","undoUntil":"2026-12-26T10:00:10Z"}""")
        assertEquals(ScheduledOutcome.Done, sends.sendNow(m, confirm = true).await())
        assertEquals("true", json(asked("POST $base/send-now").last())["confirm"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a new time, a refusal, no network`() = runBlocking<Unit> {
        val at = Instant.parse("2026-12-30T07:00:00Z")
        on("PATCH $base", 200, """{"status":"scheduled","sendAt":"2026-12-30T07:00:00Z"}""")
        sends.reschedule(waiting, at, ZoneId.of("Europe/Zurich")).await()
        assertEquals(R.string.scheduled_done_time, said())
        with(json(asked("PATCH $base").single())) {
            assertEquals("2026-12-30T07:00:00Z", get("sendAt")!!.jsonPrimitive.content)
            assertEquals("Europe/Zurich", get("timeZone")!!.jsonPrimitive.content)
        }
        on("PATCH $base", 409, """{"error":"This message has been sent.","status":"sent"}""")
        assertEquals(ScheduledOutcome.Refused, sends.reschedule(waiting, at, ZoneId.of("Europe/Zurich")).await())
        assertEquals(R.string.scheduled_error_state, said())
        network.online.value = false
        sends.cancel(waiting).await()
        assertEquals(R.string.scheduled_error_offline, said())
        assertTrue(asked("POST $base/cancel").isEmpty())
    }

    @Test
    fun `back to the drafts, whole, and the draft opens`() = runBlocking<Unit> {
        on("POST $base/hold", 200, """{"editToken":"$TOKEN","editLeaseUntil":"2026-12-26T10:30:00Z","version":1,"statusBefore":"scheduled"}""")
        on("GET $base", 200, DETAIL)
        routes["GET $base/attachments/0"] = MockResponse().setHeader("Content-Type", "application/pdf").setHeader("Content-Disposition", "attachment; filename=plan.pdf").setBody("%PDF-")
        on("POST /api/mail/attachments", 201, """{"id":"33333333-3333-4333-8333-333333333333","filename":"plan.pdf","contentType":"application/pdf","size":5,"expiresAt":"2026-12-27T10:00:00Z"}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts","scheduledRemoved":true}""")
        assertEquals(ScheduledOutcome.Done, sends.toDraft(waiting).await())
        assertEquals("%PDF-", asked("POST /api/mail/attachments").single().body.readUtf8())
        val draft = json(asked("POST /api/mail/draft").single())
        fun text(name: String) = draft[name]!!.jsonPrimitive.content
        fun list(name: String) = draft[name]!!.jsonArray.map { it.jsonPrimitive.content }
        assertEquals(listOf("camille@exemple.ch"), list("to"))
        assertEquals(listOf("lea@exemple.ch"), list("cc"))
        assertEquals(listOf("moi@exemple.ch"), list("bcc"))
        assertEquals("<p>Bonjour</p>", text("body"))
        assertEquals("<p>Noé</p>", text("editedSignature"))
        assertEquals("<blockquote>a</blockquote>", text("quotedBodyHtml"))
        assertEquals("<o@x>", text("inReplyTo"))
        assertEquals("high", text("priority"))
        assertEquals("true", text("readReceipt"))
        assertEquals(listOf("33333333-3333-4333-8333-333333333333"), list("uploadedAttachments"))
        assertEquals(TOKEN, draft["fromScheduled"]!!.jsonObject["editToken"]!!.jsonPrimitive.content)
        assertTrue(asked("POST $base/release").isEmpty())
        assertEquals(R.string.scheduled_done_draft, said())
        val opened = async(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) { watcher.reopens.first() }
        undo.toast.value!!.action!!.run()
        assertEquals(HeldReopen(DraftRef(41, "Drafts", "a1"), ReopenOptions(highPriority = true, readReceipt = true)), withTimeout(2_000) { opened.await() })
    }

    @Test
    fun `a draft that cannot be stored leaves the mail paused, never on its way unseen`() = runBlocking<Unit> {
        on("POST $base/hold", 200, """{"editToken":"$TOKEN","editLeaseUntil":"2026-12-26T10:30:00Z","version":1,"statusBefore":"scheduled"}""")
        on("GET $base", 200, DETAIL.replace(Regex(""""attachments":\[.*]"""), """"attachments":[]"""))
        on("POST /api/mail/draft", 422, """{"error":"No Drafts folder found for this account"}""")
        on("POST $base/release", 200, """{"status":"paused"}""")
        sends.toDraft(waiting).await()
        assertEquals("true", json(asked("POST $base/release").single())["keepPaused"]!!.jsonPrimitive.content)
        assertEquals(R.string.scheduled_draft_paused, said())
        // The answer of the save was lost, and the mail is not there any more: the draft was stored.
        routes["POST /api/mail/draft"] = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        on("POST $base/release", 404, """{"error":"Scheduled message not found"}""")
        sends.toDraft(waiting).await()
        assertEquals(R.string.scheduled_done_draft, said())
        // Nobody knows.
        routes["POST $base/release"] = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        sends.toDraft(waiting).await()
        assertEquals(R.string.scheduled_draft_failed, said())
        // Stored, but another device took the mail meanwhile.
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts","scheduledRemoved":false}""")
        sends.toDraft(waiting).await()
        assertEquals(R.string.scheduled_draft_twice, said())
        assertNull(undo.toast.value!!.action)
    }

    private val token = """{"editToken":"$TOKEN","editLeaseUntil":"2026-12-26T10:30:00Z","version":1,"statusBefore":"scheduled"}"""
    private val plain = DETAIL.replace(Regex(""""attachments":\[.*]"""), """"attachments":[]""")

    /** « Remettre en brouillon », and the process ends when the server gets [route], before its answer. */
    private fun killedAt(route: String) {
        routes[route] = MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
        val before = CoroutineScope(Job() + Dispatchers.IO)
        process(before, UndoCenter(before, 60_000)).toDraft(waiting)
        until("asked") { asked(route).isNotEmpty() }
        before.cancel()
        assertEquals(1, store.all().size)
        requests.clear()
    }

    private fun toastOf(res: Int) {
        until("said") { undo.toast.value != null }
        assertEquals(res, said())
        assertEquals("Rapport de décembre", undo.toast.value!!.text.subject)
        until("nothing kept") { store.all().isEmpty() }
    }

    /** The Drafts folder holds one mail of each of [subjects]. */
    private fun drafts(vararg subjects: String) {
        on("GET /api/accounts", 200, "[]")
        on(
            "GET /api/accounts/a1/folders", 200,
            """[{"id":"f1","account_id":"a1","path":"Brouillons","name":"Brouillons","delimiter":"/","special_use":"\\Drafts","no_select":false,
            "total_count":1,"unread_count":0,"cached_total_count":1,"cached_unread_count":0,"counts_known":true,"counts_stale":false}]""",
        )
        val rows = subjects.joinToString(",") {
            """{"id":"11111111-1111-4111-8111-111111111111","uid":"44","folder":"Brouillons","message_id":"<d@x>","subject":"$it","from_name":"",
            "from_email":"noe@exemple.ch","to_addresses":[{"name":"","email":"camille@exemple.ch"}],"cc_addresses":[],"reply_to":null,"in_reply_to":null,
            "thread_references":null,"date":"${Instant.now()}","snippet":"","is_read":true,"is_starred":false,"has_attachments":false,"account_id":"a1",
            "account_name":"Perso","account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"category":null,"list_unsubscribe":null,
            "list_unsubscribe_post":null,"is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}"""
        }
        on("GET /api/mail/messages", 200, """{"messages":[$rows],"total":${subjects.size},"nextCursor":null}""")
    }

    @Test
    fun `killed while the server holds the mail, the next opening makes the draft`() {
        on("POST $base/hold", 200, token)
        killedAt("GET $base")
        assertEquals(TOKEN, store.all().single().token)
        on("GET $base", 200, plain)
        drafts()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts","scheduledRemoved":true}""")
        sends.resume()
        toastOf(R.string.scheduled_done_draft)
        // With the hold it had, not another one.
        assertEquals(TOKEN, json(asked("POST $base/hold").single())["editToken"]!!.jsonPrimitive.content)
        assertEquals(1, asked("POST /api/mail/draft").size)
        // Once: the app coming back to the front does nothing more.
        requests.clear()
        sends.resume()
        Thread.sleep(100)
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `killed before the answer of the hold, with a draft stored already, it still ends in one draft`() {
        killedAt("POST $base/hold")
        assertNull(store.all().single().token)
        on("POST $base/hold", 200, token)
        on("GET $base", 200, plain)
        drafts("Rapport de décembre")
        on("POST /api/mail/draft", 200, """{"uid":45,"folder":"Brouillons","scheduledRemoved":true}""")
        sends.resume()
        toastOf(R.string.scheduled_done_draft)
        assertEquals("true", json(asked("POST $base/hold").single())["takeover"]!!.jsonPrimitive.content)
        with(json(asked("POST /api/mail/draft").single())) {
            assertEquals("44", get("existingUid")!!.jsonPrimitive.content)
            assertEquals("Brouillons", get("existingFolder")!!.jsonPrimitive.content)
        }
    }

    @Test
    fun `scheduled again, it is said, and taken back only when asked`() {
        killedAt("POST $base/hold")
        on("GET $base", 200, plain.replace("\"editing\"", "\"scheduled\""))
        sends.resume()
        toastOf(R.string.scheduled_later_again)
        assertTrue(undo.toast.value!!.text.arg!!.contains("28"))
        assertEquals(listOf("GET"), requests.map { it.method })
        // « Remettre en brouillon ».
        on("POST $base/hold", 200, token)
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts","scheduledRemoved":true}""")
        undo.toast.value!!.action!!.run()
        until("done") { said() == R.string.scheduled_done_draft }
        assertEquals(1, asked("POST /api/mail/draft").size)
    }

    @Test
    fun `gone, the draft it became is enough, and without one it is said`() {
        killedAt("POST $base/hold")
        on("GET $base", 404, """{"error":"Scheduled message not found"}""")
        drafts("Rapport de décembre")
        sends.resume()
        until("settled") { store.all().isEmpty() }
        assertNull(undo.toast.value)
        until("free") { sends.busy.value.isEmpty() }
        killedAt("POST $base/hold")
        drafts("Autre chose")
        sends.resume()
        toastOf(R.string.scheduled_later_gone)
    }

    @Test
    fun `nothing is kept of a refusal, nor of somebody who left, and no answer keeps it for later`() = runBlocking<Unit> {
        on("POST $base/hold", 409, """{"error":"This message has been sent.","status":"sent"}""")
        sends.toDraft(waiting).await()
        assertTrue(store.all().isEmpty())
        routes["POST $base/hold"] = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        requests.clear()
        sends.toDraft(waiting).await()
        assertEquals(1, asked("POST $base/hold").size)
        assertEquals(1, store.all().size)
        on("GET $base", 500, """{"error":"x"}""")
        sends.resume()
        until("asked") { asked("GET $base").isNotEmpty() && sends.busy.value.isEmpty() }
        assertEquals(1, store.all().size)
        sends.forget()
        assertTrue(store.all().isEmpty())
    }

    @Test
    fun `the screen reads the list, keeps it when the server is gone, and asks before a second mail`() {
        on("GET /api/mail/scheduled", 200, LIST)
        on("GET /api/accounts", 200, "[]")
        network.online.value = false
        val vm = ScheduledViewModel(repo, sends, network)
        assertTrue(vm.state.value.offline)
        assertFalse(vm.state.value.loading)
        assertTrue(asked("GET /api/mail/scheduled").isEmpty())
        network.online.value = true
        until("list") { vm.state.value.messages != null }
        // A status this app does not know is left out, the others are read.
        val m = vm.state.value.messages!!.single()
        on("GET /api/mail/scheduled", 500, """{"error":"x"}""")
        vm.refresh()
        until("failed") { vm.state.value.failed }
        assertEquals(1, vm.state.value.messages!!.size)
        on("POST $base/send-now", 409, """{"error":"May have been sent","code":"confirm_uncertain"}""")
        vm.act(m, ScheduledAction.SendNow)
        until("asked") { vm.state.value.dialog == ScheduledDialog.Confirm(m) }
        on("POST $base/send-now", 200, """{"status":"scheduled","sendAt":"2026-12-26T10:00:10Z","undoToken":"t","undoUntil":"2026-12-26T10:00:10Z"}""")
        vm.confirm()
        until("sent") { said() == R.string.scheduled_done_now }
        assertNull(vm.state.value.dialog)
    }
}

internal class MemoryTakeBacks : TakeBackStore {
    private val entries = CopyOnWriteArrayList<TakeBack>()
    override fun all() = entries.toList()
    override fun put(entry: TakeBack) { remove(entry.id); entries += entry }
    override fun remove(id: String) { entries.removeIf { it.id == id } }
    override fun clear() = entries.clear()
}
