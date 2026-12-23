package io.selfhostr.plimail.core.database

/** A row of a mail list as the list draws it (`MailRow` of feature/mail-list). */
data class CachedRow(
    val id: String,
    val accountId: String,
    val folder: String,
    val accountColor: String = "",
    val subject: String? = null,
    val fromName: String? = null,
    val fromEmail: String? = null,
    val date: String? = null,
    val snippet: String? = null,
    val isRead: Boolean = true,
    val isStarred: Boolean = false,
    val hasAttachments: Boolean = false,
    val threadId: String? = null,
    val messageCount: Int? = null,
    val unreadCount: Int? = null,
    val othersStarred: Boolean? = null,
    /** `sender_verified`; null when the row was kept before the field, or by an older server. */
    val senderVerified: Boolean? = null,
)

/** The rows of one list kept from the last time it was read, in server order. */
data class CachedList(val rows: List<CachedRow>, val total: Int)

/** A message opened in the reader: `mail.getMessage` and, once read, `mail.getBody`, as the server's JSON. */
data class CachedMessage(val id: String, val accountId: String, val detail: String, val body: String?)

/**
 * The last mail this phone saw, to show something at start and without network. The server is the truth:
 * a list read from it replaces what was kept, and nothing written here is ever sent back. Bounded: the first
 * [MAX_ROWS] rows of each list and the last [MAX_MESSAGES] opened messages. Everything goes at sign-out
 * ([clear]), and an account's mail when the account is gone ([keepAccounts]).
 *
 * Lists are named by the caller ([list]'s `key`); `accountId` is the account a list belongs to, null for one
 * that mixes accounts (the unified inbox).
 */
interface MailCache {
    suspend fun list(key: String): CachedList?

    /** The first page of a list, as the server just sent it: what was kept for this list goes. */
    suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int)

    /** A next page, after the rows kept; rows already there stay where they are. */
    suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int)

    /** New flags (read, starred, unread count of a thread) for rows kept in any list, found by id. */
    suspend fun updateFlags(rows: List<CachedRow>)

    /** Messages that left their folder (archived, deleted): out of every list, and out of the reader's. */
    suspend fun remove(ids: Collection<String>)

    /** A value kept as JSON (the accounts, the folders of an account), by its key. */
    suspend fun value(key: String): String?

    suspend fun putValue(key: String, accountId: String?, json: String)

    suspend fun message(id: String): CachedMessage?

    /** Keeps the message's header (and the body it had, if any); the oldest past [MAX_MESSAGES] go. */
    suspend fun putMessage(id: String, accountId: String, detail: String)

    /** The body of a message kept with [putMessage]; nothing happens for a message not kept. */
    suspend fun putBody(id: String, body: String)

    /** Forgets everything about the accounts not in [accountIds] (removed on the server). */
    suspend fun keepAccounts(accountIds: Set<String>)

    suspend fun clear()

    companion object {
        const val MAX_ROWS = 500
        const val MAX_MESSAGES = 200
    }
}
