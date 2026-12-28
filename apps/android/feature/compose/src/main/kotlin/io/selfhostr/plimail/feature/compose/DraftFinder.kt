package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.api.models.MessageListItem
import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import java.time.OffsetDateTime
import javax.inject.Inject

/**
 * What a draft whose save had no answer looks like. The save has no key: the server may hold it, and saving again without
 * looking would leave one more copy at each lost answer.
 */
@Serializable
data class DraftTrace(
    val accountId: String,
    /** When it was handed over (epoch ms). */
    val at: Long,
    val subject: String,
    val to: List<String>,
    /** The letters its text begins with ([lettersOf]): the marks of the formatting differ once saved. */
    val letters: String = "",
    /** The copy it was to replace, which is not it. */
    val replaces: DraftRef? = null,
    /** The server answered that it failed: it is not storing it any more, though it may have. */
    val over: Boolean = false,
)

/** Finds a saved draft, or a sent mail, by what is known of it. */
class DraftFinder @Inject constructor(private val mail: MailApi, private val accounts: AccountsApi) {
    /** The saved copy [trace] speaks of, null when the server has none. */
    suspend fun find(trace: DraftTrace): DraftRef? {
        val folder = folder(trace.accountId, "drafts", "\\Drafts") ?: return null
        return rows(trace.accountId, folder, DRAFTS_PAGE).firstOrNull { row ->
            val uid = row.uid.toLongOrNull()
            uid != null && !(uid == trace.replaces?.uid && folder == trace.replaces.folder) && row.since(trace.at) &&
                row.subject.orEmpty().evenSpaces() == trace.subject.evenSpaces() &&
                row.toAddresses.orEmpty().map { it.email.trim().lowercase() }.containsAll(trace.to.map { it.trim().lowercase() }) &&
                (trace.letters.isEmpty() || textOf(row.id).startsWith(trace.letters))
        }?.let { DraftRef(it.uid.toLong(), folder, trace.accountId) }
    }

    private suspend fun textOf(id: String): String = mail.mailGetBody(id).bodyOrThrow().let { lettersOf(it.text ?: it.html?.let(::signatureText).orEmpty(), Int.MAX_VALUE) }

    /** The newest mails of the Sent folder of [accountId]. */
    suspend fun sent(accountId: String): List<MessageListItem> = folder(accountId, "sent", "\\Sent")?.let { rows(accountId, it, SENT_PAGE) }.orEmpty()

    /** The folder chosen for the account, else the server's own. */
    private suspend fun folder(accountId: String, role: String, use: String): String? {
        val chosen = accounts.accountsList().bodyOrThrow().firstOrNull { it.id == accountId }?.folderMappings?.get(role) as? JsonPrimitive
        return chosen?.takeIf { it.isString }?.content?.ifBlank { null }
            ?: mail.mailListFolders(accountId).bodyOrThrow().firstOrNull { f: MailFolder -> f.specialUse.equals(use, ignoreCase = true) }?.path
    }

    private suspend fun rows(accountId: String, folder: String, limit: Int): List<MessageListItem> =
        (mail.mailListMessages(accountId = accountId, folder = folder, limit = limit).bodyOrThrow() as? MessageListResponse.FlatMessageListValue)?.value?.messages.orEmpty()

    companion object {
        private const val DRAFTS_PAGE = 100
        private const val SENT_PAGE = 50
    }
}

/** What may separate the server's clock from this phone's. */
private const val CLOCKS_APART_MS = 60_000L

internal fun MessageListItem.since(at: Long): Boolean {
    val date = date?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }
    return date != null && date >= at - CLOCKS_APART_MS
}

internal fun lettersOf(text: String, limit: Int = 300): String = text.asSequence().filter(Char::isLetterOrDigit).take(limit).joinToString("")
