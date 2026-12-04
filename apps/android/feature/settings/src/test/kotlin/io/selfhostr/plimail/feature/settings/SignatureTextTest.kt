package io.selfhostr.plimail.feature.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SignatureTextTest {
    @Test
    fun `plain signatures go both ways without loss`() {
        val html = "<div>Noé</div><div><br></div><div>Plimail &amp; co</div>"
        assertTrue(SignatureText.isPlain(html))
        assertEquals("Noé\n\nPlimail & co", SignatureText.toText(html))
        assertEquals(html, SignatureText.toHtml(SignatureText.toText(html)))
        assertTrue(SignatureText.isPlain("Noé<br>Plimail"))
    }

    @Test
    fun `formatting, links and images are not plain`() {
        assertFalse(SignatureText.isPlain("<b>Noé</b>"))
        assertFalse(SignatureText.isPlain("<a href=\"https://exemple.ch\">site</a>"))
        assertFalse(SignatureText.isPlain("<div style=\"color:red\">Noé</div>"))
        assertFalse(SignatureText.isPlain("<img src=\"/api/signature-images/x\">"))
    }
}
