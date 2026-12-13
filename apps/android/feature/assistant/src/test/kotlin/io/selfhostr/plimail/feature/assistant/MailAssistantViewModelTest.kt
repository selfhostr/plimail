package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class MailAssistantViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val vm = MailAssistantViewModel(AssistantRepository(mock.api()))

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

        mock.enqueueJson(200, """{"action":"translate","text":"Hello."}""")
        vm.run("m1", MailAction.Translate)
        until("translation") { !it.running && it.text == "Hello." }
        // The language is the settings' (`translateTo`): the app sends none.
        assertNull(lastBody()["options"])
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
        vm.run("m1", MailAction.Translate)
        until("unreachable") { it.failure != null }
        assertEquals(AssistantFailure.Unreachable, vm.state.value.failure)

        mock.server.enqueue(MockResponse().setResponseCode(409).setHeader("Content-Type", "application/json").setBody("""{"error":"x","code":"ai_not_configured"}"""))
        vm.retry("m1")
        until("not configured") { it.failure == AssistantFailure.NotConfigured }
    }
}
