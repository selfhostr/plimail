package io.selfhostr.plimail.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ServerBusyInterceptorTest {
    private val server = MockWebServer()
    private var slept = 0L
    private val http = OkHttpClient.Builder().addInterceptor(ServerBusyInterceptor(sleep = { slept += it })).build()

    @AfterEach
    fun close() = server.shutdown()

    private fun answer(status: Int, body: String) =
        server.enqueue(MockResponse().setResponseCode(status).setHeader("Retry-After", "5").setBody(body))

    private fun call(post: Boolean = false): Pair<Int, String> {
        val request = Request.Builder().url(server.url("/api/x"))
        if (post) request.post("{}".toRequestBody())
        return http.newCall(request.build()).execute().use { it.code to it.body!!.string() }
    }

    @Test
    fun `a read waits and is sent again`() {
        answer(503, BUSY)
        answer(200, "ok")
        assertEquals(200 to "ok", call())
        assertEquals(5_000L, slept)
    }

    @Test
    fun `after two more tries the answer is passed on, readable`() {
        repeat(3) { answer(503, BUSY) }
        assertEquals(503 to BUSY, call())
        assertEquals(3, server.requestCount)
    }

    @Test
    fun `a write and another 503 are passed on at once`() {
        answer(503, BUSY)
        assertEquals(503, call(post = true).first)
        answer(503, """{"error":"off","code":"caldav_read_only"}""")
        assertEquals(503, call().first)
        assertEquals(2, server.requestCount)
        assertEquals(0L, slept)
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
