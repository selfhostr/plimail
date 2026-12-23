package io.selfhostr.plimail.core.network

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PublicFilesTest {
    private val current = CurrentServer().apply { set(ServerUrl.parse("https://mail.example.org")!!, "plmd_secret") }

    private fun sent(path: String): Request {
        var seen: Request? = null
        val last = Interceptor { chain ->
            seen = chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("ok").body("{}".toResponseBody()).build()
        }
        PlimailHttp.client(current).newBuilder().addInterceptor(last).build()
            .newCall(Request.Builder().url("http://plimail.invalid$path").build()).execute().close()
        return seen!!
    }

    @Test
    fun `the animated emoji are asked without the session token, the api with it`() {
        assertNull(sent("/emoji-anim/index.json").header("Authorization"))
        assertNull(sent("/emoji-anim/1f44d.webp").header("Authorization"))
        assertEquals("Bearer plmd_secret", sent("/api/chat/me").header("Authorization"))
    }

    @Test
    fun `only the emoji folder is public`() {
        assertTrue(isPublicPath("https://h.example/emoji-anim/1f44d.webp".toHttpUrl()))
        assertTrue(isPublicPath("https://h.example/plimail/emoji-anim/index.json".toHttpUrl()))
        assertFalse(isPublicPath("https://h.example/api/chat/me".toHttpUrl()))
        assertFalse(isPublicPath("https://h.example/api/x?emoji-anim".toHttpUrl()))
    }

    @Test
    fun `a redirect on a public file is refused, on another path it passes`() {
        fun answer(path: String, code: Int): Response {
            val request = Request.Builder().url("https://h.example$path").build()
            val chain = object : Interceptor.Chain {
                override fun request() = request
                override fun proceed(request: Request) = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("m")
                    .header("Location", "https://login.example/").body("".toResponseBody()).build()
                override fun connection() = null
                override fun call() = throw UnsupportedOperationException()
                override fun connectTimeoutMillis() = 0
                override fun withConnectTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
                override fun readTimeoutMillis() = 0
                override fun withReadTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
                override fun writeTimeoutMillis() = 0
                override fun withWriteTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
            }
            return PublicNoRedirectInterceptor().intercept(chain)
        }
        assertThrows(RedirectRefusedException::class.java) { answer("/emoji-anim/index.json", 302) }
        assertEquals(302, answer("/api/chat/me", 302).code)
        assertEquals(200, answer("/emoji-anim/index.json", 200).code)
    }
}
