package io.selfhostr.plimail.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

class AnswerLimitTest {
    @Test
    fun `an answer over the limit is refused, whether or not it says its size`() {
        val client = OkHttpClient.Builder().addInterceptor(AnswerLimitInterceptor(10_000)).build()
        MockWebServer().use { server ->
            fun get(answer: MockResponse): String {
                server.enqueue(answer)
                return client.newCall(Request.Builder().url(server.url("/")).build()).execute().use { it.body!!.string() }
            }
            assertEquals(10_000, get(MockResponse().setBody("a".repeat(10_000))).length)
            assertEquals(10_000, get(MockResponse().setChunkedBody("a".repeat(10_000), 1000)).length)
            assertThrows<AnswerTooLargeException> { get(MockResponse().setBody("a".repeat(10_001))) }
            assertThrows<AnswerTooLargeException> { get(MockResponse().setChunkedBody("a".repeat(50_000), 1000)) }
        }
    }

    @Test
    fun `the calendar's answers have a limit`() {
        MockWebServer().use { server ->
            val current = CurrentServer().apply { set(ServerUrl.parse(server.url("/").toString())!!, "plmd_t") }
            val api = NetworkModule.calendarApi(PlimailHttp.client(current))
            server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setChunkedBody(" ".repeat(9 * 1024 * 1024), 65_536))
            assertThrows<AnswerTooLargeException> { kotlinx.coroutines.runBlocking { api.calendarListEvents("a", "b", null) } }
        }
    }
}
