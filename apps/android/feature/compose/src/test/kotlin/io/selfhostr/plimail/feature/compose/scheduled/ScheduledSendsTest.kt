package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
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
    private val sends = ScheduledSends(repo, HttpAttachmentUploader(client), network, undo, watcher, scope)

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
