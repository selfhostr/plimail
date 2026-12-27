package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.decimalMark
import io.selfhostr.plimail.core.ui.oneDecimal
import io.selfhostr.plimail.core.ui.byteUnits
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.DraftBodyContent
import io.selfhostr.plimail.api.models.MailSendGetReplyDraft200Response
import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.core.network.fileSize
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.OffsetDateTime
import java.time.ZoneId

/** How the composer was opened: the `mode` of [ComposeDestination]. */
enum class ComposeMode(val arg: String) {
    New("new"),
    Reply("reply"),
    ReplyAll("replyAll"),
    Forward("forward"),
    ;

    companion object {
        fun of(arg: String?): ComposeMode = entries.firstOrNull { it.arg == arg } ?: New
    }
}

/** One address of To, Cc or Bcc. [name] only when known (a suggestion, the original message). */
@Serializable
data class Recipient(val email: String, val name: String? = null) {
    val valid: Boolean get() = isValidEmail(email)

    /** The name, unless it could be taken for an address: then the address the message really goes to. */
    val label: String get() = name?.takeIf { n -> n.isNotBlank() && n.none { it in AT_SIGNS } } ?: email

    private companion object {
        /** `@` and the characters drawn like it. */
        const val AT_SIGNS = "@\uFF20\uFE6B"
    }
}

enum class RecipientField { To, Cc, Bcc }

/** Who a message goes out from: an account, or one of its aliases. */
@Serializable
data class Identity(
    val accountId: String,
    val aliasId: String?,
    val name: String,
    val email: String,
    /** The stored signature the server appends (HTML), null for none. */
    val signatureHtml: String?,
) {
    val key: String get() = aliasId?.let { "alias:$it" } ?: "account:$accountId"
}

/** The original of a reply or forward: sent as `quotedBody` and `quotedBodyHtml`, never edited. */
@Serializable
data class Quote(
    val text: String,
    val html: String,
    val inReplyTo: String? = null,
    val references: String? = null,
    /** The lines above the original (the "a écrit" line, or the forward header), to rebuild the HTML around it. */
    val header: List<String> = emptyList(),
)

/**
 * A file of the original message the new one carries (`forwardedAttachments`). With a [contentId] it is an inline image
 * of the quote (`cid:` in its HTML): it has no chip, and travels with the message so the image still shows.
 */
@Serializable
data class ForwardedFile(val messageId: String, val part: String, val name: String, val size: Long, val contentId: String? = null)

/** A reply template of the user's preferences (`replyTemplates`): [text] is what "Modèles" puts in the message. */
data class MailTemplate(val id: String, val name: String, val text: String)

/** What a reply, reply to all or forward starts from. */
data class StartingDraft(
    val to: List<Recipient> = emptyList(),
    val cc: List<Recipient> = emptyList(),
    val subject: String = "",
    val quote: Quote? = null,
    val forwarded: List<ForwardedFile> = emptyList(),
    /** The identity the original was addressed to, when it is one of the user's. */
    val fromKey: String? = null,
    /** The addresses the sender asks to answer to (`Reply-To`) other than their own. */
    val replyElsewhere: List<String> = emptyList(),
)

/** 25 MB over uploads and forwarded parts (spec mail-send, "25 MB total"). */
const val MAX_ATTACHMENT_BYTES: Long = 26_214_400L

/** The same rule as the server: trimmed, no CR, LF, NUL or space, one `@` neither first nor last, a dot after it. */
fun isValidEmail(value: String): Boolean {
    val s = value.trim()
    if (s.isEmpty() || s.any { it == '\r' || it == '\n' || it == '\u0000' || it.isWhitespace() }) return false
    val at = s.lastIndexOf('@')
    if (at <= 0 || at == s.length - 1) return false
    val domain = s.substring(at + 1)
    return '.' in domain && !domain.startsWith('.') && !domain.endsWith('.')
}

/** `Camille <camille@exemple.ch>`, `camille@exemple.ch`, or a list of them separated by commas or semicolons. */
fun parseRecipients(text: String): List<Recipient> =
    text.split(',', ';').map { it.trim() }.filter { it.isNotEmpty() }.map { part ->
        val match = Regex("""^"?([^"<]*?)"?\s*<([^>]+)>$""").find(part)
        if (match != null) {
            Recipient(match.groupValues[2].trim(), match.groupValues[1].trim().ifEmpty { null })
        } else {
            Recipient(part)
        }
    }

/** Adds [more] to [list], skipping addresses already there (case-insensitive). */
fun addRecipients(list: List<Recipient>, more: List<Recipient>): List<Recipient> {
    val out = list.toMutableList()
    for (r in more) {
        if (out.none { it.email.equals(r.email, ignoreCase = true) }) out += r
    }
    return out
}

