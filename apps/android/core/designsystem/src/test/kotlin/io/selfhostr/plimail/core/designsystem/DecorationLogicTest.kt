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
            DecorationEntry("U1", "Lea@Example.ch", "or"),
            DecorationEntry("u2", null, "ocean"),
            DecorationEntry("u3", "x@example.ch", "from-the-future"),
        ),
    )

    @Test
    fun `a member is found by id in any case and a person by normalized address`() {
        assertEquals("or", book.ofUser("u1"))
        assertEquals("or", book.ofUser("U1"))
        assertEquals("or", book.ofAddress("  lea@EXAMPLE.ch "))
        assertEquals("ocean", book.ofUser("u2"))
        assertNull(book.ofAddress("nobody@example.ch"))
    }

    @Test
    fun `an unknown decoration id draws nothing`() {
        assertNull(book.ofUser("u3"))
        assertNull(book.ofAddress("x@example.ch"))
    }

    @Test
    fun `no version means the feature is absent`() {
        assertNull(DecorationBook.of(null, listOf(DecorationEntry("u1", null, "or"))).ofUser("u1"))
        assertNull(DecorationBook.EMPTY.of("u1", "a@b.ch"))
    }

    @Test
    fun `an id wins over an address and blank ones are nothing`() {
        assertEquals("ocean", book.of("u2", "lea@example.ch"))
        assertEquals("or", book.of(null, "lea@example.ch"))
        assertNull(book.of("", null))
        assertNull(book.of(null, " "))
    }

    @Test
    fun `junk and failed authentication show nothing, and so do tiny avatars`() {
        assertEquals("or", decorationFor(book, "u1", null, 40f))
        assertNull(decorationFor(book, "u1", null, 40f, trusted = false))
        assertNull(decorationFor(book, "u1", null, 23f))
        assertEquals("or", decorationFor(book, "u1", null, 24f))
    }

    @Test
    fun `the frame is drawn as the web draws it`() {
        // 40 dp box, the photo keeps 75 %, the default hole is 0.41.
        assertEquals(40f * 0.75f / 0.41f, decorationDiameter(40f, "or"), 0.001f)
        assertEquals(40f * 0.75f / 0.31f, decorationDiameter(40f, "ocean"), 0.001f)
        assertEquals(5f, statusDotInset(40f), 0.001f)
    }

    @Test
    fun `the small image under 64 dp of frame, the big one from there`() {
        assertFalse(usesBigImage(40f))
        assertFalse(usesBigImage(48f))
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
