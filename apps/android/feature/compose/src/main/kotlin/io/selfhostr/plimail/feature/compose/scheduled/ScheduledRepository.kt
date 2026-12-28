package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.models.EditHold
import io.selfhostr.plimail.api.models.MailSendHoldScheduledRequest
import io.selfhostr.plimail.api.models.MailSendReleaseScheduledRequest
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequest
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt
import io.selfhostr.plimail.api.models.MailSendSendScheduledNowRequest
import io.selfhostr.plimail.api.models.MailSendUndoScheduledSendNowRequest
import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftResult
import io.selfhostr.plimail.api.models.ScheduledDetail
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.api.models.SendNowAnswer
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.isServerFile
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.io.InputStream
import java.time.Instant
import java.time.ZoneId
import javax.inject.Inject

/** The calls of the scheduled mails (specs/api/mail-send.md, `mailSend.listScheduled` and after), on the generated client. */
class ScheduledRepository @Inject constructor(
    private val send: MailSendApi,
    private val accounts: AccountsApi,
    private val client: OkHttpClient,
) {
    suspend fun list(): List<ScheduledMessage> = send.mailSendListScheduled().bodyOrThrow().messages

    /** The address of each account, by its id. */
    suspend fun addresses(): Map<String, String> = accounts.accountsList().bodyOrThrow().associate { it.id to it.emailAddress }

    suspend fun reschedule(id: String, at: Instant, zone: ZoneId, confirm: Boolean) {
        val sendAt = MailSendRescheduleScheduledRequestSendAt.StringValue(at.toString())
        send.mailSendRescheduleScheduled(id, MailSendRescheduleScheduledRequest(sendAt, zone.id, confirm.takeIf { it })).bodyOrThrow()
    }

    suspend fun sendNow(id: String, confirm: Boolean): SendNowAnswer =
        send.mailSendSendScheduledNow(id, MailSendSendScheduledNowRequest(confirm = confirm.takeIf { it })).bodyOrThrow()

    suspend fun undoSendNow(id: String, token: String) {
        send.mailSendUndoScheduledSendNow(id, MailSendUndoScheduledSendNowRequest(token)).bodyOrThrow()
    }

    suspend fun cancel(id: String) {
        send.mailSendCancelScheduled(id).bodyOrThrow()
    }

    suspend fun restore(id: String) {
        send.mailSendRestoreScheduled(id).bodyOrThrow()
    }

    /** From here until [release] or 30 minutes, the server does not send it. */
    suspend fun hold(id: String): EditHold = send.mailSendHoldScheduled(id, MailSendHoldScheduledRequest()).bodyOrThrow()

    /** Again, with the hold this phone had. */
    suspend fun renew(id: String, token: String): EditHold = send.mailSendHoldScheduled(id, MailSendHoldScheduledRequest(editToken = token)).bodyOrThrow()

    /** Again, when the answer that gave the hold was never read. */
    suspend fun takeOver(id: String): EditHold = send.mailSendHoldScheduled(id, MailSendHoldScheduledRequest(takeover = true)).bodyOrThrow()

    /** Given back paused: it does not leave by itself. */
    suspend fun release(id: String, token: String) {
        send.mailSendReleaseScheduled(id, MailSendReleaseScheduledRequest(editToken = token, keepPaused = true)).bodyOrThrow()
    }

    suspend fun detail(id: String): ScheduledDetail = send.mailSendGetScheduled(id).bodyOrThrow()

    suspend fun saveDraft(body: SaveDraftBody): SaveDraftResult = send.mailSendSaveDraft(body).bodyOrThrow()

    /** The bytes of a file of the message, read as they come. */
    fun file(id: String, index: Int): InputStream {
        val request = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/mail/scheduled/$id/attachments/$index").build()
        val response = client.newCall(request).execute()
        if (!response.isServerFile) {
            response.close()
            throw IOException("scheduled file $index: HTTP ${response.code}")
        }
        return response.body?.byteStream() ?: throw IOException("scheduled file $index: no body")
    }
}
