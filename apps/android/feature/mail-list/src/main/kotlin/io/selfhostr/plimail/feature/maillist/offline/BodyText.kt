package io.selfhostr.plimail.feature.maillist.offline

import io.selfhostr.plimail.api.models.AttachmentInfo
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.api.models.MessageListItem
import io.selfhostr.plimail.core.database.CachedRow
import io.selfhostr.plimail.core.database.KeptHeader
import io.selfhostr.plimail.core.database.MailPart
import io.selfhostr.plimail.core.network.PlimailHttp
import java.time.Instant

private val hidden = Regex("<(style|script|head|title)\\b.*?</\\1\\s*>", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
private val tag = Regex("<[^>]*>")
private val entity = Regex("&(#x?[0-9a-fA-F]+|[a-zA-Z]+);")
private val spaces = Regex("\\s+")
private val named = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ")

/** The words of a body, for the search without a network. Nothing for an encrypted one: only its cipher text is here. */
fun MessageBody.searchText(): String {
    if (pgp == MessageBody.Pgp.ENCRYPTED) return ""
    // Both: the text beside a page often says no more than « open it in a browser ».
    return spaces.replace("${html?.let(::htmlText).orEmpty()} ${text.orEmpty()}", " ").trim()
}

private fun htmlText(source: String): String =
    entity.replace(tag.replace(hidden.replace(source, " "), " ")) { m ->
        val code = m.groupValues[1]
        val number = when {
            code.startsWith("#x", ignoreCase = true) -> code.drop(2).toIntOrNull(16)
            code.startsWith("#") -> code.drop(1).toIntOrNull()
            else -> null
        }
        number?.takeIf { Character.isValidCodePoint(it) }?.let { String(Character.toChars(it)) } ?: named[code] ?: " "
    }

fun MessageBody.parts(): List<MailPart> = attachments.map { MailPart(it.part, it.filename, it.type, it.decodedSize()) }

/** The server gives the size as the mail carries it: base64 (what files travel in) is a third larger than the file. */
private fun AttachmentInfo.decodedSize(): Long {
    val size = propertySize.toLong().coerceAtLeast(0)
    return if (encoding == null || encoding.isNullOrBlank() || encoding.equals("base64", ignoreCase = true)) size / 4 * 3 else size
}

fun epochMs(date: String?): Long = date?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0

fun MessageDetail.toCachedRow() = CachedRow(
    id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject, fromName = fromName,
    fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead, isStarred = isStarred, hasAttachments = hasAttachments,
    senderVerified = senderVerified,
)

/** A list row has every field of `mail.getMessage` but `unsubscribed_at`: the reader opens it as such, no other request. */
internal fun MessageListItem.toKeptHeader() = KeptHeader(
    CachedRow(
        id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject, fromName = fromName,
        fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead, isStarred = isStarred, hasAttachments = hasAttachments,
        senderVerified = senderVerified,
    ),
    epochMs(date),
    PlimailHttp.json.encodeToString(MessageListItem.serializer(), this),
)
