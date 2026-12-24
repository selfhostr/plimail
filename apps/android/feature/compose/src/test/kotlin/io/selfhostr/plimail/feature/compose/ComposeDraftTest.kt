package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.selfhostr.plimail.api.models.AttachmentInfo
import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.math.BigDecimal
import java.time.ZoneId

internal fun message(
    to: List<MailAddress> = listOf(MailAddress("Noé", "noe@exemple.ch"), MailAddress("Luc", "luc@exemple.ch")),
    cc: List<MailAddress> = listOf(MailAddress("", "lea@exemple.ch"), MailAddress("", "support@exemple.ch")),
    replyTo: List<MailAddress> = emptyList(),
    fromEmail: String = "camille@exemple.ch",
    delivery: List<String>? = null,
) = MessageDetail(
    id = "11111111-1111-4111-8111-111111111111",
    uid = "7",
    folder = "INBOX",
    toAddresses = to,
    ccAddresses = cc,
    replyTo = replyTo,
    isRead = true,
    isStarred = false,
    hasAttachments = true,
    accountId = "a1",
    accountName = "Perso",
    accountEmail = "noe@exemple.ch",
    accountColor = "#7da9ff",
    category = null,
    messageId = "<m2@exemple.ch>",
    subject = "Réunion de jeudi",
    fromName = "Camille Rochat",
    fromEmail = fromEmail,
    threadReferences = "<m1@exemple.ch>",
    date = "2026-12-01T13:05:00Z",
    snippet = "Bonjour",
    deliveryAddresses = delivery,
    inReplyTo = null,
    listUnsubscribe = null,
    listUnsubscribePost = null,
    unsubscribedAt = null,
)

internal fun body(text: String = "Bonjour,\n\nOn se voit jeudi ?") = MessageBody(
    lightOnly = false,
    inlineImagesFitted = false,
    attachments = listOf(
        AttachmentInfo(part = "2", filename = "ordre-du-jour.pdf", type = "application/pdf", propertySize = BigDecimal(98_304), disposition = "attachment"),
        AttachmentInfo(part = "3", filename = "logo.png", type = "image/png", propertySize = BigDecimal(2_000), disposition = "inline"),
    ),
    hasBlockedRemoteImages = false,
    remoteImagesBlocked = false,
    remoteImagesProxied = false,
    trackersBlocked = 0,
    bccAddresses = emptyList(),
    text = text,
    html = null,
    darkCss = null,
    pgp = null,
    senderEmail = null,
    senderName = null,
    forwardedFromEmail = null,
    forwardedFromName = null,
    forwardedVia = null,
)

private val identities = listOf(
    Identity("a1", null, "Noé", "noe@exemple.ch", "<p>Noé</p>"),
    Identity("a1", "al1", "Support", "support@exemple.ch", null),
)
private val own = setOf("noe@exemple.ch", "support@exemple.ch")
private val zurich = ZoneId.of("Europe/Zurich")

class ComposeDraftTest {
    @Test
    fun `addresses are checked like the server does`() {
        assertTrue(isValidEmail(" camille@exemple.ch "))
        assertFalse(isValidEmail("camille"))
        assertFalse(isValidEmail("@exemple.ch"))
        assertFalse(isValidEmail("camille@"))
        assertFalse(isValidEmail("cam ille@exemple.ch"))
        assertFalse(isValidEmail("camille@localhost"))
        assertEquals(
            listOf(Recipient("camille@exemple.ch", "Camille Rochat"), Recipient("luc@exemple.ch")),
            parseRecipients("\"Camille Rochat\" <camille@exemple.ch>; luc@exemple.ch,"),
        )
    }

    @Test
    fun `subjects get one prefix only`() {
        assertEquals("Re: Réunion", prefixSubject("Re", "Réunion"))
        assertEquals("RE: Réunion", prefixSubject("Re", "RE: Réunion"))
        assertEquals("Fwd: Réunion", prefixSubject("Fwd", "Réunion"))
        assertEquals("TR: Réunion", prefixSubject("Fwd", "TR: Réunion"))
        assertEquals("Re: ", prefixSubject("Re", null))
    }

    @Test
    fun `a reply goes to the sender, quotes the text and threads`() {
        val d = startingDraft(ComposeMode.Reply, message(cc = listOf(MailAddress("", "lea@exemple.ch"))), body(), own, identities, zurich)
        assertEquals(listOf(Recipient("camille@exemple.ch", "Camille Rochat")), d.to)
        assertEquals(emptyList<Recipient>(), d.cc)
        assertEquals("Re: Réunion de jeudi", d.subject)
        val quote = d.quote!!
        assertEquals("<m2@exemple.ch>", quote.inReplyTo)
        assertEquals("<m1@exemple.ch> <m2@exemple.ch>", quote.references)
        assertEquals(
            "\n\nLe 1 décembre 2026 à 14:05, Camille Rochat <camille@exemple.ch> a écrit :\n> Bonjour,\n>\n> On se voit jeudi ?",
            quote.text,
        )
        assertTrue(quote.html.contains("<blockquote"))
        assertEquals("account:a1", d.fromKey)
    }

