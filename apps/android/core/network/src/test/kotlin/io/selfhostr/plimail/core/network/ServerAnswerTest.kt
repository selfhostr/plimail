package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthUnlockRequest
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Our server or something else, and nothing of a request to another host (specs/mobile-offline.md). */
class ServerAnswerTest {
    private val server = MockWebServer().apply { start() }

    /** The sign-in page of a Wi-Fi, on another host: `localhost` for the app, `127.0.0.1` for it. */
    private val portal = MockWebServer().apply { start() }
    private val current = CurrentServer().apply { set(ServerUrl.parse("http://localhost:${server.port}")!!, "plmd_t") }
    private val client = PlimailHttp.client(current, OkHttpClient.Builder().callTimeout(2, TimeUnit.SECONDS))
    private val api = PlimailHttp.retrofit(client).create(AuthApi::class.java)
    private val portalUrl = "http://127.0.0.1:${portal.port}/login"
    private var signedOut = 0

    init {
        current.onInvalidToken = { signedOut++ }
    }

    @AfterEach
    fun close() {
        server.shutdown()
        portal.shutdown()
    }

    private fun answer(code: Int, type: String, body: String) =
        server.enqueue(MockResponse().setResponseCode(code).setHeader("Content-Type", type).setBody(body))

    private fun unlock(): Throwable? = runBlocking { runCatching { api.authUnlock(AuthUnlockRequest("1234")).bodyOrThrow() }.exceptionOrNull() }

    @Test
    fun `the answers and refusals of the API are the server's`() {
        answer(200, "application/json", """{"ok":true}""")
        assertNull(unlock())
        for ((code, body) in listOf(
            401 to """{"error":"Incorrect PIN","attemptsLeft":3}""",
            400 to """{"error":"No lock PIN set for this account"}""",
            429 to """{"error":"Too many requests"}""",
        )) {
            answer(code, "application/json", body)
            val e = unlock()!!
            assertFalse(e.meansNoServer(), "$code")
            assertEquals(code, (e as ApiException).status)
        }
    }

    @Test
    fun `a login page, a 5xx, a mute server, a cut network are no server`() {
        val page = "<html><body>Sign in to the Wi-Fi, invalid_token</body></html>"
        answer(200, "text/html", page)
        assertTrue(unlock()!!.meansNoServer())
        answer(200, "application/json", """{"status":"login"}""")
        assertTrue(unlock()!!.meansNoServer())
        answer(401, "text/html", page)
        assertTrue(unlock()!!.meansNoServer())
        answer(401, "application/json", """{"message":"login first"}""")
        assertTrue(unlock()!!.meansNoServer())
        answer(503, "application/json", """{"error":"Service unavailable"}""")
        assertTrue(unlock()!!.meansNoServer())
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        assertTrue(unlock()!!.meansNoServer())
        server.shutdown()
        assertTrue(unlock()!!.meansNoServer())
        assertFalse(IllegalStateException().meansNoServer())
    }

    @Test
    fun `only the API's own body says the token is dead`() {
        server.enqueue(
            MockResponse().setResponseCode(401).setHeader("WWW-Authenticate", "Bearer error=\"invalid_token\"")
                .setHeader("Content-Type", "text/html").setBody("<html>\"invalid_token\"</html>"),
        )
        unlock()
        assertEquals(0, signedOut)
        for (other in listOf("""{"error":"Incorrect PIN","attemptsLeft":3}""", """{"error":"Invalid code"}""", """{"message":"login first"}""")) {
            answer(401, "application/json", other)
            unlock()
            assertEquals(0, signedOut)
        }
        answer(401, "application/json", """{"error":"Not authenticated"}""")
        unlock()
        assertEquals(1, signedOut)
        answer(401, "application/json", """{"error":"Not authenticated","code":"invalid_token"}""")
        unlock()
        assertEquals(2, signedOut)
    }

    @Test
    fun `a redirect to another host is never followed, whatever the call`() {
        for (code in listOf(301, 302, 303, 307, 308)) {
            server.enqueue(MockResponse().setResponseCode(code).setHeader("Location", portalUrl))
            val e = unlock()!!
            assertTrue(e is RedirectRefusedException, "$code: $e")
            assertTrue(e.meansNoServer())
        }
        // A download.
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", portalUrl))
        val file = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/mail/messages/m/attachments/2").build()
        assertThrows(RedirectRefusedException::class.java) { client.newCall(file).execute() }
        // The same host on another port, or without a place to go.
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "http://localhost:${portal.port}/login"))
        assertThrows(RedirectRefusedException::class.java) { client.newCall(file).execute() }
        server.enqueue(MockResponse().setResponseCode(302))
        assertThrows(RedirectRefusedException::class.java) { client.newCall(file).execute() }
        assertEquals(0, portal.requestCount)
    }

    @Test
    fun `a socket is not redirected either`() {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", portalUrl))
        val done = CountDownLatch(1)
        var opened = false
        PlimailHttp.socketClient(client).build().newWebSocket(
            Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "ws").build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                    opened = true
                    done.countDown()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) = done.countDown()
            },
        )
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertFalse(opened)
        assertEquals(0, portal.requestCount)
    }

    @Test
    fun `a redirect on the same server is followed, http may become https there, never the reverse`() {
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/api/auth/unlock/"))
        answer(200, "application/json", """{"ok":true}""")
        assertNull(unlock())
        assertEquals("Bearer plmd_t", server.takeRequest().getHeader("Authorization"))
        assertEquals("Bearer plmd_t", server.takeRequest().getHeader("Authorization"))

        // Followed to https on this host: nothing speaks TLS there, so the failure is the handshake's, not a refusal.
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "https://localhost:${portal.port}/x"))
        val e = unlock()!!
        assertTrue(e is java.io.IOException && e !is RedirectRefusedException, "$e")
    }

    @Test
    fun `a file is the server's by its Content-Disposition, HTML or not`() {
        fun file(response: MockResponse): Boolean {
            server.enqueue(response)
            return client.newCall(Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/x").build()).execute().use { it.isServerFile }
        }
        val attached = "attachment; filename=\"a.html\""
        assertTrue(file(MockResponse().setHeader("Content-Type", "text/html").setHeader("Content-Disposition", attached).setBody("<p>")))
        assertTrue(file(MockResponse().setResponseCode(206).setHeader("Content-Disposition", attached).setBody("x")))
        assertFalse(file(MockResponse().setHeader("Content-Type", "text/html").setBody("<html>login</html>")))
        assertFalse(file(MockResponse().setHeader("Content-Type", "application/pdf").setBody("x")))
        assertFalse(file(MockResponse().setResponseCode(404).setHeader("Content-Disposition", attached)))
    }
}
