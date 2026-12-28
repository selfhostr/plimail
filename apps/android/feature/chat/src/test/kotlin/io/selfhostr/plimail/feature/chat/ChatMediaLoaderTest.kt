package io.selfhostr.plimail.feature.chat

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Color
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.ConcurrentHashMap

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class ChatMediaLoaderTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val mock = MockServer(token = "plmd_t")
    private val files = ConcurrentHashMap<String, ByteArray>()
    private val media = ChatMediaLoader(mock.api<ChatApi>(), context)

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val data = files[request.requestUrl!!.encodedPath] ?: return MockResponse().setResponseCode(404)
                return MockResponse().setHeader("Content-Type", "application/octet-stream").setBody(Buffer().write(data))
            }
        }
    }

    @After
    fun close() = mock.close()

    private fun png(width: Int, height: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    /** Two frames of one pixel on a canvas of [side]: a hundred bytes. */
    private fun gif(side: Int): ByteArray {
        val le = byteArrayOf((side and 0xFF).toByte(), (side shr 8).toByte())
        val frame = byteArrayOf(0x21, 0xF9.toByte(), 4, 0, 10, 0, 0, 0, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0)
        return "GIF89a".toByteArray() + le + le + byteArrayOf(0x80.toByte(), 0, 0, 0, 0, 0, -1, -1, -1) + frame + frame + 0x3B
    }

    private val kept get() = File(context.cacheDir, "attachments/chat/.pictures").listFiles().orEmpty()

    @Test
    fun `a heavy picture goes through a file, a light one is drawn at the size asked for`() = runBlocking {
        files["/light"] = png(3000, 1500)
        val light = media.picture("/light", 720, animate = true) as ChatPicture.Still
        assertEquals(720 to 360, light.bitmap.width to light.bitmap.height)
        assertEquals(0, kept.size)

        // What follows the end of a PNG is not read: its weight without its pixels.
        files["/heavy"] = png(3000, 1500) + ByteArray(6 * 1024 * 1024)
        // Robolectric has no ImageDecoder for files: the picture itself is seen on a phone only.
        media.picture("/heavy", 720, animate = true)
        assertArrayEquals(files.getValue("/heavy"), kept.single().readBytes())
        val asked = mock.server.requestCount
        media.picture("/heavy", 256, animate = false)
        assertEquals("from the file, without the network", asked, mock.server.requestCount)
        media.reset()
        assertEquals(0, kept.size)
    }

    @Test
    fun `one bad picture is no picture, and the others show`() = runBlocking {
        files["/cut"] = png(400, 400).copyOf(60)
        files["/text"] = ByteArray(5 * 1024 * 1024) { 'a'.code.toByte() }
        files["/good"] = png(40, 40)
        val all = listOf("/cut", "/text", "/none", "/good").map { async { media.picture(it, 720, animate = true) } }.awaitAll()
        assertEquals(listOf(true, true, true, false), all.map { it == null })
        assertNull(media.localPicture("content://nowhere/1", 720))
    }

    @Test
    fun `a canvas is refused before it is made`() = runBlocking {
        assertTrue(canvasFits(1920, 1080, "image/gif", animated = true))
        assertFalse(canvasFits(4000, 4000, "image/gif", animated = true))
        assertTrue(canvasFits(4000, 4000, "image/gif", animated = false))
        assertFalse(canvasFits(16_383, 16_383, "image/webp", animated = false))
        assertTrue(canvasFits(12_000, 9_000, "image/jpeg", animated = false))
        assertFalse(canvasFits(65_535, 65_535, "image/png", animated = false))
        assertFalse(canvasFits(0, 10, "image/png", animated = false))

        files["/small.gif"] = gif(64)
        files["/wide.gif"] = gif(4000)
        files["/huge.gif"] = gif(65_535)
        assertTrue(media.picture("/small.gif", 720, animate = true) is ChatPicture.Animated)
        assertTrue(media.picture("/wide.gif", 720, animate = true) is ChatPicture.Still)
        assertEquals(ChatPicture.Refused, media.picture("/huge.gif", 720, animate = true))
    }

    @Test
    fun `two files of one name do not take each other's place`() = runBlocking {
        files["/a"] = byteArrayOf(1)
        files["/b"] = byteArrayOf(2)
        val a = media.file("/a", "facture.pdf")
        val b = media.file("/b", "facture.pdf")
        assertNotEquals(a, b)
        assertEquals("facture.pdf", b.name)
        assertArrayEquals(byteArrayOf(1), a.readBytes())
        assertArrayEquals(byteArrayOf(2), b.readBytes())
        assertEquals(listOf("facture.pdf"), a.parentFile!!.list()!!.toList())
    }

    /** One lossless pixel (the smallest WebP there is), made for the tests: the product's files are never in the repo. */
    private val pixel = java.util.Base64.getDecoder().decode("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==").let { it.copyOfRange(12, it.size) }

    private fun le32(v: Int) = byteArrayOf(v.toByte(), (v shr 8).toByte(), (v shr 16).toByte(), (v shr 24).toByte())

    private fun chunk(tag: String, body: ByteArray) = tag.toByteArray() + le32(body.size) + body + (if (body.size % 2 == 1) byteArrayOf(0) else byteArrayOf())

    /** An animated WebP of [frames] one-pixel images on a canvas of [side] (the pixel at its corner). */
    private fun animatedWebp(side: Int = 1, frames: Int = 2): ByteArray {
        fun u24(v: Int) = byteArrayOf(v.toByte(), (v shr 8).toByte(), (v shr 16).toByte())
        val vp8x = chunk("VP8X", byteArrayOf(0x12, 0, 0, 0) + u24(side - 1) + u24(side - 1))
        val anim = chunk("ANIM", ByteArray(4) + byteArrayOf(0, 0))
        val frame = chunk("ANMF", u24(0) + u24(0) + u24(0) + u24(0) + u24(40) + byteArrayOf(0) + pixel)
        val body = "WEBP".toByteArray() + vp8x + anim + ByteArray(0).let { _ -> (1..frames).fold(ByteArray(0)) { acc, _ -> acc + frame } }
        return "RIFF".toByteArray() + le32(body.size) + body
    }

    @Test
    fun `an animated decoration is read once, plays one turn, and is cached by the client`() = runBlocking {
        files["/api/chat/decorations/images/or-anim.webp"] = animatedWebp()
        val drawable = media.decorationAnimation("/api/chat/decorations/images/or-anim.webp?v=1", 400)
        assertTrue(drawable is android.graphics.drawable.AnimatedImageDrawable)
        assertEquals(0, (drawable as android.graphics.drawable.AnimatedImageDrawable).repeatCount)
        assertFalse(drawable.isRunning)
    }

    @Test
    fun `an animated decoration that is too heavy, too wide, still or no picture is only missing`() = runBlocking {
        files["/api/chat/decorations/images/a.webp"] = animatedWebp(side = 16_383)
        files["/api/chat/decorations/images/b.webp"] = animatedWebp() + ByteArray(3 * 1024 * 1024)
        files["/api/chat/decorations/images/c.webp"] = "<html>login</html>".toByteArray()
        files["/api/chat/decorations/images/d.webp"] = png(40, 40)
        listOf("a", "b", "c", "d", "none").forEach { assertNull(it, media.decorationAnimation("/api/chat/decorations/images/$it.webp?v=1", 400)) }
        // A good one after the bad ones still plays.
        files["/api/chat/decorations/images/e.webp"] = animatedWebp()
        assertNotNull(media.decorationAnimation("/api/chat/decorations/images/e.webp?v=1", 160))
    }
}
