package io.selfhostr.plimail.feature.compose

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class MailtoLinkTest {
    @Test
    fun `a bare address`() = assertEquals(MailtoLink(to = listOf("a@b.ch")), MailtoLink.parse("mailto:a@b.ch"))

    @Test
    fun `scheme is case insensitive and other schemes are refused`() {
        assertEquals(listOf("a@b.ch"), MailtoLink.parse("MAILTO:a@b.ch")?.to)
        assertNull(MailtoLink.parse("https://b.ch"))
        assertNull(MailtoLink.parse(null))
    }

    @Test
    fun `several addresses in the path and the to header`() =
        assertEquals(listOf("a@b.ch", "c@d.ch", "e@f.ch"), MailtoLink.parse("mailto:a@b.ch,c@d.ch?to=e@f.ch")?.to)

    @Test
    fun `cc bcc subject and body`() {
        val link = MailtoLink.parse("mailto:a@b.ch?cc=c@d.ch&bcc=e@f.ch&subject=Hello%20World&body=Line1%0D%0ALine2")!!
        assertEquals(listOf("c@d.ch"), link.cc)
        assertEquals(listOf("e@f.ch"), link.bcc)
        assertEquals("Hello World", link.subject)
        assertEquals("Line1\nLine2", link.body)
    }

    @Test
    fun `a literal plus stays a plus and an encoded plus too`() {
        val link = MailtoLink.parse("mailto:a+tag@b.ch?subject=1+1%2B1&body=a+b")!!
        assertEquals(listOf("a+tag@b.ch"), link.to)
        assertEquals("1+1+1", link.subject)
        assertEquals("a+b", link.body)
    }

    @Test
    fun `utf-8 and a percent-encoded address`() {
        val link = MailtoLink.parse("mailto:%22J%C3%BCrg%22%40b.ch?subject=Caf%C3%A9%20%E2%82%AC")!!
        assertEquals(listOf("\"Jürg\"@b.ch"), link.to)
        assertEquals("Café €", link.subject)
    }

    @Test
    fun `a stray percent stays as it is`() = assertEquals("100% sure %zz %4", MailtoLink.parse("mailto:a@b.ch?subject=100%25%20sure%20%zz%20%4")?.subject)

    @Test
    fun `other headers are ignored`() {
        val link = MailtoLink.parse("mailto:a@b.ch?attach=/etc/passwd&in-reply-to=x&from=z@z.ch&subject=S")!!
        assertEquals(MailtoLink(to = listOf("a@b.ch"), subject = "S"), link)
    }

    @Test
    fun `header names are case insensitive and the body stays plain text`() {
        val link = MailtoLink.parse("mailto:?SUBJECT=S&Body=%3Cb%3Ehi%3C%2Fb%3E")!!
        assertEquals("S", link.subject)
        assertEquals("<b>hi</b>", link.body)
    }

    @Test
    fun `a line break cannot get into the subject`() = assertEquals("A B", MailtoLink.parse("mailto:a@b.ch?subject=A%0D%0AB")?.subject)

    @Test
    fun `no address at all is still a link`() = assertEquals(MailtoLink(subject = "Hi"), MailtoLink.parse("mailto:?subject=Hi"))

    @Test
    fun `extras are added to what the link says`() {
        val link = MailtoLink.of("mailto:a@b.ch?subject=S", listOf("c@d.ch"), listOf("e@f.ch"), listOf("g@h.ch"), "ignored", "text")!!
        assertEquals(listOf("a@b.ch", "c@d.ch"), link.to)
        assertEquals(listOf("e@f.ch"), link.cc)
        assertEquals(listOf("g@h.ch"), link.bcc)
        assertEquals("S", link.subject)
        assertEquals("text", link.body)
    }

    @Test
    fun `extras alone do not make a link`() = assertNull(MailtoLink.of(null, listOf("c@d.ch"), emptyList(), emptyList(), "S", "t"))

    @Test
    fun `repeated addresses are kept once`() = assertEquals(listOf("a@b.ch"), MailtoLink.parse("mailto:a@b.ch,A@B.ch")?.to)
}
