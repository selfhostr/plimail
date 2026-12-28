package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class MailAssistantViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val vm = MailAssistantViewModel(AssistantRepository(mock.api()), HttpAssistantStream(PlimailHttp.client(mock.current)))

    private fun enqueueStream(events: String) {
        mock.server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream").setBody(events))
    }

    private val settings = """{"enabled":true,"source":"instance","instance":{"provider":"ollama","label":"Ollama","model":"m","local":true},
"provider":null,"model":null,"baseUrl":null,"hasKey":false,"translateTo":"de","providers":[]}""".replace("\n", "")

    @AfterEach
    fun close() = mock.close()

    private fun until(what: String, condition: (MailAssistantState) -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!condition(vm.state.value)) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what: ${vm.state.value}" }
            Thread.sleep(5)
        }
    }

    private fun lastBody() = Json.parseToJsonElement(mock.server.takeRequest().body.readUtf8()).jsonObject

    @Test
    fun `summarize, reply and translate run on the message and show the text`() {
        mock.enqueueJson(200, """{"action":"summarize","text":"Le résumé."}""")
        vm.run("m1", MailAction.Summarize)
        until("summary") { !it.running && it.text.isNotEmpty() }
        assertEquals("Le résumé.", vm.state.value.text)
        val first = mock.server.takeRequest()
        assertEquals("POST /api/ai/run", "${first.method} ${first.requestUrl!!.encodedPath}")
        val body = Json.parseToJsonElement(first.body.readUtf8()).jsonObject
        assertEquals("summarize", body["action"]!!.jsonPrimitive.content)
        assertEquals("m1", body["messageId"]!!.jsonPrimitive.content)

        mock.enqueueJson(200, """{"action":"reply","text":"Bonjour, c'est d'accord."}""")
        vm.run("m1", MailAction.Reply)
        until("reply") { !it.running && it.action == MailAction.Reply && it.text.isNotEmpty() }
        assertEquals("reply", lastBody()["action"]!!.jsonPrimitive.content)

        mock.enqueueJson(200, settings)
        mock.enqueueJson(200, """{"action":"translate","text":"Hello."}""")
        vm.run("m1", MailAction.Translate)
        until("translation") { !it.running && it.text == "Hello." }
        assertEquals("GET /api/ai/settings", mock.server.takeRequest().let { "${it.method} ${it.requestUrl!!.encodedPath}" })
        // "Traduire" names the language of the settings (`translateTo`), as iOS does.
        assertEquals("de", lastBody()["options"]!!.jsonObject["language"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a streamed answer shows piece by piece, then the result replaces it`() {
        enqueueStream(
            "event: delta\ndata: {\"text\":\"Le \"}\n\nevent: delta\ndata: {\"text\":\"résumé.\"}\n\n" +
                "event: result\ndata: {\"action\":\"summarize\",\"text\":\"Le résumé.\"}\n\n",
        )
        vm.run("m1", MailAction.Summarize)
        until("summary") { it.done }
        assertEquals("Le résumé.", vm.state.value.text)
        assertFalse(vm.state.value.running)
        val request = mock.server.takeRequest()
        assertTrue(request.getHeader("Accept")!!.contains("text/event-stream"))
    }

    @Test
    fun `an answer sent as one delta shows too`() {
        enqueueStream(
            "event: delta\ndata: {\"text\":\"Tout en une fois.\"}\n\n" +
                "event: result\ndata: {\"action\":\"reply\",\"text\":\"Tout en une fois.\"}\n\n",
        )
        vm.run("m1", MailAction.Reply)
        until("reply") { it.done }
        assertEquals("Tout en une fois.", vm.state.value.text)
    }

    @Test
    fun `the language is sent only for a translation, and asked once`() {
        mock.enqueueJson(200, settings)
        mock.enqueueJson(200, """{"action":"translate","text":"Hallo."}""")
        vm.run("m1", MailAction.Translate)
        until("first") { it.done }
        mock.server.takeRequest()
        mock.server.takeRequest()
        mock.enqueueJson(200, """{"action":"translate","text":"Hallo."}""")
        vm.retry("m1")
        until("second") { it.done && mock.server.requestCount == 3 }
        assertEquals("de", lastBody()["options"]!!.jsonObject["language"]!!.jsonPrimitive.content)
    }

    @Test
    fun `settings that cannot be read leave the language to the server`() {
        mock.enqueueJson(500, """{"error":"x"}""")
        mock.enqueueJson(200, """{"action":"translate","text":"Hello."}""")
        vm.run("m1", MailAction.Translate)
        until("translation") { it.done }
        mock.server.takeRequest()
        assertNull(lastBody()["options"])
    }

    @Test
    fun `tasks come as JSON with their list`() {
        mock.enqueueJson(200, """{"action":"tasks","text":"","tasks":[{"summary":"Envoyer le rapport","description":null,"due":{"value":"2026-12-04","dateOnly":true}}]}""")
        vm.run("m1", MailAction.Tasks)
        until("tasks") { it.done }
        assertEquals("Envoyer le rapport", vm.state.value.tasks.single().summary)
        assertTrue(lastBody()["options"]!!.jsonObject.containsKey("timeZone"))
    }

    @Test
    fun `a stream cut before its result, or an error event, is a failure`() {
        enqueueStream("event: delta\ndata: {\"text\":\"Le \"}\n\n")
        vm.run("m1", MailAction.Summarize)
        until("cut") { !it.running && it.failure != null }
        assertEquals(AssistantFailure.Unreachable, vm.state.value.failure)

        enqueueStream("event: delta\ndata: {\"text\":\"Le \"}\n\nevent: error\ndata: {\"error\":\"q\",\"code\":\"ai_quota\"}\n\n")
        vm.retry("m1")
        until("error") { !it.running && it.failure == AssistantFailure.Quota }
    }

    @Test
    fun `a question is sent as the prompt and the answer replaces the previous one`() {
        mock.enqueueJson(200, """{"action":"summarize","text":"Le résumé."}""")
        vm.run("m1", MailAction.Summarize)
        until("summary") { it.text == "Le résumé." }
        mock.server.takeRequest()

        mock.enqueueJson(200, """{"action":"ask","text":"Jeudi à 10 h."}""")
        vm.setQuestion("  Quand est la réunion ? ")
        vm.ask("m1")
        until("answer") { !it.running && it.text == "Jeudi à 10 h." }
        val body = lastBody()
        assertEquals("ask", body["action"]!!.jsonPrimitive.content)
        assertEquals("Quand est la réunion ?", body["options"]!!.jsonObject["prompt"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an empty question asks nothing`() {
        vm.setQuestion("   ")
        vm.ask("m1")
        assertEquals(0, mock.server.requestCount)
        assertNull(vm.state.value.action)
    }

    @Test
    fun `a failure is named, and retry runs the same action again`() {
        mock.server.enqueue(MockResponse().setResponseCode(429).setHeader("Content-Type", "application/json").setBody("""{"error":"q","code":"ai_quota","retryAfter":30}"""))
        vm.run("m1", MailAction.Summarize)
        until("failed") { !it.running && it.failure != null }
        assertEquals(AssistantFailure.Quota, vm.state.value.failure)
        assertEquals("", vm.state.value.text)

        mock.enqueueJson(200, """{"action":"summarize","text":"Enfin."}""")
        vm.retry("m1")
        until("retried") { it.text == "Enfin." }
        assertNull(vm.state.value.failure)
        assertEquals(2, mock.server.requestCount)
        assertTrue(vm.state.value.action == MailAction.Summarize)
    }

    @Test
    fun `an unreachable provider and a refusal map to their failures`() {
        mock.server.enqueue(MockResponse().setResponseCode(502).setHeader("Content-Type", "application/json").setBody("""{"error":"x","code":"ai_unreachable"}"""))
        vm.run("m1", MailAction.Summarize)
        until("unreachable") { it.failure != null }
        assertEquals(AssistantFailure.Unreachable, vm.state.value.failure)

        mock.server.enqueue(MockResponse().setResponseCode(409).setHeader("Content-Type", "application/json").setBody("""{"error":"x","code":"ai_not_configured"}"""))
        vm.retry("m1")
        until("not configured") { it.failure == AssistantFailure.NotConfigured }
    }
}
