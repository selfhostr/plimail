package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList

private val FOUND = """{"id":"m1","accountId":"a1","folder":"INBOX","subject":"Facture novembre","fromName":"Swisscom",
"fromEmail":"facture@swisscom.ch","date":"2026-11-30T08:00:00Z","snippet":"Votre facture","isRead":false,"hasAttachments":true}""".replace("\n", "")

private fun conversation(id: String, title: String = "Bonjour", vararg messages: String) =
    """{"id":"$id","title":"$title","updatedAt":"2026-12-13T10:00:00Z","messages":[${messages.joinToString(",")}]}"""

class AssistantViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val routes = ConcurrentHashMap<String, ConcurrentLinkedQueue<MockResponse>>()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val mock = MockServer().apply {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val queue = routes[key] ?: return MockResponse().setResponseCode(404).setBody("""{"error":"no route $key"}""")
                return if (queue.size > 1) queue.poll()!! else queue.peek()!!
            }
        }
    }
    private val client = PlimailHttp.client(mock.current)
    private val vm = AssistantViewModel(AssistantRepository(mock.api()), HttpAssistantStream(client))

    @AfterEach
    fun close() = mock.close()

    private fun on(route: String, status: Int, body: String) {
        routes.getOrPut(route) { ConcurrentLinkedQueue() }
            .add(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body))
    }

    private fun onStream(events: String) {
        routes.getOrPut("POST /api/ai/chat") { ConcurrentLinkedQueue() }
            .add(MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream").setBody(events))
    }

    private fun sent(route: String) = requests.filter { "${it.method} ${it.requestUrl!!.encodedPath}" == route }

    private fun until(what: String, condition: (AssistantUiState) -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!condition(vm.state.value)) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what: ${vm.state.value}" }
            Thread.sleep(5)
        }
    }

    private fun json(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.clone().readUtf8()).jsonObject

    private val answer = "event: delta\ndata: {\"text\":\"Voici \"}\n\nevent: delta\ndata: {\"text\":\"la facture.\"}\n\nevent: done\ndata: {}\n\n"

    @Test
    fun `a question streams the answer and the conversation is saved, then replaced by the next answer`() {
        onStream(answer)
        onStream(answer)
        on("POST /api/ai/conversations", 200, conversation("c1"))
        on("PUT /api/ai/conversations/c1", 200, conversation("c1"))
        vm.setDraft("  Ma facture Swisscom ")
        vm.send()
        until("answer") { !it.running && it.conversationId == "c1" }
        val s = vm.state.value
        assertEquals(listOf(true to "Ma facture Swisscom", false to "Voici la facture."), s.turns.map { it.fromUser to it.text })
        assertEquals("", s.draft)

        val chat = json(sent("POST /api/ai/chat").single())
        assertEquals(listOf("user"), chat["messages"]!!.jsonArray.map { it.jsonObject["role"]!!.jsonPrimitive.content })
        assertTrue(chat["context"]!!.jsonObject["search"]!!.jsonPrimitive.boolean)
        // The required nullable keys are there, as the server's schema asks.
        assertTrue("draft" in chat["context"]!!.jsonObject && "replyTo" in chat["context"]!!.jsonObject)
        val created = json(sent("POST /api/ai/conversations").single())["messages"]!!.jsonArray
        assertEquals(listOf("user", "assistant"), created.map { it.jsonObject["role"]!!.jsonPrimitive.content })

        vm.setDraft("Et celle d'octobre ?")
        vm.send()
        until("second answer") { !it.running && sent("PUT /api/ai/conversations/c1").isNotEmpty() }
        assertEquals(4, json(sent("PUT /api/ai/conversations/c1").single())["messages"]!!.jsonArray.size)
        assertEquals(3, json(sent("POST /api/ai/chat").last())["messages"]!!.jsonArray.size)
    }

    @Test
    fun `search mode shows the searches and the mails found, and the switch is sent`() {
        onStream(
            "event: search\ndata: {\"query\":\"facture swisscom\"}\n\n" +
                "event: delta\ndata: {\"text\":\"Je l'ai trouvée.\"}\n\n" +
                "event: found\ndata: {\"messages\":[$FOUND]}\n\nevent: done\ndata: {}\n\n",
        )
        on("POST /api/ai/conversations", 200, conversation("c1"))
        vm.setSearching(false)
        vm.setDraft("facture")
        vm.send()
        until("saved") { !it.running && it.conversationId == "c1" }
        assertFalse(json(sent("POST /api/ai/chat").single())["context"]!!.jsonObject["search"]!!.jsonPrimitive.boolean)
        val answer = vm.state.value.turns.last()
        assertEquals(listOf("facture swisscom"), answer.searches)
        assertEquals(listOf("m1"), answer.found.map { it.id })
        // What was searched and found is saved with the answer, for the history.
        val stored = json(sent("POST /api/ai/conversations").single())["messages"]!!.jsonArray.last().jsonObject
        assertEquals("facture swisscom", stored["searches"]!!.jsonArray.single().jsonPrimitive.content)
        assertEquals("m1", stored["found"]!!.jsonArray.single().jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an error event after the first words keeps them, names the failure and still saves`() {
        onStream("event: delta\ndata: {\"text\":\"Début\"}\n\nevent: error\ndata: {\"error\":\"quota\",\"code\":\"ai_quota\",\"retryAfter\":60}\n\n")
        on("POST /api/ai/conversations", 200, conversation("c1"))
        vm.setDraft("Bonjour")
        vm.send()
        until("failed") { !it.running && it.failure != null && it.conversationId == "c1" }
        assertEquals(AssistantFailure.Quota, vm.state.value.failure)
        assertEquals("Début", vm.state.value.turns.last().text)
    }

    @Test
    fun `a refusal before the stream is a failure, and an empty answer is dropped`() {
        routes["POST /api/ai/chat"] = ConcurrentLinkedQueue(
            listOf(MockResponse().setResponseCode(409).setHeader("Content-Type", "application/json").setBody("""{"error":"x","code":"ai_not_configured"}""")),
        )
        vm.setDraft("Bonjour")
        vm.send()
        until("failed") { !it.running && it.failure != null }
        assertEquals(AssistantFailure.NotConfigured, vm.state.value.failure)
        assertEquals(listOf(true), vm.state.value.turns.map { it.fromUser })
    }

    @Test
    fun `a stream that ends without done is a failure`() {
        onStream("event: delta\ndata: {\"text\":\"Coupé\"}\n\n")
        on("POST /api/ai/conversations", 200, conversation("c1"))
        vm.setDraft("Bonjour")
        vm.send()
        // The cut answer is saved too: waiting for it keeps that call from landing on Dispatchers.Main after teardown.
        until("failed and saved") { !it.running && it.failure != null && it.conversationId == "c1" }
        assertEquals(AssistantFailure.Unreachable, vm.state.value.failure)
        assertEquals("Coupé", vm.state.value.turns.last().text)
    }

    @Test
    fun `stop ends the run and keeps what came`() {
        routes["POST /api/ai/chat"] = ConcurrentLinkedQueue(
            listOf(
                MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream")
                    // The first event arrives, then the stream stalls: only "Arrêter" ends it.
                    .setBody("event: delta\ndata: {\"text\":\"Debut\"}\n\n" + ":".repeat(500) + "\n")
                    .throttleBody(40, 1, java.util.concurrent.TimeUnit.SECONDS),
            ),
        )
        on("POST /api/ai/conversations", 200, conversation("c1"))
        vm.setDraft("Bonjour")
        vm.send()
        until("running") { it.running && it.turns.lastOrNull()?.text == "Debut" }
        assertFalse(vm.state.value.canSend)
        vm.stop()
        until("stopped") { !it.running && it.conversationId == "c1" }
        assertEquals("Debut", vm.state.value.turns.last().text)
        assertNull(vm.state.value.failure)
    }

    @Test
    fun `a conversation deleted elsewhere is saved again as a new one`() {
        onStream(answer)
        onStream(answer)
        on("POST /api/ai/conversations", 200, conversation("c1"))
        on("POST /api/ai/conversations", 200, conversation("c2"))
        on("PUT /api/ai/conversations/c1", 404, """{"error":"not found"}""")
        vm.setDraft("Un")
        vm.send()
        until("first save") { it.conversationId == "c1" && !it.running }
        vm.setDraft("Deux")
        vm.send()
        until("second save") { it.conversationId == "c2" }
        assertEquals(2, sent("POST /api/ai/conversations").size)
    }

    @Test
    fun `a new conversation clears the chat, and the next save creates another one`() {
        onStream(answer)
        onStream(answer)
        on("POST /api/ai/conversations", 200, conversation("c1"))
        on("POST /api/ai/conversations", 200, conversation("c2"))
        vm.setDraft("Un")
        vm.send()
        until("saved") { it.conversationId == "c1" }
        vm.newConversation()
        assertEquals(emptyList<ChatTurn>(), vm.state.value.turns)
        assertNull(vm.state.value.conversationId)
        vm.setDraft("Deux")
        vm.send()
        until("saved again") { it.conversationId == "c2" }
        assertTrue(sent("PUT /api/ai/conversations/c1").isEmpty())
        // The new conversation sends only its own messages.
        assertEquals(1, json(sent("POST /api/ai/chat").last())["messages"]!!.jsonArray.size)
    }

    @Test
    fun `the history lists, opens, deletes one and deletes all`() {
        on(
            "GET /api/ai/conversations", 200,
            """{"conversations":[{"id":"c1","title":"Facture","updatedAt":"2026-12-13T10:00:00Z"},{"id":"c2","title":"Voyage","updatedAt":"2026-12-12T10:00:00Z"}]}""",
        )
        on(
            "GET /api/ai/conversations/c1", 200,
            conversation(
                "c1", "Facture",
                """{"role":"user","content":"Ma facture"}""",
                """{"role":"assistant","content":"Voilà","searches":["facture"],"found":[$FOUND]}""",
            ),
        )
        on("DELETE /api/ai/conversations/c2", 200, """{"ok":true}""")
        on("DELETE /api/ai/conversations", 200, """{"deleted":1}""")
        vm.openHistory()
        until("list") { it.history?.items != null }
        assertEquals(listOf("c1", "c2"), vm.state.value.history!!.items!!.map { it.id })

        vm.delete("c2")
        until("deleted") { it.history?.items?.size == 1 }
        assertEquals(1, sent("DELETE /api/ai/conversations/c2").size)

        vm.open("c1")
        until("opened") { it.history == null }
        val s = vm.state.value
        assertEquals("c1", s.conversationId)
        assertEquals(listOf(true to "Ma facture", false to "Voilà"), s.turns.map { it.fromUser to it.text })
        assertEquals(listOf("m1"), s.turns.last().found.map { it.id })
        assertEquals(listOf("facture"), s.turns.last().searches)

        // Deleting the open conversation empties the chat.
        vm.openHistory()
        until("list again") { it.history?.items != null }
        vm.askDeleteAll(true)
        assertTrue(vm.state.value.history!!.confirmDeleteAll)
        vm.deleteAll()
        until("all deleted") { it.history?.items?.isEmpty() == true }
        assertEquals(1, sent("DELETE /api/ai/conversations").size)
        assertEquals(emptyList<ChatTurn>(), vm.state.value.turns)
        assertNull(vm.state.value.conversationId)
    }

    @Test
    fun `a history that cannot load says so and can be asked again`() {
        on("GET /api/ai/conversations", 500, """{"error":"boom"}""")
        vm.openHistory()
        until("failed") { it.history?.failed == true }
        routes["GET /api/ai/conversations"] = ConcurrentLinkedQueue(
            listOf(MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody("""{"conversations":[]}""")),
        )
        vm.loadHistory()
        until("loaded") { it.history?.items != null }
        assertFalse(vm.state.value.history!!.failed)
    }

    @Test
    fun `a mail the assistant reads is a line once, is kept with the conversation, and a look at the calendar is none`() {
        onStream(
            "event: search\ndata: {\"query\":\"facture\"}\n\n" +
                "event: read\ndata: {\"message\":$FOUND}\n\n" +
                "event: read\ndata: {\"calendar\":{\"from\":\"2026-12-24\",\"to\":\"2026-12-30\"}}\n\n" +
                "event: read\ndata: {\"message\":$FOUND}\n\n" +
                "event: delta\ndata: {\"text\":\"Voici.\"}\n\nevent: done\ndata: {}\n\n",
        )
        on("POST /api/ai/conversations", 200, conversation("c1"))
        vm.setDraft("Ma facture")
        vm.send()
        until("answer") { !it.running && it.conversationId == "c1" }
        val turn = vm.state.value.turns.last()
        assertEquals(listOf("m1"), turn.reads.map { it.id })
        assertEquals("Facture novembre", turn.reads.single().subject)
        val stored = json(sent("POST /api/ai/conversations").single())["messages"]!!.jsonArray.last().jsonObject
        assertEquals("m1", stored["reads"]!!.jsonArray.single().jsonObject["message"]!!.jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test
    fun `what the assistant may not look up is asked, and the same question goes again with other mails allowed`() {
        onStream("event: delta\ndata: {\"text\":\"Je ne peux pas.\"}\n\nevent: ask\ndata: {\"searches\":[\"from:marc devis\"]}\n\nevent: done\ndata: {}\n\n")
        onStream(answer)
        on("POST /api/ai/conversations", 200, conversation("c1"))
        on("PUT /api/ai/conversations/c1", 200, conversation("c1"))
        vm.setDraft("Retrouve le devis de Marc")
        vm.send()
        until("first answer") { !it.running && it.turns.last().asks != null }
        assertEquals(OtherMailsAsk(listOf("from:marc devis"), null), vm.state.value.turns.last().asks)
        assertNull(json(sent("POST /api/ai/chat").single())["context"]!!.jsonObject["otherMails"])

        vm.allowOtherMails()
        until("second answer") { !it.running && sent("POST /api/ai/chat").size == 2 && it.turns.last().text == "Voici la facture." }
        val again = json(sent("POST /api/ai/chat").last())
        assertTrue(again["context"]!!.jsonObject["otherMails"]!!.jsonPrimitive.boolean)
        // The question once, without the first answer.
        assertEquals(listOf("user"), again["messages"]!!.jsonArray.map { it.jsonObject["role"]!!.jsonPrimitive.content })
        assertEquals(2, vm.state.value.turns.size)
        assertNull(vm.state.value.turns.last().asks)
    }
}
