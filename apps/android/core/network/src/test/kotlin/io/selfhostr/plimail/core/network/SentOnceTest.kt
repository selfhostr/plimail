package io.selfhostr.plimail.core.network

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicInteger

/** A server that reads the whole request, acts, and closes without an answer. */
class SentOnceTest {
    private val writes = AtomicInteger()
    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.method == "GET") return MockResponse().setBody("{}")
                writes.incrementAndGet()
                return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
            }
        }
        start()
    }
    private val client = PlimailHttp.client(CurrentServer().apply { set(ServerUrl.parse(server.url("/").toString())!!, "plmd_t") })

    @AfterEach
    fun close() = server.shutdown()

    private fun written(path: String, key: String? = null, method: String = "POST"): Int {
        fun request() = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + path)
        // A connection kept from an earlier answer: OkHttp takes a new one and sends again when it drops.
        client.newCall(request().build()).execute().use { it.body!!.string() }
        writes.set(0)
        val call = request().method(method, "{}".toRequestBody("application/json".toMediaType())).apply { key?.let { header("X-Idempotency-Key", it) } }
        assertTrue(runCatching { client.newCall(call.build()).execute().close() }.isFailure)
        return writes.get()
    }

    @Test
    fun `what adds something is written once`() {
        for (path in listOf(
            "api/mail/draft", "api/mail/attachments", "api/calendar/events", "api/calendar/invitations/reply", "api/calendar/events/e1/reply",
            "api/contacts", "api/address-books/b1/contacts", "api/accounts", "api/labels", "api/rules", "api/signatures", "api/mail/folders",
            "api/mail/scheduled/s1/hold", "api/auth/unlock", "api/chat/teams", "api/mail/send",
        )) assertEquals(1, written(path), path)
    }

    @Test
    fun `what has a key, or sets a state, may still be repeated`() {
        assertTrue(written("api/mail/send", key = "k") > 1)
        assertTrue(written("api/mail/scheduled") > 1)
        assertTrue(written("api/mail/messages/bulk-read") > 1)
        assertTrue(written("api/calendar/events/e1", method = "PATCH") > 1)
    }
}
