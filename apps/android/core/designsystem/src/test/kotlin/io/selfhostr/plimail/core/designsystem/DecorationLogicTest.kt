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
    fun `the frame is drawn as the web draws it`() {
        // 40 dp box, the photo keeps 75 %, the default hole is 0.41.
        assertEquals(40f * 0.75f / 0.41f, decorationDiameter(40f, "or"), 0.001f)
        assertEquals(40f * 0.75f / 0.31f, decorationDiameter(40f, "ocean"), 0.001f)
        assertEquals(5f, statusDotInset(40f), 0.001f)
    }

    @Test
    fun `the small image under 64 dp of frame, the big one from there`() {
        // The web's rule: size * 0.75 / 0.41 >= 64, so from an avatar of 35 dp.
        assertFalse(usesBigImage(26f))
        assertFalse(usesBigImage(34f))
        assertTrue(usesBigImage(35f))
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
