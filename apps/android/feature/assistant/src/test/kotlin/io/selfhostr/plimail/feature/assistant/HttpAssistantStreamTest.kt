package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.api.models.AiChatBody
import io.selfhostr.plimail.api.models.AiChatContext
import io.selfhostr.plimail.api.models.AiChatMessage
import io.selfhostr.plimail.api.models.AiChatRole
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
class HttpAssistantStreamTest {
    private val mock = MockServer()
    private val stream = HttpAssistantStream(PlimailHttp.client(mock.current))

    @AfterEach
    fun close() = mock.close()

    private fun waitFor(what: String, condition: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!condition()) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what" }
            Thread.sleep(5)
        }
    }

    @Test
    fun `a stop is a cancellation even when the read it woke ends first`() {
        mock.server.enqueue(
            MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream")
                // The first event arrives, then the stream stalls.
                .setBody("event: delta\ndata: {\"text\":\"Debut\"}\n\n" + ":".repeat(500) + "\n")
                .throttleBody(40, 1, TimeUnit.SECONDS),
        )
        // The collector resumes only when told to: the order that made the stop a failure is forced.
        val main = StandardTestDispatcher()
        var first: ChatEvent? = null
        var ended: Throwable? = null
        val job = CoroutineScope(main + Job()).launch {
            try {
                stream.chat(
                    AiChatBody(
                        messages = listOf(AiChatMessage(AiChatRole.USER, "Bonjour")),
                        context = AiChatContext(draft = null, replyTo = null, message = null, search = true),
                    ),
                ).collect { if (first == null) first = it }
            } catch (e: Throwable) {
                ended = e
                throw e
            }
        }
        waitFor("the first event") {
            main.scheduler.advanceUntilIdle()
            first != null
        }
        job.cancel()
        // The stream's own coroutine (under the collect's scope) ends, woken by the closed call.
        waitFor("the stream to end") { job.children.all { scope -> scope.children.none() } }
        main.scheduler.advanceUntilIdle()
        assertTrue(job.isCompleted)
        assertTrue(ended is CancellationException, "ended with $ended")
    }
}
