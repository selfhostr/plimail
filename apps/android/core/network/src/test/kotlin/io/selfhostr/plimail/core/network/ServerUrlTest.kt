package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class ServerUrlTest {
    @Test
    fun `adds https, drops query and trailing slash, keeps a path`() {
        assertEquals("https://mail.example.org", ServerUrl.parse(" mail.example.org/ ").toString())
        assertEquals("https://example.org/plimail", ServerUrl.parse("https://example.org/plimail/?x=1#y").toString())
        assertEquals("http://10.0.2.2:3000", ServerUrl.parse("http://10.0.2.2:3000").toString())
    }

    @Test
    fun `refuses garbage and plain http on the internet`() {
        assertNull(ServerUrl.parse(""))
        assertNull(ServerUrl.parse("not a url"))
        assertNull(ServerUrl.parse("ftp://example.org"))
        assertNull(ServerUrl.parse("http://example.org"))
        assertNull(ServerUrl.parse("http://192.168.1.20"))
    }
}

/** The generated client goes to the current server, under its path, with the bearer token when there is one. */
class InterceptorsTest {
    @Test
    fun `calls go to the current server with the bearer token`() = runTest {
        MockServer(token = "plmd_t").use { mock ->
            mock.enqueueJson(200, """{"status":"ok"}""")
            val api = mock.retrofit.create(TestApi::class.java)
            api.ping()
            val request = mock.server.takeRequest()
            assertEquals("/api/ping", request.path)
            assertEquals("Bearer plmd_t", request.getHeader("Authorization"))
            assertNull(request.getHeader("Cookie"))
        }
    }

    @Test
    fun `a server under a path keeps its prefix`() = runTest {
        MockServer().use { mock ->
            mock.current.set(ServerUrl.parse(mock.server.url("/plimail/").toString())!!, null)
            mock.enqueueJson(200, "{}")
            mock.retrofit.create(TestApi::class.java).ping()
            val request = mock.server.takeRequest()
            assertEquals("/plimail/api/ping", request.path)
            assertNull(request.getHeader("Authorization"))
        }
    }

    interface TestApi {
        @retrofit2.http.GET("api/ping")
        suspend fun ping(): retrofit2.Response<kotlinx.serialization.json.JsonObject>
    }
}
