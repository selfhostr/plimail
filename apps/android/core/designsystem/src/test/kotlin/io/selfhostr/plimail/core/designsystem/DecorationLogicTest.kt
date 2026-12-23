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

    private val passed = SenderAuth(spf = "pass", dkim = "pass", dmarc = "pass", arc = null)

    @Test
    fun `a mail in the junk folder shows no frame`() {
        assertEquals(true, isJunkFolder("Junk"))
        assertEquals(true, isJunkFolder("INBOX.Junk"))
        assertEquals(true, isJunkFolder("[Gmail]/Spam"))
        assertEquals(false, isJunkFolder("INBOX"))
        assertFalse(mayShowSenderDecoration(inJunk = true, auth = passed))
    }

    @Test
    fun `a failed authentication shows no frame`() {
        assertTrue(senderAuthFailed(SenderAuth("fail", "fail", "pass", null)))
        assertTrue(senderAuthFailed(SenderAuth("pass", "pass", "fail", null)))
        assertFalse(mayShowSenderDecoration(false, SenderAuth("pass", "pass", "fail", null)))
        // Relayed through a forwarder (DMARC fail, ARC pass) is still not a pass.
        assertFalse(mayShowSenderDecoration(false, SenderAuth("fail", "fail", "fail", "pass")))
        assertFalse(mayShowSenderDecoration(false, SenderAuth("softfail", "permerror", null, null)))
    }

    @Test
    fun `missing information shows no frame`() {
        assertNull(isJunkFolder(null))
        assertNull(isJunkFolder("  "))
        assertFalse(mayShowSenderDecoration(inJunk = null, auth = passed))
        assertFalse(mayShowSenderDecoration(inJunk = false, auth = null))
        assertFalse(mayShowSenderDecoration(inJunk = null, auth = null))
        assertFalse(mayShowSenderDecoration(false, SenderAuth(null, null, null, null)))
        assertFalse(mayShowSenderDecoration(false, SenderAuth("pass", "pass", "none", null)))
    }

    @Test
    fun `a known good mail outside junk shows the frame`() {
        assertTrue(mayShowSenderDecoration(inJunk = false, auth = passed))
    }
}
