package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MailBulkMoveToAccountRequest
import io.selfhostr.plimail.core.network.bodyOrThrow

/** Mails per request of a move between accounts: the server copies them one by one (the web sends 5 too). */
internal const val CROSS_MOVE_CHUNK = 5

/** What a move to another account did, mail by mail. */
internal data class CrossMoveOutcome(
    val moved: List<String>,
    /** Not moved, with the server's reason (`source_kept`, `not_verified`: a copy may exist in both accounts). */
    val failed: Map<String, String>,
    /** Not sent, or sent without an answer, after a request failed: the server may or may not have moved them. */
    val stopped: List<String>,
)

/**
 * `mail.bulkMoveToAccount` in small requests, one after the other, stopping at the first that fails: a first
 * request that fails throws, a later one leaves the rest in [CrossMoveOutcome.stopped].
 */
internal suspend fun MailApi.moveToAccount(ids: List<String>, accountId: String, folder: String): CrossMoveOutcome {
    val moved = mutableListOf<String>()
    val failed = linkedMapOf<String, String>()
    ids.chunked(CROSS_MOVE_CHUNK).forEachIndexed { n, chunk ->
        val answer = try {
            bodyOf(chunk, accountId, folder)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (n == 0) throw e
            return CrossMoveOutcome(moved, failed, ids.drop(n * CROSS_MOVE_CHUNK))
        }
        val done = answer.moved.toSet()
        val reasons = answer.failed.associate { it.id to it.reason.value }
        for (id in chunk) if (id in done) moved += id else failed[id] = reasons[id] ?: "unanswered"
    }
    return CrossMoveOutcome(moved, failed, emptyList())
}

private suspend fun MailApi.bodyOf(ids: List<String>, accountId: String, folder: String) =
    mailBulkMoveToAccount(MailBulkMoveToAccountRequest(ids = ids, accountId = accountId, folder = folder)).bodyOrThrow()
