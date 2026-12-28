package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.feature.maillist.data.FaviconMisses
import io.selfhostr.plimail.feature.maillist.data.FaviconResult
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.faviconDomain
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The rows' names, avatars and favicon retries, as the iOS list has them. */
class RowsTest {
    private val own = setOf("noe@exemple.ch", "alias@exemple.ch")

    private fun mail(from: String, vararg to: Pair<String, String>) = MailRow(
        id = "1", folder = "INBOX", accountId = ACCOUNT_A, fromName = "Noé", fromEmail = from,
        to = to.map { (name, email) -> MailAddress(name, email) },
    )

    @Test
    fun `the user's own mail names who it went to, two names then how many more`() {
        val sent = mail("Noe@Exemple.ch", "Mathieu" to "m@a.ch", "" to "sophie@b.ch", "Léa" to "l@c.ch", "Paul" to "p@d.ch")
        assertEquals("Mathieu, sophie@b.ch +2", sent.listName(own))
        assertEquals("m@a.ch", sent.listRecipients(own)?.first()?.email)
        // Someone else's mail names its sender.
        assertEquals("Noé", mail("camille@exemple.ch", "Noé" to "noe@exemple.ch").listName(own))
        // Mail to oneself keeps the sender, except in Envoyés where the recipients show as they are.
        val toSelf = mail("noe@exemple.ch", "Alias" to "alias@exemple.ch")
        assertNull(toSelf.listRecipients(own))
        assertEquals("Alias", toSelf.listName(own, inSentBox = true))
        // In Envoyés, a row from an address the app does not know still names its recipients.
        assertEquals("Mathieu", mail("other@exemple.ch", "Mathieu" to "m@a.ch").listName(own, inSentBox = true))
    }

    @Test
    fun `an encrypted message's armor line is never the preview`() {
        val armor = mail("news@github.com").copy(snippet = "-----BEGIN PGP MESSAGE-----").toItem(NOON, unified = false, own = own)
        assertTrue(armor.encrypted)
        assertNull(armor.preview)
        val plain = mail("news@github.com").copy(snippet = "Bonjour").toItem(NOON, unified = false, own = own)
        assertFalse(plain.encrypted)
        assertEquals("Bonjour", plain.preview)
    }

    @Test
    fun `a sent row shows the recipient's icon, a received one the sender's`() {
        val sent = mail("noe@exemple.ch", "Banque" to "info@raiffeisen.ch").toItem(NOON, unified = false, own = own)
        assertTrue(sent.toRecipients)
        assertEquals("raiffeisen.ch", sent.faviconDomain)
        assertEquals("B", sent.initial)
        val received = mail("news@github.com").toItem(NOON, unified = false, own = own)
        assertFalse(received.toRecipients)
        assertEquals("github.com", received.faviconDomain)
    }

    @Test
    fun `no icon for people on a mail provider or addresses without a real domain`() {
        assertEquals("exemple-site.ch", faviconDomain("A@Exemple-Site.CH "))
        assertNull(faviconDomain("someone@gmail.com"))
        assertNull(faviconDomain("someone@bluewin.ch"))
        assertNull(faviconDomain("root@localhost"))
        assertNull(faviconDomain("x@printer.local"))
        assertNull(faviconDomain("x@box.home.arpa"))
        assertNull(faviconDomain("x@a..ch"))
        assertNull(faviconDomain("x@exemple.c"))
        assertNull(faviconDomain("x@exämple.ch"))
        assertNull(faviconDomain("no address"))
        assertNull(faviconDomain(null))
    }

    @Test
    fun `an answer is an image, a definitive miss, or worth asking again`() {
        assertTrue(FaviconResult.of(200, null, byteArrayOf(1)) is FaviconResult.Image)
        assertEquals(FaviconResult.Missing, FaviconResult.of(200, null, ByteArray(0)))
        assertEquals(FaviconResult.Missing, FaviconResult.of(400, null, ByteArray(0)))
        assertEquals(FaviconResult.Missing, FaviconResult.of(404, null, ByteArray(0)))
        assertEquals(FaviconResult.Unavailable, FaviconResult.of(404, "Transient", ByteArray(0)))
        assertEquals(FaviconResult.Unavailable, FaviconResult.of(429, null, ByteArray(0)))
        assertEquals(FaviconResult.Unavailable, FaviconResult.of(503, null, ByteArray(0)))
    }

    @Test
    fun `a failure waits a minute, then ten, a miss is for the session, an image clears the failures`() {
        val misses = FaviconMisses()
        assertNull(misses.wait("a.ch", 0))
        misses.record(FaviconResult.Unavailable, "a.ch", 0)
        assertEquals(60_000L, misses.wait("a.ch", 0))
        assertEquals(1_000L, misses.wait("a.ch", 59_000))
        assertNull(misses.wait("a.ch", 60_000))
        misses.record(FaviconResult.Unavailable, "a.ch", 60_000)
        assertEquals(600_000L, misses.wait("a.ch", 60_000))
        misses.record(FaviconResult.Unavailable, "a.ch", 700_000)
        assertEquals(600_000L, misses.wait("a.ch", 700_000))
        misses.record(FaviconResult.Image(byteArrayOf(1)), "a.ch", 700_001)
        assertNull(misses.wait("a.ch", 700_001))
        misses.record(FaviconResult.Missing, "b.ch", 0)
        assertEquals(Long.MAX_VALUE, misses.wait("b.ch", 10_000_000))
    }

    @Test
    fun `Dans offers only what makes sense for the list shown`() {
        val two = listOf(ACCOUNT_A, ACCOUNT_B)
        val one = listOf(ACCOUNT_A)
        assertEquals(listOf(SearchIn.All), searchOptions(Mailbox.Unified, two))
        assertEquals(listOf(SearchIn.All), searchOptions(Mailbox.Label("l", "Factures"), two))
        assertEquals(listOf(SearchIn.Account, SearchIn.All), searchOptions(Mailbox.Unified, one))
        assertEquals(listOf(SearchIn.Folder, SearchIn.Account, SearchIn.All), searchOptions(Mailbox.inbox(ACCOUNT_A), two))
    }

    @Test
    fun `Dans asks every account, one account, or one folder`() {
        val two = listOf(ACCOUNT_A, ACCOUNT_B)
        val archive = Mailbox.Folder(ACCOUNT_A, "Archive")
        assertEquals(null to null, searchScope(archive, SearchIn.All, two))
        assertEquals(ACCOUNT_A to null, searchScope(archive, SearchIn.Account, two))
        assertEquals(ACCOUNT_A to "Archive", searchScope(archive, SearchIn.Folder, two))
        assertEquals(ACCOUNT_A to "INBOX", searchScope(Mailbox.inbox(ACCOUNT_A), SearchIn.Folder, two))
        // One account: « toute la boîte » from the unified list is that account.
        assertEquals(ACCOUNT_A to null, searchScope(Mailbox.Unified, SearchIn.Account, listOf(ACCOUNT_A)))
        // A choice that does not apply (left over from another list) searches everything.
        assertEquals(null to null, searchScope(Mailbox.Unified, SearchIn.Folder, two))
        assertEquals(null to null, searchScope(Mailbox.Label("l", "Factures"), SearchIn.Account, two))
    }
}
