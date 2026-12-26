package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AiApi
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.AiResult
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.CancelSendResult
import io.selfhostr.plimail.api.models.CreateScheduledBody
import io.selfhostr.plimail.api.models.ScheduledAccepted
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.api.models.HeldSendStatus
import io.selfhostr.plimail.api.models.MailSendGetReplyDraft200Response
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftResult
import io.selfhostr.plimail.api.models.SendBody
import io.selfhostr.plimail.api.models.SendOutcome
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.isReady
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.time.OffsetDateTime
import javax.inject.Inject

/** Where a saved draft is, to replace it on the next save and to delete it once sent (`DraftPointer`). */
@Serializable
data class DraftRef(val uid: Long, val folder: String, val accountId: String) {
    /** Not on the server: the message the phone keeps under this id ([LocalDraftStore]). */
    val keptId: String? get() = accountId.takeIf { uid == 0L && folder == ON_PHONE }

    companion object {
        private const val ON_PHONE = "on-this-phone"

        /** What a held send whose draft could not be saved points at. */
        fun kept(id: String) = DraftRef(0, ON_PHONE, id)
    }
}

/** The calls of the composer, on the generated client. */
class ComposeRepository @Inject constructor(
    private val accounts: AccountsApi,
    private val auth: AuthApi,
    private val mail: MailApi,
    private val send: MailSendApi,
    private val addressBooks: AddressBooksApi,
    private val ai: AiApi,
    private val client: OkHttpClient,
) {
    suspend fun accounts(): List<AccountWithAliases> = accounts.accountsList().bodyOrThrow()

    /**
     * The undo window in seconds: the user's `undoSendDelay` (0, 5, 10 or 30), 0 when `undoSend` is off,
     * 10 when nothing is set (the web default), at most 30 (the server's cap).
     */
    suspend fun undoSeconds(): Int {
        val prefs = auth.authGetPreferences().bodyOrThrow()
        if (prefs.undoSend == false) return 0
        return (prefs.undoSendDelay?.value ?: DEFAULT_UNDO_SECONDS).coerceIn(0, 30)
    }

    /** The reply templates of the preferences (`replyTemplates`), as text; none when unset. */
    suspend fun templates(): List<MailTemplate> =
        auth.authGetPreferences().bodyOrThrow().replyTemplates.orEmpty().map { MailTemplate(it.id, it.name, signatureText(it.html)) }

    /** The original as sanitized HTML with its inline images (`mailSend.getQuote`). */
    suspend fun quote(id: String): io.selfhostr.plimail.api.models.Quote = send.mailSendGetQuote(id).bodyOrThrow()

    suspend fun message(id: String): MessageDetail = mail.mailGetMessage(id).bodyOrThrow()

    suspend fun body(id: String): MessageBody = mail.mailGetBody(id).bodyOrThrow()

    /** Contacts and collected addresses matching [query] (`addressBooks.suggest`). */
    suspend fun suggest(query: String, limit: Int = 8): List<Recipient> =
        addressBooks.addressBooksSuggest(q = query, limit = limit).bodyOrThrow().suggestions.map {
            Recipient(it.email, it.name.ifBlank { null })
        }

    suspend fun saveDraft(body: SaveDraftBody): SaveDraftResult = send.mailSendSaveDraft(body).bodyOrThrow()

    suspend fun deleteDraft(ref: DraftRef) {
        send.mailSendDeleteDraft(ref.uid.toString(), ref.accountId, ref.folder).bodyOrThrow()
    }

    suspend fun deleteUpload(id: String) {
        send.mailSendDeleteAttachment(id).bodyOrThrow()
    }

    /**
     * Sends [body] with [idempotencyKey] (`X-Idempotency-Key`): one key per message, the same on every retry, so a
     * retry after a lost answer gets the first answer instead of a second delivery.
     */
    suspend fun send(body: SendBody, idempotencyKey: String): SendOutcome =
        send.mailSendSend(body, xIdempotencyKey = idempotencyKey).bodyOrThrow()

    /** Schedules [body] (`mailSend.createScheduled`); `body.clientKey` makes a retry harmless. */
    suspend fun schedule(body: CreateScheduledBody): ScheduledAccepted = send.mailSendCreateScheduled(body).bodyOrThrow()

    /** The saved reply draft of message [id] with its body (`getReplyDraft?open=true`); `draft` is null when none. */
    suspend fun replyDraft(id: String): MailSendGetReplyDraft200Response =
        send.mailSendGetReplyDraft(id, `open` = "true").bodyOrThrow()

    /**
     * The saved draft [ref] with its body, found by its uid among the newest messages of its folder (a draft just saved is
     * the newest); null when it is not there any more.
     */
    suspend fun openDraft(ref: DraftRef, identities: List<Identity>): ResumedDraft? {
        val id = draftId(ref) ?: return null
        val message = message(id)
        val body = body(id)
        return resumedDraftOf(message, body, ref, identities)
    }

    /** The message id of the saved draft [ref], null when it is not there: sent, deleted, or replaced by a newer copy. */
    suspend fun draftId(ref: DraftRef): String? {
        val page = mail.mailListMessages(accountId = ref.accountId, folder = ref.folder, limit = DRAFTS_PAGE).bodyOrThrow()
        val rows = when (page) {
            is MessageListResponse.FlatMessageListValue -> page.value.messages
            is MessageListResponse.ThreadedMessageListValue -> return null
        }
        return rows.firstOrNull { it.uid == ref.uid.toString() }?.id
    }

    /**
     * A file of a saved draft as a [PickedFile], read from the server when it is uploaded again: the draft is replaced
     * by the next save, so the composer carries its files as its own uploads, never as parts of the old copy. Without a
     * size: the server gives the one in the mail (base64, a third larger), and an upload announced so never ends.
     */
    fun draftFile(file: DraftFile): PickedFile =
        PickedFile(file.name, file.type, null, source = "$DRAFT_SOURCE${file.messageId}/${file.part}") { draftFile(file.messageId, file.part) }

    /** The bytes of a file of a saved draft; [FileNotFoundException] when it is not there any more. */
    fun draftFile(messageId: String, part: String): InputStream {
        val request = Request.Builder()
            .url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/mail/messages/$messageId/attachments/$part")
            .build()
        val response = client.newCall(request).execute()
        if (!response.isSuccessful) {
            response.close()
            if (response.code == 404) throw FileNotFoundException("draft file $part")
            throw IOException("draft file $part: HTTP ${response.code}")
        }
        return response.body?.byteStream() ?: throw IOException("draft file $part: no body")
    }

    /**
     * Whether the assistant can answer (`ai.getSettings`): turned on, and either the instance's own account is
     * offered (`source` instance, `instance` set only when it is ready) or the user's provider has what it needs
     * (a stored key, an address, a model). Anything else hides "Assistant IA".
     */
    suspend fun aiReady(): Boolean = ai.aiGetSettings().bodyOrThrow().isReady()

    /** One write action of the assistant on [AiRunBody.text] (`ai.run`: fix, improve, shorten), answered whole. */
    suspend fun aiRun(body: AiRunBody): AiResult = ai.aiRun(body).bodyOrThrow()

    /**
     * Whether [copy], handed over after [LocalDraft.at], is in the Sent folder or among the scheduled mails: the same
     * object and the same addresses, since then.
     */
    suspend fun whereabouts(copy: LocalDraft): Whereabouts {
        val accountId = copy.from?.accountId ?: return Whereabouts.Unknown
        val to = copy.to.evenAddresses()
        fun same(subject: String?, addresses: List<Recipient>) = subject.orEmpty().evenSpaces() == copy.subject.evenSpaces() && addresses.evenAddresses() == to
        if (copy.attempt?.kind == SendKind.Schedule) {
            val waiting = send.mailSendListScheduled().bodyOrThrow().messages.any { m ->
                m.accountId == accountId && m.status == ScheduledSendStatus.SCHEDULED && same(m.summary?.subject, m.summary?.to.orEmpty().flatMap(::parseRecipients))
            }
            if (waiting) return Whereabouts.Scheduled
        }
        // The folder chosen for the account, else the server's own.
        val chosen = accounts().firstOrNull { it.id == accountId }?.folderMappings?.get("sent") as? JsonPrimitive
        val folder = chosen?.takeIf { it.isString }?.content?.ifBlank { null }
            ?: mail.mailListFolders(accountId).bodyOrThrow().firstOrNull { it.specialUse.equals("\\Sent", ignoreCase = true) }?.path
            ?: return Whereabouts.Unknown
        val page = mail.mailListMessages(accountId = accountId, folder = folder, limit = SENT_PAGE).bodyOrThrow()
        val rows = (page as? MessageListResponse.FlatMessageListValue)?.value?.messages.orEmpty()
        val since = copy.at - CLOCKS_APART_MS
        return if (rows.any { row ->
                val date = row.date?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }
                date != null && date >= since && same(row.subject, row.toAddresses.orEmpty().map { Recipient(it.email) })
            }
        ) Whereabouts.Sent else Whereabouts.Unknown
    }

    suspend fun status(pendingId: String): HeldSendStatus = send.mailSendSendStatus(pendingId).bodyOrThrow()

    suspend fun cancel(pendingId: String): CancelSendResult = send.mailSendCancelSend(pendingId).bodyOrThrow()

    companion object {
        private const val DRAFTS_PAGE = 100
        private const val SENT_PAGE = 50

        /** What may separate the server's clock from this phone's. */
        private const val CLOCKS_APART_MS = 60_000L

        /** The [PickedFile.source] of a file of a saved draft: `draft:<message>/<part>`. */
        const val DRAFT_SOURCE = "draft:"

        const val DEFAULT_UNDO_SECONDS = 10
    }
}
