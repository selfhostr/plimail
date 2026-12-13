package io.selfhostr.plimail.feature.maillist.data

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
}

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
    unreadCount = unreadCount, othersStarred = othersStarred, labels = labels.orEmpty(),
)

private fun MessageListItem.toRow() = MailRow(
    id = id, folder = folder, accountId = accountId, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, labels = labels.orEmpty(),
)

internal fun MailRow.toCached() = CachedRow(
    id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, threadId = threadId, messageCount = messageCount,
    unreadCount = unreadCount, othersStarred = othersStarred,
)

internal fun CachedRow.toRow() = MailRow(
    id = id, accountId = accountId, folder = folder, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, threadId = threadId, messageCount = messageCount,
    unreadCount = unreadCount, othersStarred = othersStarred,
)
