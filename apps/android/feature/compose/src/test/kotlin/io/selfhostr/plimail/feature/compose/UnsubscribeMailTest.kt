package io.selfhostr.plimail.feature.compose

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class UnsubscribeMailTest {
    private fun identity(account: String, email: String, alias: String? = null) = Identity(account, alias, "Noé", email, null)

    @Test
    fun `the address, the subject and the text, nothing else of the link`() {
        val link = unsubscribeMail("mailto:stop@exemple.ch,autre@exemple.ch?cc=x@y.ch&bcc=z@y.ch&subject=Stop&body=Merci", "a", listOf("noe@exemple.ch"))!!
        assertEquals(listOf("stop@exemple.ch"), link.to)
        assertTrue(link.cc.isEmpty() && link.bcc.isEmpty())
        assertEquals("Stop", link.subject)
        assertEquals("Merci", link.body)
        assertNull(unsubscribeMail("https://exemple.ch", "a", emptyList()))
    }

    @Test
    fun `it leaves from the address that received the newsletter`() {
        val identities = listOf(identity("first", "moi@exemple.ch"), identity("a", "noe@exemple.ch"), identity("a", "liste@exemple.ch", alias = "1"))
        assertEquals("liste@exemple.ch", SenderHint("a", listOf("Liste@exemple.ch")).pick(identities)?.email)
        assertEquals("noe@exemple.ch", SenderHint("a", listOf("inconnu@exemple.ch")).pick(identities)?.email)
        assertNull(SenderHint("z", emptyList()).pick(identities))
    }
}
