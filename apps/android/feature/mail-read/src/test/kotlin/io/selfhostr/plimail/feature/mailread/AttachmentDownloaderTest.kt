package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.io.TempDir
import java.io.File

class AttachmentDownloaderTest {
    @TempDir
    lateinit var root: File

    private val mock = MockServer(token = "t")
    private val downloader by lazy { AttachmentDownloader(PlimailHttp.client(mock.current), root, Dispatchers.Unconfined) }
    private val bytes = ByteArray(200_000) { (it * 7).toByte() }

    @AfterEach
    fun close() = mock.close()

    private fun dir() = File(root, "$MESSAGE/1.2")

    @Test
    fun `a whole download lands in the cache under its name`() = runTest {
        mock.server.enqueue(MockResponse().setHeader("Content-Disposition", "attachment").setHeader("ETag", "\"e1\"").setBody(Buffer().write(bytes)))
        val steps = downloader.download(MESSAGE, "1.2", "../Plan salle.pdf").toList()
        val done = steps.last() as DownloadProgress.Done
        assertEquals(File(dir(), "_Plan salle.pdf"), done.file)
        assertTrue(done.file.readBytes().contentEquals(bytes))
        assertFalse(File(dir(), "_Plan salle.pdf.part").exists())
        assertFalse(File(dir(), "_Plan salle.pdf.etag").exists())
        assertEquals(DownloadProgress.Running(0, bytes.size.toLong()), steps.first())
        val request = mock.server.takeRequest()
        assertEquals("/api/mail/messages/$MESSAGE/attachments/1.2", request.path)
        assertEquals("Bearer t", request.getHeader("Authorization"))
        assertNull(request.getHeader("Range"))

        // Already here: no request.
        downloader.download(MESSAGE, "1.2", "../Plan salle.pdf").toList()
        assertEquals(1, mock.server.requestCount)
    }

    @Test
    fun `a copy of a kept file made while the mail is erased is not left behind`() = runTest {
        val kept = File(root, "kept").apply { writeBytes(bytes) }
        assertTrue(downloader.copyOf(kept, MESSAGE, "1.2", "plan.pdf").readBytes().contentEquals(bytes))
        File(dir(), "plan.pdf").delete()
        var asked = 0
        // Moves on once the copy began, or once it has its name.
        for (at in 1..2) {
            asked = 0
            val erased = AttachmentDownloader(PlimailHttp.client(mock.current), root, Dispatchers.Unconfined, generation = { if (asked++ < at) 0 else 1 })
            assertThrows<java.io.IOException> { erased.copyOf(kept, MESSAGE, "1.2", "plan.pdf") }
            assertTrue(dir().listFiles()!!.isEmpty())
        }
    }

    @Test
    fun `a cut download resumes with Range and If-Range and appends the 206`() = runTest {
        mock.server.enqueue(
            MockResponse().setHeader("Content-Disposition", "attachment").setHeader("ETag", "\"e1\"").setBody(Buffer().write(bytes)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY),
        )
        assertThrows<java.io.IOException> { downloader.download(MESSAGE, "1.2", "plan.pdf").toList() }
        val partial = File(dir(), "plan.pdf.part")
        val have = partial.length()
        assertTrue(have in 1 until bytes.size, "kept $have bytes")
        assertEquals("\"e1\"", File(dir(), "plan.pdf.etag").readText())

        mock.server.enqueue(
            MockResponse().setResponseCode(206).setHeader("Content-Disposition", "attachment").setHeader("Content-Range", "bytes $have-${bytes.size - 1}/${bytes.size}")
                .setBody(Buffer().write(bytes.copyOfRange(have.toInt(), bytes.size))),
        )
        val done = downloader.download(MESSAGE, "1.2", "plan.pdf").toList().last() as DownloadProgress.Done
        assertTrue(done.file.readBytes().contentEquals(bytes))
        mock.server.takeRequest()
        val resume = mock.server.takeRequest()
        assertEquals("bytes=$have-", resume.getHeader("Range"))
        assertEquals("\"e1\"", resume.getHeader("If-Range"))
    }

