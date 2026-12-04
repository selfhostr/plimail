package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.models.MessageListResponse
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * A row of `mail.listMessages`, flat (`MessageListItem`) or threaded (`ThreadListItem`). The generated
 * `MessageListResponse` keeps `messages` as JSON (a union of two lists): the fields the list draws are read
 * here, the thread ones are null on a flat row.
 */
@Serializable
data class MailRow(
    val id: String,
    val folder: String,
    @SerialName("account_id") val accountId: String,
    @SerialName("account_color") val accountColor: String = "",
    val subject: String? = null,
    @SerialName("from_name") val fromName: String? = null,
    @SerialName("from_email") val fromEmail: String? = null,
    val date: String? = null,
    val snippet: String? = null,
    @SerialName("is_read") val isRead: Boolean = true,
    @SerialName("is_starred") val isStarred: Boolean = false,
    @SerialName("has_attachments") val hasAttachments: Boolean = false,
    /** Threaded rows only: the thread key. */
    @SerialName("thread_id") val threadId: String? = null,
    /** Threaded rows only: messages of the thread across folders (1 when alone). */
    @SerialName("message_count") val messageCount: Int? = null,
    /** Threaded rows only: unread listed rows of the thread. */
    @SerialName("unread_count") val unreadCount: Int? = null,
    /** Threaded rows only: another listed row of the thread is starred. */
    @SerialName("others_starred") val othersStarred: Boolean? = null,
) {
    /** Unread as the web draws it: a thread row while any listed message of it is, a flat row by its flag. */
    val unread: Boolean get() = unreadCount?.let { it > 0 } ?: !isRead

    /** Messages behind the row: the thread's count, 1 for a flat row. */
    val count: Int get() = messageCount ?: 1

    /** The row with its own read flag changed; a thread row's unread count follows, as on the web. */
    fun withRead(read: Boolean): MailRow {
        if (read == isRead) return this
        val unread = unreadCount?.let { (it + if (read) -1 else 1).coerceAtLeast(0) }
        return copy(isRead = read, unreadCount = unread)
    }

    val starred: Boolean get() = isStarred || othersStarred == true
}

private val rowJson = Json { ignoreUnknownKeys = true }

/** The rows of a list answer; an answer without a `messages` array has none. */
fun MessageListResponse.rows(): List<MailRow> =
    (messages as? JsonArray)?.map { rowJson.decodeFromJsonElement<MailRow>(it) }.orEmpty()