/** `Re: x` or `Fwd: x`, without a second prefix (`TR:` counts as a forward prefix). */
fun prefixSubject(prefix: String, subject: String?): String {
    val s = subject.orEmpty().trim()
    val already = if (prefix == "Re") Regex("^re\\s*:", RegexOption.IGNORE_CASE) else Regex("^(fwd?|tr)\\s*:", RegexOption.IGNORE_CASE)
    return if (already.containsMatchIn(s)) s else "$prefix: $s"
}

/** `96 Ko`, `1,4 Mo`, as the web composer writes sizes. */
fun formatSize(bytes: Long): String = when {
    bytes < 1024 -> "$bytes ${byteUnits().bytes}"
    bytes < 1024 * 1024 -> "${Math.round(bytes / 1024.0)} ${byteUnits().kilo}"
    else -> "${oneDecimal(bytes / (1024.0 * 1024.0)).removeSuffix("${decimalMark()}0")} ${byteUnits().mega}"
}

/**
 * The quote as HTML, the way the web builds it from `mailSend.getQuote`: the header, then the sanitized original (in a
 * blockquote for a reply). [original] keeps its `cid:` images, which leave as forwarded parts.
 */
fun quoteWithOriginal(plain: Quote, original: String, forward: Boolean): Quote {
    val lines = plain.header
    val html = if (forward) {
        "<br><div>${lines.joinToString("<br>") { escapeHtml(it) }}</div><br><div>$original</div>"
    } else {
        "<br><div>${escapeHtml(lines.joinToString(" "))}</div><blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;" +
            "padding-left:1ex\">$original</blockquote>"
    }
    return plain.copy(html = html)
}

/** The identities of `accounts.list`: each account, then its aliases. The signature follows the web rule. */
fun identitiesOf(accounts: List<AccountWithAliases>): List<Identity> = accounts.flatMap { account ->
    val accountSignature = account.signature?.takeIf { account.signatureEnabled && it.isNotBlank() }
    val main = Identity(account.id, null, account.senderName?.takeIf { it.isNotBlank() } ?: account.name, account.emailAddress, accountSignature)
    val aliases = account.aliases.map { alias ->
        // An alias without its own signature inherits the account's (spec mail-send, "Identity").
        val html = if (!account.signatureEnabled) null else alias.signature ?: accountSignature
        Identity(account.id, alias.id, alias.name, alias.email, html?.takeIf { it.isNotBlank() })
    }
    listOf(main) + aliases
}

private fun dateLabel(iso: String?, zone: ZoneId, pattern: String): String =
    iso?.let { runCatching { OffsetDateTime.parse(it).atZoneSameInstant(zone).format(dateFormat(pattern)) }.getOrNull() }.orEmpty()

private fun senderLabel(m: MessageDetail): String = when {
    !m.fromName.isNullOrBlank() && !m.fromEmail.isNullOrBlank() -> "${m.fromName} <${m.fromEmail}>"
    else -> m.fromEmail ?: m.fromName.orEmpty()
}

internal fun escapeHtml(s: String): String = buildString {
    for (c in s) {
        when (c) {
            '&' -> append("&amp;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            '"' -> append("&quot;")
            '\'' -> append("&#39;")
            else -> append(c)
        }
    }
}

/**
 * The original as quoted text, built from its text part (escaped for the HTML copy), as the web composer
 * does: no mail HTML is put back into the message.
 */
fun quoteOf(
    m: MessageDetail,
    body: MessageBody?,
    forward: Boolean,
    zone: ZoneId = ZoneId.systemDefault(),
    words: QuoteWords = QuoteWords(),
): Quote {
    val text = (body?.text ?: m.snippet ?: "").replace("\r\n", "\n").trimEnd()
    if (!forward) {
        val head = words.replyHead.format(dateLabel(m.date, zone, words.datePattern), senderLabel(m))
        val quoted = text.split('\n').joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }
        val references = listOfNotNull(m.threadReferences, m.messageId).joinToString(" ").trim()
        return Quote(
            text = "\n\n$head\n$quoted",
            html = "<br><div>${escapeHtml(head)}</div><blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;" +
                "padding-left:1ex\">${escapeHtml(text).replace("\n", "<br>")}</blockquote>",
            inReplyTo = m.messageId,
            references = references.ifEmpty { null },
            header = listOf(head),
        )
    }
    val to = m.toAddresses.orEmpty().joinToString(", ") { if (it.name.isNotBlank()) "${it.name} <${it.email}>" else it.email }
    val lines = listOf(
        words.forwardTitle,
        words.from.format(senderLabel(m)),
        words.date.format(dateLabel(m.date, zone, words.datePattern)),
        words.subject.format(m.subject.orEmpty()),
        words.to.format(to),
    )
    return Quote(
        text = "\n\n${lines.joinToString("\n")}\n\n$text",
        html = "<br><div>${lines.joinToString("<br>") { escapeHtml(it) }}</div><br><div>${escapeHtml(text).replace("\n", "<br>")}</div>",
        header = lines,
    )
}

