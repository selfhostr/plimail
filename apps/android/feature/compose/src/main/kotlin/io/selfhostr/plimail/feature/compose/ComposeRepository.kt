package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.HeldSendStatus
import io.selfhostr.plimail.api.models.MailSendCancelSend200Response
import io.selfhostr.plimail.api.models.MailSendSend200Response
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftResult
import io.selfhostr.plimail.api.models.SendBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import javax.inject.Inject

/** Where a saved draft is, to replace it on the next save and to delete it once sent (`DraftPointer`). */
data class DraftRef(val uid: Long, val folder: String, val accountId: String)

/** The calls of the composer, on the generated client. */
class ComposeRepository @Inject constructor(
    private val accounts: AccountsApi,
    private val auth: AuthApi,
    private val mail: MailApi,
    private val send: MailSendApi,
    private val addressBooks: AddressBooksApi,
) {
    suspend fun accounts(): List<AccountWithAliases> = accounts.accountsList().bodyOrThrow()

    /**
     * The undo window in seconds: the user's `undoSendDelay` (0, 5, 10 or 30), 0 when `undoSend` is off,
     * 10 when nothing is set (the web default), at most 30 (the server's cap).
     */
    suspend fun undoSeconds(): Int {
        val prefs = auth.authGetPreferences().bodyOrThrow()
        if (prefs.undoSend == false) return 0
        val delay = (prefs.undoSendDelay as? JsonPrimitive)?.let { it.intOrNull ?: it.content.toDoubleOrNull()?.toInt() }
        return (delay ?: DEFAULT_UNDO_SECONDS).coerceIn(0, 30)
    }

    suspend fun message(id: String): MessageDetail = mail.mailGetMessage(id).bodyOrThrow()

    suspend fun body(id: String): MessageBody = mail.mailGetBody(id).bodyOrThrow()

    /** Contacts and collected addresses matching [query] (`addressBooks.suggest`). */
    suspend fun suggest(query: String, limit: Int = 8): List<Recipient> =
        addressBooks.addressBooksSuggest(q = query, limit = limit.toString()).bodyOrThrow().suggestions.map {
            Recipient(it.email, it.name.ifBlank { null })
        }

    suspend fun saveDraft(body: SaveDraftBody): SaveDraftResult = send.mailSendSaveDraft(body).bodyOrThrow()

    suspend fun deleteDraft(ref: DraftRef) {
        send.mailSendDeleteDraft(ref.uid.toString(), ref.accountId, ref.folder).bodyOrThrow()
    }

    suspend fun deleteUpload(id: String) {
        send.mailSendDeleteAttachment(id).bodyOrThrow()
    }

    suspend fun send(body: SendBody): MailSendSend200Response = send.mailSendSend(body).bodyOrThrow()

    suspend fun status(pendingId: String): HeldSendStatus = send.mailSendSendStatus(pendingId).bodyOrThrow()

    suspend fun cancel(pendingId: String): MailSendCancelSend200Response = send.mailSendCancelSend(pendingId).bodyOrThrow()

    companion object {
        const val DEFAULT_UNDO_SECONDS = 10
    }
}
