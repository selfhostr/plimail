package io.selfhostr.plimail.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

class PictureCacheTest {
    @TempDir
    lateinit var tmp: File

    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private var answer: (RecordedRequest) -> MockResponse = { picture() }
    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                return answer(request)
            }
        }
        start()
    }
    private val current = CurrentServer().apply { set(ServerUrl.parse(server.url("/").toString())!!, "plmd_test") }
    private val folder get() = File(tmp, "pictures")

    private fun picture(bytes: ByteArray = PNG, type: String = "image/png", maxAge: Int = 86_400) = MockResponse()
        .setHeader("Content-Type", type).setHeader("Cache-Control", "private, max-age=$maxAge").setHeader("ETag", "\"v1\"").setBody(Buffer().write(bytes))

    @AfterEach
    fun close() = server.shutdown()

    private fun PictureCache.start() = over(PlimailHttp.client(current, OkHttpClient.Builder()))

    private fun okhttp3.Call.Factory.get(path: String): ByteArray? =
        newCall(Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + path).build()).execute().use { it.body?.bytes() }

    private fun kept(): Boolean = folder.walk().filter { it.isFile }.any { f -> f.readBytes().toString(Charsets.ISO_8859_1).contains(MARK) }

    @Test
    fun `a picture seen is not asked again at the next start`() {
        val paths = listOf(
            "api/sender-favicons/exemple.ch", "api/chat/photos/u1?v=3", "api/chat/conversations/c1/attachments/a1",
            "api/mail/messages/m1/attachments/2/thumbnail?size=128",
        )
        val first = PictureCache(folder).start()
        paths.forEach { assertArrayEquals(PNG, first.get(it)) }
        assertEquals(paths.size, requests.size)
        assertEquals("Bearer plmd_test", requests[0].getHeader("Authorization"))
        val next = PictureCache(folder).start()
        paths.forEach { assertArrayEquals(PNG, next.get(it)) }
        assertEquals(paths.size, requests.size)
    }

    @Test
    fun `past its time a picture is asked by its tag, and not sent again when it is the same`() {
        answer = { if (it.getHeader("If-None-Match") == "\"v1\"") MockResponse().setResponseCode(304) else picture(maxAge = 0) }
        val calls = PictureCache(folder).start()
        assertArrayEquals(PNG, calls.get("api/chat/photos/u1"))
        assertArrayEquals(PNG, calls.get("api/chat/photos/u1"))
        assertEquals(2, requests.size)
        assertEquals("\"v1\"", requests[1].getHeader("If-None-Match"))
    }

    @Test
    fun `nothing else is written, whatever the server allows`() {
        val calls = PictureCache(folder).start()
        // Mail, a voice note, a file, a page in the place of a picture, a picture the server does not let keep.
        answer = { picture(type = "application/json") }
        listOf("api/mail/messages", "api/chat/conversations", "api/chat/conversations/c1/attachments/a1").forEach { calls.get(it) }
        answer = { picture(type = "audio/mp4") }
        calls.get("api/chat/conversations/c1/attachments/a2")
        answer = { picture() }
        calls.get("api/mail/messages/m1/image?u=https%3A%2F%2Fx.ch%2Fa.png")
        calls.get("api/mail/messages/m1/attachments/2")
        answer = { picture().setHeader("Cache-Control", "private, no-store") }
        calls.get("api/sender-favicons/exemple.ch")
        assertTrue(!kept())
    }

    @Test
    fun `an erase leaves nothing, of what was kept nor of what is on its way`() {
        val pictures = PictureCache(folder)
        val calls = pictures.start()
        calls.get("api/chat/photos/u1")
        assertTrue(kept())

        answer = { picture().setHeadersDelay(500, TimeUnit.MILLISECONDS) }
        var late: Result<ByteArray?>? = null
        val asking = Thread { late = runCatching { calls.get("api/chat/photos/u2") } }.apply { start() }
        while (requests.size < 2) Thread.sleep(5)
        pictures.clear()
        asking.join(5_000)
        assertNull(late!!.getOrNull())
        assertTrue(!kept())

        // The next session starts from nothing, on the same cache.
        answer = { picture() }
        calls.get("api/chat/photos/u1")
        assertEquals(3, requests.size)
        assertTrue(kept())
    }

    @Test
    fun `the pictures of a deleted conversation leave, the others stay`() {
        val pictures = PictureCache(folder)
        val calls = pictures.start()
        val paths = listOf("api/chat/conversations/c1/attachments/a1", "api/chat/conversations/c2/attachments/a1")
        paths.forEach { calls.get(it) }
        pictures.forgetConversation("c1")
        paths.forEach { calls.get(it) }
        assertEquals(3, requests.size)
    }

    @Test
    fun `the folder stays under its size`() {
        val calls = PictureCache(folder, maxBytes = 200_000).start()
        answer = { picture(PNG + ByteArray(50_000)) }
        repeat(20) { calls.get("api/chat/photos/u$it") }
        // The oldest leave on another thread.
        val deadline = System.currentTimeMillis() + 5_000
        while (size() > 260_000 && System.currentTimeMillis() < deadline) Thread.sleep(20)
        assertTrue(size() <= 260_000, "${size()} bytes")
    }

    private fun size() = folder.walk().filter { it.isFile }.sumOf { it.length() }

    private companion object {
        const val MARK = "PICTURE-BYTES"
        val PNG = MARK.toByteArray()
    }

    @Test
    fun `the thumbnails of a mail that goes leave, the others and the photos stay`() {
        val pictures = PictureCache(folder)
        val calls = pictures.start()
        val gone = listOf("api/mail/messages/m1/attachments/2/thumbnail?size=128", "api/mail/messages/m1/attachments/3/thumbnail?size=128")
        val stay = listOf("api/mail/messages/m2/attachments/2/thumbnail?size=128", "api/chat/photos/m1")
        (gone + stay).forEach { calls.get(it) }
        pictures.forgetThumbnails { it == "m1" }
        stay.forEach { calls.get(it) }
        assertEquals(4, requests.size)
        gone.forEach { calls.get(it) }
        assertEquals(6, requests.size)
    }
}
