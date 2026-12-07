package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.endpoints.SearchApi
import io.selfhostr.plimail.api.models.SearchResult
import io.selfhostr.plimail.core.network.bodyOrThrow
import javax.inject.Inject

/** A page of `search.messages`: the rows, and whether the server may have more. */
data class SearchPage(val rows: List<MailRow>, val more: Boolean)

/** Searches the mail of every account of the user (`search.messages`), served from the server's index. */
class SearchRepository @Inject constructor(private val search: SearchApi) {
    suspend fun messages(query: String, offset: Int = 0): SearchPage {
        val res = search.searchMessages(q = query, limit = PAGE_SIZE, offset = offset).bodyOrThrow()
        return SearchPage(res.messages.map { it.toRow() }, more = res.messages.size >= PAGE_SIZE)
    }

    companion object {
        const val PAGE_SIZE = 30
    }
}

private fun SearchResult.toRow() = MailRow(
    id = id, folder = folder, accountId = accountId, accountColor = accountColor, subject = subject,
    fromName = fromName, fromEmail = fromEmail, date = date, snippet = snippet, isRead = isRead,
    isStarred = isStarred, hasAttachments = hasAttachments,
)
