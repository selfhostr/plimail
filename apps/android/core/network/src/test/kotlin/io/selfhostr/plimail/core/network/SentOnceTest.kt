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
        // An older server ignores the key of a creation: the app asks it first, OkHttp cannot.
        for (path in listOf("api/calendar/events", "api/contacts", "api/address-books/b1/contacts")) assertEquals(1, written(path, key = "k"), path)
        assertTrue(written("api/mail/scheduled") > 1)
        assertTrue(written("api/mail/messages/bulk-read") > 1)
        assertTrue(written("api/calendar/events/e1", method = "PATCH") > 1)
    }

    /** A connection the way forgot while it slept: what is written on it is lost, and nothing said so before. */
    private fun afterSleep(ms: Long, path: String): Int {
        var clock = 1_800_000_000_000L
        MockWebServer().use { forgotten ->
            forgotten.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = when {
                    request.method == "GET" -> MockResponse().setBody("{}")
                    request.sequenceNumber > 0 -> MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    else -> MockResponse().setBody("{}").also { writes.incrementAndGet() }
                }
            }
            forgotten.start()
            val server = CurrentServer().apply { set(ServerUrl.parse(forgotten.url("/").toString())!!, "plmd_t") }
            val phone = PlimailHttp.client(server, now = { clock })
            fun request() = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + path)
            phone.newCall(request().build()).execute().use { it.body!!.string() }
            clock += ms
            writes.set(0)
            runCatching { phone.newCall(request().post("{}".toRequestBody("application/json".toMediaType())).build()).execute().close() }
            return writes.get()
        }
    }

    @Test
    fun `after a sleep, what is written once goes on a new connection and arrives`() {
        assertEquals(1, afterSleep(7_000, "api/mail/draft"))
        assertEquals(1, afterSleep(900_000, "api/chat/conversations/c1/messages"))
        // The clock of the phone was set back: not known, so a new one too.
        assertEquals(1, afterSleep(-60_000, "api/calendar/events"))
        // Without a sleep the connection is kept, as any other request does.
        assertEquals(0, afterSleep(1_000, "api/mail/draft"))
    }
}