/**
 * The draft a reply, a reply to all or a forward starts from. [own] are the user's addresses (lower case):
 * a reply to all leaves them out, and replying to one's own sent message goes to its recipients.
 */
fun startingDraft(
    mode: ComposeMode,
    m: MessageDetail,
    body: MessageBody?,
    own: Set<String>,
    identities: List<Identity>,
    zone: ZoneId = ZoneId.systemDefault(),
    words: QuoteWords = QuoteWords(),
): StartingDraft {
    val fromKey = fromKeyFor(m, identities)
    if (mode == ComposeMode.Forward) {
        val files = body?.attachments.orEmpty().filter { it.disposition != "inline" }.map {
            ForwardedFile(m.id, it.part, it.filename, it.fileSize)
        }
        return StartingDraft(subject = prefixSubject("Fwd", m.subject), quote = quoteOf(m, body, forward = true, zone, words), forwarded = files, fromKey = fromKey)
    }
    fun notOwn(a: MailAddress) = a.email.trim().lowercase() !in own
    fun toRecipient(a: MailAddress) = Recipient(a.email.trim(), a.name.trim().ifEmpty { null })
    val replyTo = m.replyTo.orEmpty().ifEmpty {
        m.fromEmail?.let { listOf(MailAddress(name = m.fromName.orEmpty(), email = it)) }.orEmpty()
    }
    val primary = replyTo.filter(::notOwn).ifEmpty { m.toAddresses.orEmpty() }
    var to = addRecipients(emptyList(), primary.map(::toRecipient))
    var cc = emptyList<Recipient>()
    if (mode == ComposeMode.ReplyAll) {
        to = addRecipients(to, m.toAddresses.orEmpty().filter(::notOwn).map(::toRecipient))
        val inTo = to.map { it.email.lowercase() }.toSet()
        cc = addRecipients(emptyList(), m.ccAddresses.orEmpty().filter(::notOwn).filter { it.email.lowercase() !in inTo }.map(::toRecipient))
    }
    val elsewhere = m.replyTo.orEmpty().filter(::notOwn).map { it.email.trim() }.filterNot { it.isEmpty() || it.equals(m.fromEmail?.trim(), ignoreCase = true) }
    return StartingDraft(
        to = to, cc = cc, subject = prefixSubject("Re", m.subject), quote = quoteOf(m, body, forward = false, zone, words), fromKey = fromKey,
        replyElsewhere = elsewhere.distinctBy { it.lowercase() },
    )
}

/** The identity the original was addressed to (an alias first), else the account it arrived in. */
private fun fromKeyFor(m: MessageDetail, identities: List<Identity>): String? {
    val addressed = (m.deliveryAddresses.orEmpty() + m.toAddresses.orEmpty().map { it.email } + m.ccAddresses.orEmpty().map { it.email })
        .map { it.trim().lowercase() }.toSet()
    val ofAccount = identities.filter { it.accountId == m.accountId }
    return (ofAccount.firstOrNull { it.aliasId != null && it.email.lowercase() in addressed } ?: ofAccount.firstOrNull { it.aliasId == null })?.key
}

/** A signature as lines of text, as it reads in the message: tags dropped, line breaks kept. */
fun signatureText(html: String): String {
    val withBreaks = html
        .replace(Regex("(?i)<br\\s*/?>"), "\n")
        .replace(Regex("(?i)</(p|div|li|tr|h[1-6]|blockquote|table)>"), "\n")
        .replace(Regex("(?is)<(script|style)[^>]*>.*?</\\1>"), "")
        .replace(Regex("<[^>]*>"), "")
    val decoded = withBreaks
        .replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'")
        .replace("&amp;", "&")
    return decoded.split('\n').map { it.replace(Regex("[ \\t\\u00a0]+"), " ").trim() }
        .fold(mutableListOf<String>()) { acc, line -> if (line.isNotEmpty() || acc.lastOrNull()?.isNotEmpty() == true) acc += line; acc }
        .joinToString("\n").trim()
}

/** A file of a saved draft, uploaded again when the draft is reopened (see [ComposeRepository.draftFile]). */
data class DraftFile(val messageId: String, val part: String, val name: String, val type: String, val size: Long?)

