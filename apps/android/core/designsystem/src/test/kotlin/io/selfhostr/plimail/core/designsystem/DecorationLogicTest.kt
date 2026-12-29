package io.selfhostr.plimail.core.designsystem

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class DecorationLogicTest {
    private val book = DecorationBook.of(
        "v3",
        listOf(
            DecorationEntry("U1", "or"),
            DecorationEntry("u2", "ocean"),
            DecorationEntry("u3", "from-the-future"),
        ),
    )

    @Test
    fun `a member is found by id in any case, and never by a mail address`() {
        assertEquals("or", book.ofUser("u1"))
        assertEquals("or", book.ofUser("U1"))
        assertEquals("ocean", book.ofUser("u2"))
        assertNull(book.ofUser("lea@example.ch"))
    }

    @Test
    fun `an unknown decoration id draws nothing`() {
        assertNull(book.ofUser("u3"))
    }

    @Test
    fun `no version means the feature is absent, and blank ids are nothing`() {
        assertNull(DecorationBook.of(null, listOf(DecorationEntry("u1", "or"))).ofUser("u1"))
        assertNull(DecorationBook.EMPTY.ofUser("u1"))
        assertNull(book.ofUser(""))
        assertNull(book.ofUser(null))
    }

    @Test
    fun `tiny avatars show nothing`() {
        assertEquals("or", decorationFor(book, "u1", 40f))
        assertNull(decorationFor(book, "u1", 23f))
        assertEquals("or", decorationFor(book, "u1", 24f))
    }

    @Test
    fun `the photo fills the hole of the ring`() {
        assertEquals(40f / 0.43f, decorationDiameter(40f, "cuivre"), 0.001f)
        assertEquals(40f / 0.41f, decorationDiameter(40f, "mythique"), 0.001f)
    }

    @Test
    fun `no ring goes further sideways than the room kept around an avatar`() {
        // A wide ring is drawn smaller: its image is 1 / hole radii wide on each side, 2.8 of them drawn for « cyber ».
        assertEquals(40f / 0.34f * 2.1f / 2.80f, decorationDiameter(40f, "cyber"), 0.001f)
        assertEquals(40f / 0.41f * 2.1f / 2.44f, decorationDiameter(40f, "or"), 0.001f)
        DECORATION_IDS.forEach { assertTrue(decorationDiameter(40f, it) <= 40f / ringHole(it), it) }
    }

    @Test
    fun `the small image under 64 dp of frame, the big one from there`() {
        // size / 0.41 >= 64, so from a photo of 27 dp.
        assertFalse(usesBigImage(24f))
        assertFalse(usesBigImage(26f))
        assertTrue(usesBigImage(27f))
        assertTrue(usesBigImage(72f))
    }

    @Test
    fun `image paths carry the file and the encoded version`() {
        assertEquals("or-small.webp", decorationFile("or", false))
        assertEquals("or.webp", decorationFile("or", true))
        assertEquals("/api/chat/decorations/images/or-small.webp?v=a%20b%26c", decorationPath("or", false, "a b&c"))
    }

    @Test
    fun `there are fifteen`() {
        assertEquals(15, DECORATION_IDS.size)
        assertEquals(15, DECORATION_IDS.toSet().size)
    }
}

/** The animated decorations: paths, the phone's say, the header of a file, one play at a time. */
class DecorationAnimationLogicTest {
    /** The head of an extended WebP, built by hand (no file of the product): a canvas, flags, and [extra] bytes of body. */
    private fun webp(width: Int, height: Int, animated: Boolean = true, extra: Int = 0): ByteArray {
        fun u24(v: Int) = byteArrayOf(v.toByte(), (v shr 8).toByte(), (v shr 16).toByte())
        val vp8x = "VP8X".toByteArray() + byteArrayOf(10, 0, 0, 0) + byteArrayOf(if (animated) 0x12 else 0x10, 0, 0, 0) + u24(width - 1) + u24(height - 1)
        val body = "WEBP".toByteArray() + vp8x + ByteArray(extra)
        return "RIFF".toByteArray() + byteArrayOf(body.size.toByte(), (body.size shr 8).toByte(), (body.size shr 16).toByte(), 0) + body
    }

    @Test
    fun `the animated files have the still ones' folder and version`() {
        assertEquals("/api/chat/decorations/images/or-anim.webp?v=v%201", decorationAnimPath("or", true, "v 1"))
        assertEquals("/api/chat/decorations/images/or-anim-small.webp?v=3", decorationAnimPath("or", false, "3"))
        assertEquals("diamant-anim-small.webp", decorationAnimFile("diamant", false))
    }

    @Test
    fun `nothing moves when the phone's animations are off or in battery saver`() {
        assertTrue(decorationMayMove(1f, powerSave = false))
        assertTrue(decorationMayMove(0.5f, powerSave = false))
        assertFalse(decorationMayMove(0f, powerSave = false))
        assertFalse(decorationMayMove(1f, powerSave = true))
    }

    @Test
    fun `animated drawables need Android 9`() {
        assertFalse(canPlayDecoration(27))
        assertTrue(canPlayDecoration(28))
    }

    @Test
    fun `the canvas is read from the header`() {
        assertEquals(400 to 400, webpCanvas(webp(400, 400)))
        assertEquals(160 to 90, webpCanvas(webp(160, 90)))
        assertNull(webpCanvas("<!doctype html><html><body>login</body></html>".toByteArray()))
        assertNull(webpCanvas("RIFF".toByteArray() + ByteArray(4) + "WEBPVP8 ".toByteArray() + ByteArray(30)))
    }

    @Test
    fun `an animated small file is accepted`() {
        assertTrue(decorationAnimAccepted(webp(400, 400)))
        assertTrue(decorationAnimAccepted(webp(160, 160)))
    }

    @Test
    fun `a huge canvas, a still file, too many bytes and a page are refused`() {
        assertFalse(decorationAnimAccepted(webp(16_383, 16_383)))
        assertFalse(decorationAnimAccepted(webp(1025, 10)))
        assertFalse(decorationAnimAccepted(webp(1000, 1001)))
        assertFalse(decorationAnimAccepted(webp(400, 400, animated = false)))
        assertFalse(decorationAnimAccepted(webp(400, 400, extra = DECORATION_ANIM_MAX_BYTES.toInt())))
        assertFalse(decorationAnimAccepted("<html></html>".toByteArray()))
    }

    @Test
    fun `one animation at a time, the one before is told to end`() {
        val plays = OnePlay()
        var firstEnded = 0
        var secondEnded = 0
        val first = Any()
        val second = Any()
        plays.begin(first) { firstEnded++ }
        assertTrue(plays.busy)
        plays.begin(second) { secondEnded++ }
        assertEquals(1, firstEnded)
        assertEquals(0, secondEnded)
        // The first's late end does not free the second's place.
        plays.end(first)
        assertTrue(plays.busy)
        plays.end(second)
        assertFalse(plays.busy)
    }

    @Test
    fun `nothing is drawn larger than its animated file`() {
        assertEquals(false, decorationAnimBig(100))
        assertEquals(false, decorationAnimBig(160))
        assertEquals(true, decorationAnimBig(161))
        assertEquals(true, decorationAnimBig(400))
        assertNull(decorationAnimBig(401))
        assertNull(decorationAnimBig(768))
        assertNull(decorationAnimBig(0))
    }
}
