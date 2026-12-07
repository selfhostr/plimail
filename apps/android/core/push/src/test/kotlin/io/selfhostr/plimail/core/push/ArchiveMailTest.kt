package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ArchiveMailTest {
    private val mock = MockServer(token = "plmd_test")
    private val id = "11111111-0000-4000-8000-000000000001"

    @AfterEach
    fun close() = mock.close()

    private fun answer(body: String, code: Int = 200) =
        mock.server.enqueue(MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body))

    @Test
    fun `archives the pushed message on the server`() = runTest {
        answer("""{"ok":true,"archived":["$id"],"noArchiveFolder":[]}""")
        assertTrue(ArchiveMail(mock.api()).run(id))
        val request = mock.server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/mail/messages/bulk-archive", request.requestUrl!!.encodedPath)
        assertEquals("""{"ids":["$id"]}""", request.body.readUtf8())
    }

    @Test
    fun `an account without archive folder is not archived, so the notification stays`() = runTest {
        answer("""{"ok":true,"archived":[],"noArchiveFolder":["acc"]}""")
        assertFalse(ArchiveMail(mock.api()).run(id))
    }

    @Test
    fun `a failure is reported, so the notification stays`() = runTest {
        answer("""{"error":"x"}""", 500)
        assertFalse(ArchiveMail(mock.api()).run(id))
    }
}