/**
 * A reply draft saved earlier, reopened as it was (`mailSend.getReplyDraft?open=true`): its recipients, subject and
 * text (which already holds the signature and the quote it was saved with), its reply headers, priority, read receipt
 * and files, and the pointer the next save replaces.
 */
data class ResumedDraft(
    val ref: DraftRef,
    val to: List<Recipient>,
    val cc: List<Recipient>,
    val bcc: List<Recipient>,
    val subject: String,
    val body: String,
    val inReplyTo: String?,
    val references: String?,
    val highPriority: Boolean,
    val readReceipt: Boolean,
    val files: List<DraftFile>,
    val fromKey: String?,
    /** The saved copy has files or a text that could not be read: it is not to be replaced by what is here. */
    val incomplete: Boolean = false,
)

/** The [ResumedDraft] of an answer, or null when there is no saved draft (or it is not usable). */
fun resumedDraft(answer: MailSendGetReplyDraft200Response, identities: List<Identity>): ResumedDraft? {
    val d = answer.draft ?: return null
    val uid = d.uid.toLong().takeIf { it > 0 } ?: return null
    val body = answer.body
    val ofAccount = identities.filter { it.accountId == d.accountId }
    val from = ofAccount.firstOrNull { it.email.equals(d.fromEmail?.trim(), ignoreCase = true) } ?: ofAccount.firstOrNull { it.aliasId == null }
    return ResumedDraft(
        ref = DraftRef(uid, d.folder, d.accountId),
        to = addressesOf(d.toAddresses),
        cc = addressesOf(d.ccAddresses),
        bcc = addressesOf(d.bccAddresses),
        subject = d.subject.orEmpty(),
        body = (body?.text ?: body?.html?.let(::signatureText)).orEmpty().replace("\r\n", "\n").trimEnd(),
        inReplyTo = d.inReplyTo?.ifBlank { null },
        references = d.threadReferences?.ifBlank { null },
        highPriority = body?.priority == DraftBodyContent.Priority.HIGH,
        readReceipt = body?.readReceipt == true,
        files = body?.attachments.orEmpty().map { DraftFile(d.id, it.part, it.filename, it.type, null) },
        fromKey = from?.key,
        incomplete = body == null || d.hasAttachments == true && body.attachments.isNullOrEmpty(),
    )
}

/** The [ResumedDraft] of a saved message [message] with its [body] (the draft [ref] a failed send left in Drafts). */
fun resumedDraftOf(message: MessageDetail, body: MessageBody, ref: DraftRef, identities: List<Identity>): ResumedDraft {
    val ofAccount = identities.filter { it.accountId == message.accountId }
    val from = ofAccount.firstOrNull { it.email.equals(message.fromEmail?.trim(), ignoreCase = true) } ?: ofAccount.firstOrNull { it.aliasId == null }
    return ResumedDraft(
        ref = ref,
        to = message.toAddresses.orEmpty().map { Recipient(it.email, it.name.ifBlank { null }) }.let { addRecipients(emptyList(), it) },
        cc = message.ccAddresses.orEmpty().map { Recipient(it.email, it.name.ifBlank { null }) }.let { addRecipients(emptyList(), it) },
        bcc = body.bccAddresses.map { Recipient(it.email, it.name.ifBlank { null }) }.let { addRecipients(emptyList(), it) },
        subject = message.subject.orEmpty(),
        body = (body.text ?: body.html?.let(::signatureText)).orEmpty().replace("\r\n", "\n").trimEnd(),
        inReplyTo = message.inReplyTo?.ifBlank { null },
        references = message.threadReferences?.ifBlank { null },
        highPriority = false,
        readReceipt = false,
        files = body.attachments.filter { it.disposition != "inline" }.map { DraftFile(message.id, it.part, it.filename, it.type, it.fileSize) },
        fromKey = from?.key,
        incomplete = message.hasAttachments == true && body.attachments.isEmpty(),
    )
}

/** The `to_addresses` of a stored row: `[{ "name", "email" }]` (`address` also read), anything else as none. */
internal fun addressesOf(value: JsonElement?): List<Recipient> {
    val list = value as? JsonArray ?: return emptyList()
    return addRecipients(
        emptyList(),
        list.mapNotNull { item ->
            val o = item as? JsonObject ?: return@mapNotNull null
            fun field(name: String) = (o[name] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
            val email = field("email")?.ifEmpty { null } ?: field("address")?.ifEmpty { null } ?: return@mapNotNull null
            Recipient(email, field("name")?.ifEmpty { null })
        },
    )
}
