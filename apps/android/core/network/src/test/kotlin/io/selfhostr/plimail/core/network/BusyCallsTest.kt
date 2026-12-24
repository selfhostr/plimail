package io.selfhostr.plimail.core.network

import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

class BusyCallsTest {
    private val server = MockWebServer()
    private val http = OkHttpClient()
    private val calls = BusyCallFactory(http)

    @AfterEach
    fun close() {
        http.dispatcher.cancelAll()
        server.shutdown()
    }

    private fun answer(status: Int, body: String, after: String = "1") =
        server.enqueue(MockResponse().setResponseCode(status).setHeader("Retry-After", after).setBody(body))

    private fun call(path: String = "/api/x", post: Boolean = false): Call {
        val request = Request.Builder().url(server.url(path))
        if (post) request.post("{}".toRequestBody())
        return calls.newCall(request.build())
    }

    private fun Call.sent(): CompletableFuture<Pair<Int, String>> {
        val out = CompletableFuture<Pair<Int, String>>()
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                out.completeExceptionally(e)
            }

            override fun onResponse(call: Call, response: Response) {
                out.complete(response.use { it.code to it.body!!.string() })
            }
        })
        return out
    }

    private fun CompletableFuture<Pair<Int, String>>.now() = get(10, TimeUnit.SECONDS)

    @Test
    fun `a read waits and is sent again, both ways of calling`() {
        repeat(2) {
            answer(503, BUSY)
            answer(200, "ok")
        }
        val from = System.nanoTime()
        assertEquals(200 to "ok", call().sent().now())
        assertTrue(System.nanoTime() - from >= 900_000_000)
        assertEquals(200 to "ok", call().execute().use { it.code to it.body!!.string() })
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `after two more tries the answer is passed on, readable`() {
        repeat(3) { answer(503, BUSY) }
        assertEquals(503 to BUSY, call().sent().now())
        assertEquals(3, server.requestCount)
    }

    @Test
    fun `a write and another 503 are passed on at once`() {
        answer(503, BUSY)
        assertEquals(503, call(post = true).sent().now().first)
        answer(503, """{"error":"off","code":"caldav_read_only"}""")
        assertEquals(503, call().sent().now().first)
        assertEquals(2, server.requestCount)
    }

    /** OkHttp runs five calls at a time to one server: reads that wait must not count. */
    @Test
    fun `a write goes out while many reads wait`() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                if (request.method == "POST") MockResponse().setBody("sent")
                else MockResponse().setResponseCode(503).setHeader("Retry-After", "15").setBody(BUSY)
        }
        val reads = List(8) { call("/api/read/$it") }
        reads.forEach { it.sent() }
        repeat(8) { server.takeRequest(5, TimeUnit.SECONDS) }
        val from = System.nanoTime()
        assertEquals(200 to "sent", call(post = true).sent().now())
        assertTrue(System.nanoTime() - from < 3_000_000_000)
        reads.forEach { it.cancel() }
    }

    @Test
    fun `a call given up while it waits ends at once, once, and asks nothing more`() {
        answer(503, BUSY, after = "15")
        val call = call()
        val sent = call.sent()
        server.takeRequest(5, TimeUnit.SECONDS)
        // the answer is read, the wait has begun
        assertNull(runCatching { sent.get(500, TimeUnit.MILLISECONDS) }.exceptionOrNull().takeUnless { it is TimeoutException })
        call.cancel()
        assertTrue(runCatching { sent.get(1, TimeUnit.SECONDS) }.exceptionOrNull()?.cause is IOException)
        assertTrue(call.isCanceled())
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `only a 503 of another kind means switched off`() {
        assertTrue(ApiException(503, null).isSwitchedOff)
        assertTrue(ApiException(503, ErrorPayload("off", "caldav_read_only")).isSwitchedOff)
        assertEquals(false, ApiException(503, ErrorPayload("busy", "server_busy")).isSwitchedOff)
    }

    private companion object {
        const val BUSY = """{"error":"The server is busy, try again in a moment","code":"server_busy"}"""
    }
}
