package io.selfhostr.plimail.feature.compose

import java.io.ByteArrayOutputStream

/**
 * What a `mailto:` link (RFC 6068) asks the composer to open with. A link never sends anything: it only fills
 * the composer. Headers other than to, cc, bcc, subject and body (attach, in-reply-to...) are ignored, and the
 * body is plain text.
 */
data class MailtoLink(
    val to: List<String> = emptyList(),
    val cc: List<String> = emptyList(),
    val bcc: List<String> = emptyList(),
    val subject: String = "",
    val body: String = "",
    /** The mail leaves from the address of this account that received what it answers; never read from a link. */
    val from: SenderHint? = null,
) {
    companion object {
        /** The link behind [uri] (`mailto:a@b.ch?subject=Hi`), or null when it is not a mailto link. */
        fun parse(uri: String?): MailtoLink? {
            val text = uri?.trim() ?: return null
            if (!text.startsWith("mailto:", ignoreCase = true)) return null
            val rest = text.substring("mailto:".length).substringBefore('#')
            val path = rest.substringBefore('?')
            val query = if ('?' in rest) rest.substringAfter('?') else ""
            var link = MailtoLink(to = splitAddresses(decode(path)))
            for (pair in query.split('&')) {
                if (pair.isEmpty()) continue
                val name = decode(pair.substringBefore('=')).lowercase()
                val value = decode(if ('=' in pair) pair.substringAfter('=') else "")
                link = when (name) {
                    "to" -> link.copy(to = link.to + splitAddresses(value))
                    "cc" -> link.copy(cc = link.cc + splitAddresses(value))
                    "bcc" -> link.copy(bcc = link.bcc + splitAddresses(value))
                    "subject" -> link.copy(subject = value.replace("\r\n", " ").replace('\r', ' ').replace('\n', ' '))
                    // Line breaks come as %0D%0A: the composer wants plain \n.
                    "body" -> link.copy(body = value.replace("\r\n", "\n").replace('\r', '\n'))
                    else -> link
                }
            }
            return link
        }

        /**
         * The link an `ACTION_SENDTO` or `ACTION_VIEW` intent carries: its mailto data, and the extras
         * (`EXTRA_EMAIL`, `EXTRA_CC`, `EXTRA_BCC`, `EXTRA_SUBJECT`, `EXTRA_TEXT`) added over what the link says.
         * Null when the data is not a mailto link.
         */
        fun of(data: String?, email: List<String>, cc: List<String>, bcc: List<String>, subject: String?, text: CharSequence?): MailtoLink? {
            val link = parse(data) ?: return null
            return link.copy(
                to = (link.to + email.flatMap(::splitAddresses)).distinctBy { it.lowercase() },
                cc = (link.cc + cc.flatMap(::splitAddresses)).distinctBy { it.lowercase() },
                bcc = (link.bcc + bcc.flatMap(::splitAddresses)).distinctBy { it.lowercase() },
                subject = link.subject.ifEmpty { subject?.replace(Regex("[\r\n]+"), " ").orEmpty() },
                body = link.body.ifEmpty { text?.toString()?.replace("\r\n", "\n").orEmpty() },
            )
        }

        /** Addresses separated by commas, semicolons or spaces, empty ones dropped, repeats kept once. */
        fun splitAddresses(text: String): List<String> =
            text.split(',', ';', ' ', '\n', '\t').map { it.trim() }.filter { it.isNotEmpty() }.distinctBy { it.lowercase() }

        /** Percent-decoding as UTF-8; a literal `+` stays a `+` (this is not a form), a stray `%` stays as it is. */
        internal fun decode(text: String): String {
            if ('%' !in text) return text
            val out = ByteArrayOutputStream(text.length)
            var i = 0
            while (i < text.length) {
                val c = text[i]
                if (c == '%' && i + 2 < text.length) {
                    val h = Character.digit(text[i + 1], 16)
                    val l = Character.digit(text[i + 2], 16)
                    if (h >= 0 && l >= 0) {
                        out.write(h * 16 + l)
                        i += 3
                        continue
                    }
                }
                val point = text.codePointAt(i)
                out.write(String(Character.toChars(point)).toByteArray(Charsets.UTF_8))
                i += Character.charCount(point)
            }
            return String(out.toByteArray(), Charsets.UTF_8)
        }
    }
}

/** Which identity writes: the one of [accountId] that is among [recipients], else any among them, else the account's. */
data class SenderHint(val accountId: String, val recipients: List<String>) {
    fun pick(identities: List<Identity>): Identity? {
        val to = recipients.map { it.trim().lowercase() }
        fun received(i: Identity) = i.email.lowercase() in to
        return identities.firstOrNull { it.accountId == accountId && received(it) }
            ?: identities.firstOrNull { it.accountId == accountId && it.aliasId == null }
            ?: identities.firstOrNull { received(it) }
    }
}

/**
 * The mail that asks a sender to stop writing, from its `mailto:`: the address, the subject and the text, and nothing
 * else of the link (no copy, no file).
 */
fun unsubscribeMail(mailto: String, accountId: String, recipients: List<String>): MailtoLink? {
    val link = MailtoLink.parse(mailto)?.takeIf { it.to.isNotEmpty() } ?: return null
    return MailtoLink(to = link.to.take(1), subject = link.subject, body = link.body, from = SenderHint(accountId, recipients))
}

/** The recipient chips a link's addresses become. */
internal fun List<String>.asRecipients(): List<Recipient> = map { Recipient(it) }