    @Test
    fun `a 200 to a resume (the file changed) starts over`() = runTest {
        dir().mkdirs()
        File(dir(), "plan.pdf.part").writeBytes(ByteArray(10) { 9 })
        File(dir(), "plan.pdf.etag").writeText("\"old\"")
        mock.server.enqueue(MockResponse().setHeader("Content-Disposition", "attachment").setHeader("ETag", "\"new\"").setBody(Buffer().write(bytes)))
        val done = downloader.download(MESSAGE, "1.2", "plan.pdf").toList().last() as DownloadProgress.Done
        assertTrue(done.file.readBytes().contentEquals(bytes))
        assertEquals("bytes=10-", mock.server.takeRequest().getHeader("Range"))
    }

    @Test
    fun `a 206 at the wrong offset or a 416 starts over once`() = runTest {
        dir().mkdirs()
        File(dir(), "plan.pdf.part").writeBytes(ByteArray(10) { 9 })
        File(dir(), "plan.pdf.etag").writeText("\"e1\"")
        mock.server.enqueue(MockResponse().setResponseCode(416).setHeader("Content-Range", "bytes */5").setBody("""{"error":"Range not satisfiable"}"""))
        mock.server.enqueue(MockResponse().setHeader("Content-Disposition", "attachment").setHeader("ETag", "\"e1\"").setBody(Buffer().write(bytes)))
        val done = downloader.download(MESSAGE, "1.2", "plan.pdf").toList().last() as DownloadProgress.Done
        assertTrue(done.file.readBytes().contentEquals(bytes))
        mock.server.takeRequest()
        assertNull(mock.server.takeRequest().getHeader("Range"))
    }

    @Test
    fun `a part already whole (416 at its size) is kept`() = runTest {
        dir().mkdirs()
        File(dir(), "plan.pdf.part").writeBytes(bytes)
        File(dir(), "plan.pdf.etag").writeText("\"e1\"")
        mock.server.enqueue(MockResponse().setResponseCode(416).setHeader("Content-Range", "bytes */${bytes.size}"))
        val done = downloader.download(MESSAGE, "1.2", "plan.pdf").toList().last() as DownloadProgress.Done
        assertTrue(done.file.readBytes().contentEquals(bytes))
        assertEquals(1, mock.server.requestCount)
    }

    @Test
    fun `an error status fails without a file`() = runTest {
        mock.server.enqueue(MockResponse().setResponseCode(413).setBody("""{"error":"Attachment exceeds the 50 MB download limit."}"""))
        val e = assertThrows<io.selfhostr.plimail.core.network.ApiException> { downloader.download(MESSAGE, "1.2", "plan.pdf").toList() }
        assertEquals(413, e.status)
        assertFalse(File(dir(), "plan.pdf").exists())
    }

    @Test
    fun `a real page sent as an attachment opens, whatever its type`() = runTest {
        mock.server.enqueue(
            MockResponse().setHeader("Content-Disposition", "attachment; filename=\"rapport.html\"")
                .setHeader("Content-Type", "application/octet-stream").setBody("<!DOCTYPE html><html>Rapport</html>"),
        )
        val done = downloader.download(MESSAGE, "2", "rapport.html").toList().last() as DownloadProgress.Done
        assertEquals("<!DOCTYPE html><html>Rapport</html>", done.file.readText())
    }

    @Test
    fun `a page in the place of the file, and an erase meanwhile, leave nothing`() = runTest {
        mock.server.enqueue(MockResponse().setHeader("Content-Type", "text/html").setBody("<html>"))
        assertThrows<java.io.IOException> { downloader.download(MESSAGE, "1.2", "plan.pdf").toList() }
        var generation = 0
        val erased = AttachmentDownloader(PlimailHttp.client(mock.current), root, Dispatchers.Unconfined, { generation++ })
        mock.server.enqueue(MockResponse().setHeader("Content-Disposition", "attachment").setBody("pdf"))
        assertThrows<java.io.IOException> { erased.download(MESSAGE, "1.2", "plan.pdf").toList() }
        assertTrue(root.walk().none { it.isFile })
    }

    @Test
    fun `content ranges parse`() {
        assertEquals(ContentRange(5, 9, 10), ContentRange.parse("bytes 5-9/10"))
        assertEquals(ContentRange(5, 9, null), ContentRange.parse("bytes 5-9/*"))
        assertNull(ContentRange.parse("bytes */10"))
        assertEquals(10L, ContentRange.unsatisfiedSize("bytes */10"))
        assertEquals("piece-jointe", AttachmentDownloader.fileName(" ... "))
        assertEquals("a_b_c", AttachmentDownloader.fileName("a/b\\c"))
    }
}
