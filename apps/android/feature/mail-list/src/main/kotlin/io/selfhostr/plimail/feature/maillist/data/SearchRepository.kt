package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.endpoints.SearchApi
import io.selfhostr.plimail.api.models.SearchResult
import io.selfhostr.plimail.core.network.bodyOrThrow
import javax.inject.Inject

/**
 * The server's search (`search.messages`, iOS `PlimailClient.search`): every account, one account (every folder of
 * it), or one folder. Newest first, [PAGE_SIZE] at most.
 */
class SearchRepository @Inject constructor(private val search: SearchApi) {
    suspend fun messages(query: String, accountId: String? = null, folder: String? = null): List<MailRow> =
        search.searchMessages(q = query, accountId = accountId, folder = folder, limit = PAGE_SIZE).bodyOrThrow()
            .messages.map { it.toRow() }

    companion object {
        const val PAGE_SIZE = 50
    }
}

internal fun SearchResult.toRow() = MailRow(
    id = id, folder = folder, accountId = accountId, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments, labels = labels.orEmpty(), to = toAddresses, senderVerified = senderVerified,
)