    @Test
    fun `reply to all leaves out the user's own addresses and answers from the alias written to`() {
        val d = startingDraft(ComposeMode.ReplyAll, message(replyTo = listOf(MailAddress("Liste", "liste@exemple.ch"))), body(), own, identities, zurich)
        assertEquals(listOf("liste@exemple.ch", "luc@exemple.ch"), d.to.map { it.email })
        assertEquals(listOf("lea@exemple.ch"), d.cc.map { it.email })
        assertEquals("alias:al1", d.fromKey)
    }

    @Test
    fun `a reply to one's own sent message goes to its recipients`() {
        val d = startingDraft(ComposeMode.Reply, message(fromEmail = "noe@exemple.ch", to = listOf(MailAddress("", "luc@exemple.ch"))), body(), own, identities, zurich)
        assertEquals(listOf("luc@exemple.ch"), d.to.map { it.email })
    }

    @Test
    fun `a forward carries the files but not the inline images`() {
        val d = startingDraft(ComposeMode.Forward, message(), body(), own, identities, zurich)
        assertEquals(emptyList<Recipient>(), d.to)
        assertEquals("Fwd: Réunion de jeudi", d.subject)
        assertEquals(listOf(ForwardedFile("11111111-1111-4111-8111-111111111111", "2", "ordre-du-jour.pdf", 98_304)), d.forwarded)
        assertTrue(d.quote!!.text.startsWith("\n\n---------- Message transféré ----------\nDe : Camille Rochat <camille@exemple.ch>"))
        assertNull(d.quote!!.inReplyTo)
    }

    @Test
    fun `a signature reads as its lines of text`() {
        assertEquals("Noé\nSupport client\nexemple.ch & co", signatureText("<p>Noé<br>Support  client</p><div>exemple.ch &amp; co</div>"))
        assertEquals("Noé\n\nexemple.ch", signatureText("Noé<br><br><br>exemple.ch<script>x</script>"))
    }

    @Test
    fun `sizes read as on the web`() {
        assertEquals("512 o", formatSize(512))
        assertEquals("96 Ko", formatSize(98_304))
        assertEquals("1,4 Mo", formatSize(1_468_006))
    }

    @Test
    fun `rich text becomes HTML, escaped`() {
        assertEquals(
            "<div>Bonjour <strong>Camille</strong> &amp; <em>Luc</em></div><div><br></div><ul><li>un</li><li>deux</li></ul><div>mail_a_b@x.ch</div>",
            RichText.toHtml("Bonjour **Camille** & _Luc_\n\n- un\n- deux\nmail_a_b@x.ch"),
        )
        assertEquals("<div>&lt;b&gt;</div>", RichText.toHtml("<b>"))
    }

    @Test
    fun `formatting wraps the selection and toggles lists`() {
        val wrapped = RichText.wrap(TextFieldValue("Bonjour Camille", TextRange(8, 15)), "**")
        assertEquals("Bonjour **Camille**", wrapped.text)
        assertEquals(TextRange(10, 17), wrapped.selection)
        assertEquals("Bonjour Camille", RichText.wrap(wrapped, "**").text)
        val listed = RichText.toggleList(TextFieldValue("un\ndeux", TextRange(0, 7)))
        assertEquals("- un\n- deux", listed.text)
        assertEquals("un\ndeux", RichText.toggleList(listed.copy(selection = TextRange(0, listed.text.length))).text)
        assertEquals("ab😀c", RichText.insert(TextFieldValue("abc", TextRange(2)), "😀").text)
    }

    @Test
    fun `an answer that goes elsewhere says where, and a name never passes for an address`() {
        val asked = message(replyTo = listOf(MailAddress("camille@exemple.ch", "autre@ailleurs.example")))
        val draft = startingDraft(ComposeMode.Reply, asked, null, setOf("noe@exemple.ch"), emptyList())
        assertEquals(listOf("autre@ailleurs.example"), draft.replyElsewhere)
        assertEquals(listOf("autre@ailleurs.example"), draft.to.map { it.label })
        val state = ComposeUiState(to = draft.to, replyElsewhere = draft.replyElsewhere)
        assertEquals(listOf("autre@ailleurs.example"), state.replyTo)
        // Taken off the message: nothing to say.
        assertEquals(emptyList<String>(), state.copy(to = emptyList()).replyTo)
        // The sender's own address, in another case.
        val same = startingDraft(ComposeMode.Reply, message(replyTo = listOf(MailAddress("", "Camille@exemple.ch"))), null, emptySet(), emptyList())
        assertEquals(emptyList<String>(), same.replyElsewhere)
        assertEquals("x@y.example", Recipient("x@y.example", "camille\uFF20exemple.ch").label)
        assertEquals("Camille", Recipient("x@y.example", "Camille").label)
    }
}
