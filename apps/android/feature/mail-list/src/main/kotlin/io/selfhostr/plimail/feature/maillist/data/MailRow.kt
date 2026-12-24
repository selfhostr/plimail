package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.api.models.MessageListItem
import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.api.models.ThreadListItem
import io.selfhostr.plimail.core.database.CachedRow

/**
 * A row of `mail.listMessages`, flat (`MessageListItem`) or threaded (`ThreadListItem`): the fields the list
 * draws, the thread ones null on a flat row.
 */
data class MailRow(
    val id: String,
    val folder: String,
    val accountId: String,
    val accountColor: String = "",
    val subject: String? = null,
    val fromName: String? = null,
    val fromEmail: String? = null,
    val date: String? = null,
    val snippet: String? = null,
    val isRead: Boolean = true,
    val isStarred: Boolean = false,
    val hasAttachments: Boolean = false,
    /** Threaded rows only: the thread key. */
    val threadId: String? = null,
    /** Threaded rows only: messages of the thread across folders (1 when alone). */
    val messageCount: Int? = null,
    /** Threaded rows only: unread listed rows of the thread. */
    val unreadCount: Int? = null,
    /** Threaded rows only: another listed row of the thread is starred. */
    val othersStarred: Boolean? = null,
    /** Ids of the labels the message holds (`labels.list`); not kept on the phone. */
    val labels: List<String> = emptyList(),
    /** Who it was sent to; null in a list kept on the phone, which does not keep them. */
    val to: List<MailAddress>? = null,
    /** Its copies, as [to]: the reader shows them before it reads the message. */
    val cc: List<MailAddress>? = null,
    /**
     * `sender_verified` of the message (a conversation's: the opener's, whose sender the row shows): the server that
     * received it vouches for its sender; null is an older server or unknown. Decoded and kept for later: no decoration
     * is drawn beside a mail's sender.
     */
    val senderVerified: Boolean? = null,
) {
    /** Unread as the web draws it: a thread row while any listed message of it is, a flat row by its flag. */
    val unread: Boolean get() = unreadCount?.let { it > 0 } ?: !isRead

    /** Messages behind the row: the thread's count, 1 for a flat row. */
    val count: Int get() = messageCount ?: 1

    /** A row that stands for several mails: archiving or trashing it takes them all. */
    val isConversation: Boolean get() = threadId != null && count > 1

    /** The row with its own read flag changed; a thread row's unread count follows, as on the web. */
    fun withRead(read: Boolean): MailRow {
        if (read == isRead) return this
        val unread = unreadCount?.let { (it + if (read) -1 else 1).coerceAtLeast(0) }
        return copy(isRead = read, unreadCount = unread)
    }

    val starred: Boolean get() = isStarred || othersStarred == true

    /** The sender as the list names it: the name, else the address. */
    val sender: String get() = fromName?.takeIf { it.isNotBlank() } ?: fromEmail.orEmpty()

    /**
     * Who a row names when the mail is the user's own (iOS `MessageSummary.listRecipients`): the recipients other
     * than the user, or null when the row names its sender. Mail from one of [own] counts, and so does every row of
     * a Sent or Drafts folder ([inSentBox]). Mail sent only to the user keeps the sender, except in Sent or Drafts
     * where the recipients are shown as they are. [own] is lower case.
     */
    fun listRecipients(own: Set<String>, inSentBox: Boolean = false): List<MailAddress>? {
        val from = fromEmail?.trim()?.lowercase().orEmpty()
        if (!inSentBox && from !in own) return null
        val all = to.orEmpty()
        val others = all.filter { it.email.trim().lowercase() !in own }
        if (others.isNotEmpty()) return others
        return if (inSentBox && all.isNotEmpty()) all else null
    }

    /** The name a row shows: the sender, or for the user's own mail who it went to (« Mathieu, Sophie +2 »). */
    fun listName(own: Set<String>, inSentBox: Boolean = false): String {
        val recipients = listRecipients(own, inSentBox) ?: return sender
        val shown = recipients.take(2).joinToString(", ") { it.label }
        return if (recipients.size > 2) "$shown +${recipients.size - 2}" else shown
    }
}

/** An address as a list names it: the name, else the address. */
val MailAddress.label: String get() = name.trim().ifEmpty { email }

/** The rows of a list answer, threaded or flat. */
fun MessageListResponse.rows(): List<MailRow> = when (this) {
    is MessageListResponse.ThreadedMessageListValue -> value.messages.map { it.toRow() }
    is MessageListResponse.FlatMessageListValue -> value.messages.map { it.toRow() }
}

val MessageListResponse.nextCursor: String?
    get() = when (this) {
        is MessageListResponse.ThreadedMessageListValue -> value.nextCursor
        is MessageListResponse.FlatMessageListValue -> value.nextCursor
    }

val MessageListResponse.total: Int
    get() = when (this) {
        is MessageListResponse.ThreadedMessageListValue -> value.total
        is MessageListResponse.FlatMessageListValue -> value.total
    }

private fun ThreadListItem.toRow() = MailRow(
    id = id, folder = folder, accountId = accountId, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, threadId = threadId, messageCount = messageCount,
    unreadCount = unreadCount, othersStarred = othersStarred, labels = labels.orEmpty(), to = toAddresses, cc = ccAddresses, senderVerified = senderVerified,
)

private fun MessageListItem.toRow() = MailRow(
    id = id, folder = folder, accountId = accountId, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, labels = labels.orEmpty(), to = toAddresses, cc = ccAddresses, senderVerified = senderVerified,
)

internal fun MailRow.toCached() = CachedRow(
    id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, threadId = threadId, messageCount = messageCount,
    unreadCount = unreadCount, othersStarred = othersStarred, senderVerified = senderVerified,
)

internal fun CachedRow.toRow() = MailRow(
    id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, threadId = threadId, messageCount = messageCount,
    unreadCount = unreadCount, othersStarred = othersStarred, senderVerified = senderVerified,
)
