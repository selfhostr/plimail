package io.selfhostr.plimail.core.database

import java.io.File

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

/** An attachment a body names: [size] in bytes once decoded, 0 when the server does not know. */
data class MailPart(val part: String, val filename: String, val type: String, val size: Long)

/** A message opened in the reader: `mail.getMessage` and, once read, `mail.getBody`, as the server's JSON. */
data class CachedMessage(val id: String, val accountId: String, val detail: String, val body: String?)

/**
 * The last mail this phone saw, to show something at start and without network. The server is the truth:
 * a list read from it replaces what was kept, and nothing written here is ever sent back. Bounded: the first
 * [MAX_ROWS] rows of each list and the last [MAX_MESSAGES] opened messages, plus what [KeptMail] keeps by itself.
 * Everything goes at sign-out ([clear]), and an account's mail when the account is gone ([keepAccounts]).
 *
 * Lists are named by the caller ([list]'s `key`); `accountId` is the account a list belongs to, null for one
 * that mixes accounts (the unified inbox).
 */
interface MailCache {
    /**
     * Moves on at each erase ([clear], an account that left). Read it before asking the server, and write the answer with
     * [guarded]: mail that arrives after an erase is not written.
     */
    val generation: Int

    /** Told what leaves the phone, a test on the message ids, so that what is kept of it elsewhere goes too. On a thread for blocking work. */
    var onGone: ((gone: (messageId: String) -> Boolean) -> Unit)?
        get() = null
        set(_) {}

    /** Runs [write] unless an erase came since [generation] was read; an erase waits for it. False when it did not run. */
    suspend fun guarded(generation: Int, write: suspend () -> Unit): Boolean

    suspend fun list(key: String): CachedList?

    /** The first page of a list, as the server just sent it: what was kept for this list goes. */
    suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int)

    /** A next page, after the rows kept; rows already there stay where they are. */
    suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int)

    /** New flags (read, starred, unread count of a thread) for rows kept in any list, found by id. */
    suspend fun updateFlags(rows: List<CachedRow>)

    /** Messages that left their folder (archived, deleted): out of every list, and out of the reader's. */
    suspend fun remove(ids: Collection<String>)

    /** See [KeptMail.leftFolder]. */
    suspend fun leftFolder(accountId: String, folder: String, seen: Set<String>, from: Long, readAt: Long)

    /** A value kept as JSON (the accounts, the folders of an account), by its key. */
    suspend fun value(key: String): String?

    suspend fun putValue(key: String, accountId: String?, json: String)

    suspend fun message(id: String): CachedMessage?

    /**
     * Keeps an opened message's header (and the body it had, if any); the oldest opened past [MAX_MESSAGES] go. [row]
     * and [sentAt] (epoch ms) let the search and the list without a network show it.
     */
    suspend fun putMessage(id: String, accountId: String, detail: String, row: CachedRow? = null, sentAt: Long = 0)

    /**
     * The body of a message kept; nothing happens for a message not kept. [text] is what the search looks through,
     * [parts] the attachments the body names.
     */
    suspend fun putBody(id: String, body: String, text: String = "", parts: List<MailPart> = emptyList())

    /** The messages kept of a folder, newest first, in these accounts. */
    suspend fun folderRows(accountIds: Collection<String>, folder: String): List<CachedRow>

    /** The kept messages that hold every word of [query] (sender, address, subject, preview, body text), newest first. */
    suspend fun search(query: String, accountId: String?, folder: String?, limit: Int): List<CachedRow>

    /** The kept file of an attachment, in private storage: to be copied before another app sees it. Null: not kept. */
    suspend fun attachment(messageId: String, part: String): File?

    /** An attachment the user downloaded: a copy of [file] is kept when the message is one [KeptMail] keeps. */
    suspend fun adoptAttachment(messageId: String, part: String, file: File)

    /** Forgets everything about the accounts not in [accountIds] (removed on the server). */
    suspend fun keepAccounts(accountIds: Set<String>)

    /**
     * Forgets everything, files included. An erase the process did not live to finish is finished before the next start
     * reads anything.
     */
    suspend fun clear()

    companion object {
        const val MAX_ROWS = 500
        const val MAX_MESSAGES = 200
    }
}
