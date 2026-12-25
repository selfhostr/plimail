package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.AttachmentUpload
import io.selfhostr.plimail.api.models.CreateScheduledBody
import io.selfhostr.plimail.api.models.AiAction
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.CancelSendResult
import io.selfhostr.plimail.api.models.DraftPointer
import io.selfhostr.plimail.api.models.ForwardedAttachment
import io.selfhostr.plimail.api.models.MailSendGetReplyDraft200ResponseDraftUidValidity
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt
import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftBodyTo
import io.selfhostr.plimail.api.models.SendBody
import io.selfhostr.plimail.api.models.SendOutcome
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.ui.share.ShareStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.FileNotFoundException
import java.io.IOException
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.inject.Inject

/** The delays of the composer; tests shorten nothing, they drive the virtual clock. */
class ComposeTimings(
    val autosaveMs: Long,
    val suggestMs: Long,
    val pollMs: Long,
    val pollForMs: Long,
    val now: () -> LocalTime,
) {
    @Inject
    constructor() : this(autosaveMs = 3_000, suggestMs = 200, pollMs = 2_000, pollForMs = POLL_FOR_MS, now = { LocalTime.now() })
}

@HiltViewModel
class ComposeViewModel @Inject constructor(
    private val repo: ComposeRepository,
    private val uploader: AttachmentUploader,
    private val timings: ComposeTimings,
    private val recipients: RecipientCache,
    private val shares: ShareStore? = null,
    /** Takes over a held send when this screen goes while the server still has not answered. */
    private val watcher: SendWatcher? = null,
) : ViewModel() {
    private val _state = MutableStateFlow(ComposeUiState())
    val state: StateFlow<ComposeUiState> = _state.asStateFlow()

    private var mode = ComposeMode.New
    private var sourceId: String? = null

    /** The saved draft this composer was asked to open (a failed send brought back). */
    private var reopened: DraftRef? = null
    private var reopenedOptions = ReopenOptions()

    /** Text the composer opens with (the assistant's reply), put in the body. */
    private var initialText: String? = null

    /** The addresses and subject of a `mailto:` link the composer opened for (a new message only). */
    private var link: MailtoLink? = null

    /** The files another app shared for this message, until the composer is ready for them. */
    private var sharedFiles: List<PickedFile> = emptyList()

    /** How many shared files wait for the network between two tries. */
    private val cutUploads = MutableStateFlow(0)
    private var started = false
    private var undoSeconds = ComposeRepository.DEFAULT_UNDO_SECONDS
    private var noSubjectConfirmed = false

    private var loadJob: Job? = null
    private var autosaveJob: Job? = null
    private var suggestJob: Job? = null
    private var heldJob: Job? = null

    /** The held send of this screen, and when its outcome began to be asked for (`System.nanoTime`). */
    private var heldId: String? = null

    /** Something changed since the last save of the draft. */
    private var dirty = false
    private var watchedAt = 0L
    private val uploads = mutableMapOf<String, Job>()
    private val saveLock = Mutex()
    private val keys = AtomicInteger()
    private var aiJob: Job? = null

    /**
     * The `X-Idempotency-Key` of this message: drawn once, sent with every attempt. The server frees it when a send
     * fails or is undone, so a retry sends again; after a lost answer, the retry gets the first answer back.
     */
    private val sendKey: String = UUID.randomUUID().toString()

    /** The `clientKey` of a scheduled send: one per message, the same on every retry. */
    private val scheduleKey: String = UUID.randomUUID().toString()

    /** Opens the composer once for its destination; later calls (recomposition, rotation) do nothing. */
    fun start(mode: ComposeMode, sourceId: String?, initialText: String? = null, link: MailtoLink? = null, sharedId: String? = null, draft: DraftRef? = null, options: ReopenOptions = ReopenOptions()) {
        if (started) return
        this.reopened = draft
        this.reopenedOptions = options
        started = true
        this.link = link.takeIf { mode == ComposeMode.New }
        this.initialText = initialText?.takeIf { it.isNotBlank() }
        this.mode = mode
        this.sourceId = sourceId?.takeIf { mode != ComposeMode.New }
        if (mode == ComposeMode.New && sharedId != null) takeShared(sharedId)
        _state.update { it.copy(mode = mode) }
        load()
        checkAi()
        loadTemplates()
    }

    /** The shared item's subject and text, as a link's; its files are uploaded once the composer is ready. */
    private fun takeShared(id: String) {
        val store = shares ?: return
        val item = store.item(id) ?: return
        link = MailtoLink(subject = item.subject)
        initialText = item.text.takeIf { it.isNotBlank() }
        sharedFiles = item.files.map { f -> PickedFile(f.name, f.type, f.size) { store.file(id, f.key).inputStream() } }
        // Sent, scheduled, saved or discarded: the copies go. The system taking the screen away is none of these, and the
        // composer then opens again with its files.
        viewModelScope.launch {
            _state.first { it.closed }
            store.delete(id)
        }
    }

    fun retry() = load()

    private fun load() {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, loadError = null) }
            try {
                val identities = identitiesOf(repo.accounts())
                undoSeconds = try {
                    repo.undoSeconds()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    ComposeRepository.DEFAULT_UNDO_SECONDS
                }
                val back = reopened
                if (back != null) {
                    val saved = repo.openDraft(back, identities) ?: throw IOException("The draft is not there")
                    return@launch resume(saved.copy(highPriority = reopenedOptions.highPriority, readReceipt = reopenedOptions.readReceipt), identities, emptyList())
                }
                val id = sourceId
                val start = if (id != null) {
                    val message = repo.message(id)
                    val body = try {
                        repo.body(id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null // The snippet is quoted instead.
                    }
                    withServerQuote(startingDraft(mode, message, body, identities.map { it.email.lowercase() }.toSet(), identities), id)
                } else {
                    link?.let { StartingDraft(to = it.to.asRecipients(), cc = it.cc.asRecipients(), subject = it.subject) } ?: StartingDraft()
                }
                val resumed = if (id != null && (mode == ComposeMode.Reply || mode == ComposeMode.ReplyAll)) resumeOf(id, identities) else null
                if (resumed != null) return@launch resume(resumed, identities, start.replyElsewhere)
                val from = identities.firstOrNull { it.key == start.fromKey } ?: identities.firstOrNull()
                _state.update {
                    it.copy(
                        loading = false,
                        identities = identities,
                        from = from,
                        to = start.to,
                        cc = start.cc,
                        bcc = link?.bcc?.asRecipients().orEmpty(),
                        showCcBcc = start.cc.isNotEmpty() || link?.bcc.orEmpty().isNotEmpty(),
                        subject = start.subject,
                        body = initialText?.let { text -> TextFieldValue(text, TextRange(text.length)) } ?: it.body,
                        quote = start.quote,
                        replyElsewhere = start.replyElsewhere,
                        attachments = start.forwarded.map { f -> ComposeAttachment.Forwarded("f${keys.incrementAndGet()}", f) },
                        error = if (identities.isEmpty()) ComposeError.NoAccount else null,
                    )
                }
                // Only once: a second load never adds them again.
                val shared = sharedFiles
                sharedFiles = emptyList()
                addFiles(shared, keep = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, loadError = if (e is IOException) ComposeError.Network else ComposeError.LoadFailed) }
            }
        }
    }

    /**
     * The original as HTML with its inline images, from `mailSend.getQuote`: the images leave as forwarded parts (with
     * their `contentId`, no chip), and the files of a forward stay the chips of [start]. A failed call keeps the text quote.
     */
    private suspend fun withServerQuote(start: StartingDraft, id: String): StartingDraft {
        val plain = start.quote ?: return start
        val q = try {
            repo.quote(id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return start
        }
        val html = q.html?.takeIf { it.isNotBlank() } ?: return start
        val inline = q.inline.map { ForwardedFile(id, it.part, it.contentId, it.propertySize.toLong(), it.contentId) }
        val shown = inline.map { it.part }.toSet()
        return start.copy(
            quote = quoteWithOriginal(plain, html, forward = mode == ComposeMode.Forward),
            forwarded = start.forwarded.filter { it.part !in shown } + inline,
        )
    }

    private fun loadTemplates() {
        viewModelScope.launch {
            val found = try {
                repo.templates()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyList() // "Aucun modèle": nothing is lost by a failed read.
            }
            _state.update { it.copy(templates = found) }
        }
    }

    /** "Modèles": the template's text goes into the message at the cursor. */
    fun insertTemplate(template: MailTemplate) {
        if (template.text.isNotBlank()) edit { it.copy(body = RichText.insert(it.body, template.text)) }
    }

    /** The reply draft saved earlier for message [id], or null (none, or the lookup failed: a fresh reply then). */
    private suspend fun resumeOf(id: String, identities: List<Identity>): ResumedDraft? = try {
        resumedDraft(repo.replyDraft(id), identities)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** Opens the saved reply draft as it was; its files are uploaded again (the next save replaces the old copy). */
    private fun resume(d: ResumedDraft, identities: List<Identity>, replyElsewhere: List<String>) {
        val from = identities.firstOrNull { it.key == d.fromKey } ?: identities.firstOrNull()
        _state.update {
            it.copy(
                loading = false,
                identities = identities,
                from = from,
                to = d.to,
                cc = d.cc,
                bcc = d.bcc,
                showCcBcc = d.cc.isNotEmpty() || d.bcc.isNotEmpty(),
                subject = d.subject,
                // A reply written by the assistant goes under what was already typed, never over it.
                body = TextFieldValue(initialText?.let { text -> d.body.trimEnd().let { if (it.isEmpty()) text else "$it\n\n$text" } } ?: d.body),
                // Only the reply headers: the quote is already in the text.
                quote = Quote(text = "", html = "", inReplyTo = d.inReplyTo, references = d.references),
                signatureInText = true,
                highPriority = d.highPriority,
                readReceipt = d.readReceipt,
                draft = d.ref,
                replyElsewhere = replyElsewhere,
                error = if (identities.isEmpty()) ComposeError.NoAccount else null,
            )
        }
        if (d.files.isNotEmpty()) addFiles(d.files.map(repo::draftFile))
    }

    private fun checkAi() {
        viewModelScope.launch {
            val ready = try {
                repo.aiReady()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false // No assistant, or the route is not there: the button stays hidden.
            }
            _state.update { it.copy(aiReady = ready) }
        }
    }

    // ---- Editing ----------------------------------------------------------------------------------------

    fun onFrom(identity: Identity) = edit { it.copy(from = identity) }

    fun onSubject(value: String) = edit { it.copy(subject = value.replace("\n", " ")) }

    fun onBody(value: TextFieldValue) {
        if (value.text == _state.value.body.text) _state.update { it.copy(body = value) } else edit { it.copy(body = value) }
    }

    fun toggleRich() = _state.update { it.copy(rich = !it.rich) }

    fun bold() = edit { it.copy(body = RichText.wrap(it.body, "**"), rich = true) }

    fun italic() = edit { it.copy(body = RichText.wrap(it.body, "_"), rich = true) }

    fun list() = edit { it.copy(body = RichText.toggleList(it.body), rich = true) }



    fun toggleSignature() = edit { it.copy(signatureRemoved = !it.signatureRemoved) }

    fun toggleHighPriority() = edit { it.copy(highPriority = !it.highPriority) }

    fun toggleReadReceipt() = edit { it.copy(readReceipt = !it.readReceipt) }

    fun showCcBcc() = _state.update { it.copy(showCcBcc = true) }

    fun dismissError() = _state.update { it.copy(error = null) }

    fun dismissDialog() = _state.update { it.copy(dialog = null) }

    /** A change by the user: marks the message edited and starts the autosave countdown. */
    private fun edit(change: (ComposeUiState) -> ComposeUiState) {
        if (!_state.value.editable) return
        dirty = true
        _state.update { change(it).copy(edited = true) }
        scheduleAutosave()
    }

    // ---- Recipients ---------------------------------------------------------------------------------------

    fun onFocus(field: RecipientField?) {
        val previous = _state.value.activeField
        if (previous != null && previous != field) commitInput(previous)
        _state.update { it.copy(activeField = field, suggestions = if (field == previous) it.suggestions else emptyList()) }
    }

    /** Typing in a recipient field: a comma, a semicolon or a space after an address makes it a chip. */
    fun onRecipientInput(field: RecipientField, text: String) {
        if (!_state.value.editable) return
        val cut = text.indexOfLast { it == ',' || it == ';' || it == '\n' }
        val endsWithSpace = text.endsWith(' ') && isValidEmail(text.trim())
        val (done, rest) = when {
            cut >= 0 -> text.substring(0, cut) to text.substring(cut + 1).trimStart()
            endsWithSpace -> text to ""
            else -> "" to text
        }
        edit { s ->
            val added = parseRecipients(done)
            s.withRecipients(field, addRecipients(s.recipients(field), added)).copy(inputs = s.inputs + (field to rest), activeField = field)
        }
        suggest(field, rest)
    }

    /** The text left in a field becomes chips (on Next, on leaving the field, before sending). */
    fun commitInput(field: RecipientField) {
        val text = _state.value.input(field)
        if (text.isBlank()) return
        edit { s ->
            s.withRecipients(field, addRecipients(s.recipients(field), parseRecipients(text))).copy(inputs = s.inputs - field, suggestions = emptyList())
        }
    }

    fun pickSuggestion(field: RecipientField, recipient: Recipient) {
        suggestJob?.cancel()
        edit { s -> s.withRecipients(field, addRecipients(s.recipients(field), listOf(recipient))).copy(inputs = s.inputs - field, suggestions = emptyList()) }
    }

    fun removeRecipient(field: RecipientField, recipient: Recipient) = edit { s ->
        s.withRecipients(field, s.recipients(field).filterNot { it.email.equals(recipient.email, ignoreCase = true) })
    }

    private fun suggest(field: RecipientField, query: String) {
        suggestJob?.cancel()
        val q = query.trim()
        if (q.isEmpty()) {
            _state.update { it.copy(suggestions = emptyList()) }
            return
        }
        suggestJob = viewModelScope.launch {
            delay(timings.suggestMs)
            fun show(found: List<Recipient>) = _state.update { s ->
                if (s.activeField != field || s.input(field).trim() != q) return@update s
                val taken = (s.to + s.cc + s.bcc).map { it.email.lowercase() }.toSet()
                s.copy(suggestions = found.filter { it.email.lowercase() !in taken })
            }
            // The addresses kept on the phone at once (offline too), then the server's in front of them.
            val local = recipients.matches(q)
            if (local.isNotEmpty()) show(local)
            val server = try {
                repo.suggest(q).also { recipients.remember(it.reversed()) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyList() // Suggestions are a help: typing the address still works.
            }
            show(mergedSuggestions(server, local))
        }
    }

    private fun ComposeUiState.withRecipients(field: RecipientField, list: List<Recipient>) = when (field) {
        RecipientField.To -> copy(to = list)
        RecipientField.Cc -> copy(cc = list)
        RecipientField.Bcc -> copy(bcc = list)
    }

    // ---- Attachments --------------------------------------------------------------------------------------

    fun addFiles(files: List<PickedFile>) = addFiles(files, keep = false)

    /** [keep]: without network the upload is tried until it works or the file is removed (a shared file cannot be picked again). */
    private fun addFiles(files: List<PickedFile>, keep: Boolean) {
        if (!_state.value.editable) return
        for (file in files) {
            val size = file.size
            if (size != null && _state.value.attachedBytes + size > MAX_ATTACHMENT_BYTES) {
                _state.update { it.copy(error = ComposeError.TooLarge(file.name)) }
                continue
            }
            val key = "u${keys.incrementAndGet()}"
            val item = ComposeAttachment.Upload(key, file.name, size, progress = if (size != null && size > 0) 0f else null)
            dirty = true
            _state.update { it.copy(attachments = it.attachments + item, edited = true) }
            uploads[key] = viewModelScope.launch { upload(key, file, keep) }
        }
    }

    private suspend fun upload(key: String, file: PickedFile, keep: Boolean) {
        try {
            val done = uploadTrying(key, file, keep)
            updateUpload(key) { it.copy(serverId = done.id, progress = 1f, size = done.propertySize.toLong()) }
            scheduleAutosave()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val error = when {
                e is ApiException && e.payload?.code == "attachment_storage_full" -> ComposeError.StorageFull
                e is ApiException && e.status == 413 -> ComposeError.TooLarge(file.name)
                e is ApiException && e.status == 429 -> ComposeError.RateLimited
                else -> ComposeError.UploadFailed(file.name)
            }
            _state.update { s -> s.copy(attachments = s.attachments.filterNot { it.key == key }, error = error) }
        } finally {
            uploads.remove(key)
        }
    }

    private suspend fun uploadTrying(key: String, file: PickedFile, keep: Boolean): AttachmentUpload {
        while (true) {
            try {
                var shown = -1
                return uploader.upload(file) progress@{ sent, total ->
                    if (total == null || total <= 0) return@progress
                    val pct = (sent * 100 / total).toInt()
                    if (pct == shown) return@progress
                    shown = pct
                    updateUpload(key) { it.copy(progress = (sent.toFloat() / total).coerceIn(0f, 1f)) }
                }
            } catch (e: IOException) {
                // The copy itself is gone (a day has passed): no use.
                if (!keep || e is FileNotFoundException) throw e
                cutUploads.update { it + 1 }
                try {
                    delay(UPLOAD_RETRY_MS)
                } finally {
                    cutUploads.update { it - 1 }
                }
            }
        }
    }

    private fun updateUpload(key: String, change: (ComposeAttachment.Upload) -> ComposeAttachment.Upload) = _state.update { s ->
        s.copy(attachments = s.attachments.map { if (it.key == key && it is ComposeAttachment.Upload) change(it) else it })
    }

    /** Removes a file: an upload in progress is stopped, an uploaded one is deleted on the server. */
    fun removeAttachment(key: String) {
        val item = _state.value.attachments.firstOrNull { it.key == key } ?: return
        uploads.remove(key)?.cancel()
        val serverId = (item as? ComposeAttachment.Upload)?.serverId
        if (serverId != null) viewModelScope.launch { quietly { repo.deleteUpload(serverId) } }
        edit { s -> s.copy(attachments = s.attachments.filterNot { it.key == key }) }
    }

    // ---- Drafts -------------------------------------------------------------------------------------------

    private fun scheduleAutosave() {
        autosaveJob?.cancel()
        val s = _state.value
        if (!s.edited || !s.editable || !s.hasContent()) return
        autosaveJob = viewModelScope.launch {
            delay(timings.autosaveMs)
            saveDraft()
        }
    }

    private fun ComposeUiState.hasContent() =
        to.isNotEmpty() || cc.isNotEmpty() || bcc.isNotEmpty() || subject.isNotBlank() || body.text.isNotBlank() || attachments.isNotEmpty()

    /** Saves the message as a draft, replacing the previous copy. False when it failed. */
    private suspend fun saveDraft(): Boolean = saveLock.withLock {
        val s = _state.value
        val from = s.from ?: return@withLock false
        // Files still uploading have no id yet: the next autosave (when they are done) takes them.
        if (s.uploading) return@withLock true
        _state.update { it.copy(draftStatus = DraftStatus.Saving) }
        dirty = false
        try {
            val ref = s.draft
            val result = repo.saveDraft(
                SaveDraftBody(
                    accountId = from.accountId,
                    aliasId = from.aliasId,
                    to = SaveDraftBodyTo.ListStringValue(s.allRecipients(RecipientField.To).map { it.email }),
                    cc = s.allRecipients(RecipientField.Cc).map { it.email },
                    bcc = s.allRecipients(RecipientField.Bcc).map { it.email },
                    subject = s.subject,
                    body = s.bodyContent(),
                    bodyIsHtml = s.rich,
                    quotedBody = s.quote?.text?.ifEmpty { null },
                    quotedBodyHtml = s.quote?.html?.ifEmpty { null },
                    editedSignature = if (s.signatureRemoved || s.signatureInText) "" else null,
                    inReplyTo = s.quote?.inReplyTo,
                    references = s.quote?.references,
                    priority = if (s.highPriority) SaveDraftBody.Priority.HIGH else null,
                    readReceipt = if (s.readReceipt) true else null,
                    existingUid = ref?.let { MailSendRescheduleScheduledRequestSendAt.BigDecimalValue(BigDecimal(it.uid)) },
                    existingFolder = ref?.folder,
                    existingAccountId = ref?.accountId,
                    uploadedAttachments = s.uploadIds().ifEmpty { null },
                    forwardedAttachments = s.forwardedParts().ifEmpty { null },
                ),
            )
            val uid = result.uid?.toLong()
            val saved = if (uid != null) DraftRef(uid, result.folder, from.accountId) else null
            val at = timings.now().format(HHMM)
            _state.update { it.copy(draft = saved ?: it.draft, draftStatus = DraftStatus.Saved(at)) }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            dirty = true
            if (e.isDraftEncrypted()) {
                // Never tried again, and not a lost draft: the encrypted copy stays as it is; the next save is a new copy.
                _state.update { it.copy(draftStatus = DraftStatus.Failed, draft = null, error = ComposeError.DraftEncrypted) }
            } else {
                _state.update { it.copy(draftStatus = DraftStatus.Failed) }
            }
            false
        }
    }

    /** "Annuler": closes at once when nothing was written, else asks whether to keep the draft. */
    fun cancel() {
        val s = _state.value
        if (s.loading || s.loadError != null || s.pristine || s.phase == SendPhase.Unknown) {
            close()
        } else if (s.phase == SendPhase.Delivering && s.waiting >= 2 && s.draft != null) {
            // Said to the person: the send goes on without this screen.
            close()
        } else if (s.phase == SendPhase.Editing) {
            _state.update { it.copy(dialog = ComposeDialog.Discard) }
        }
    }

    /** Keeps the draft and leaves. */
    fun saveAndClose() {
        _state.update { it.copy(dialog = null) }
        autosaveJob?.cancel()
        viewModelScope.launch {
            if (!_state.value.hasContent()) return@launch close()
            // A shared file waiting for the network would keep the screen here for as long: said at once instead.
            val done = coroutineScope {
                val all = async { uploads.values.toList().forEach { it.join() }; true }
                val cut = async { cutUploads.first { it > 0 }; false }
                select { all.onAwait { it }; cut.onAwait { it } }.also { all.cancel(); cut.cancel() }
            }
            if (done && saveDraft()) close() else _state.update { it.copy(error = if (it.error == ComposeError.DraftEncrypted) it.error else ComposeError.SaveFailed) }
        }
    }

    /** Deletes the draft and the uploaded files, then leaves. */
    fun discard() {
        _state.update { it.copy(dialog = null) }
        autosaveJob?.cancel()
        uploads.values.toList().forEach { it.cancel() }
        viewModelScope.launch {
            saveLock.withLock {
                val s = _state.value
                s.uploadIds().forEach { id -> quietly { repo.deleteUpload(id) } }
                val ref = s.draft
                if (ref != null) {
                    try {
                        repo.deleteDraft(ref)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        // An encrypted draft is never deleted from here, and not asked again.
                        if (e.isDraftEncrypted()) _state.update { it.copy(error = ComposeError.DraftEncrypted, draft = null) }
                        else _state.update { it.copy(error = ComposeError.DeleteFailed, draft = ref) }
                        return@launch
                    }
                }
            }
            close()
        }
    }

    private fun close() = _state.update { it.copy(closed = true, dialog = null) }

    // ---- Sending ------------------------------------------------------------------------------------------

    /** Why the message cannot go yet (no sender, no recipient, a bad address, files still uploading), else null. */
    private fun notReady(): ComposeError? {
        RecipientField.entries.forEach(::commitInput)
        val s = _state.value
        return when {
            s.from == null -> ComposeError.NoAccount
            s.to.isEmpty() && s.cc.isEmpty() && s.bcc.isEmpty() -> ComposeError.NoRecipient
            else -> (s.to + s.cc + s.bcc).firstOrNull { !it.valid }?.let { ComposeError.BadRecipient(it.email) }
                ?: if (s.uploading) ComposeError.WaitFiles else null
        }
    }

    fun send() {
        if (!_state.value.editable) return
        val error = notReady()
        if (error != null) {
            _state.update { it.copy(error = error) }
            return
        }
        if (_state.value.subject.isBlank() && !noSubjectConfirmed) {
            _state.update { it.copy(dialog = ComposeDialog.NoSubject) }
            return
        }
        deliver()
    }

    /** "Envoyer" in the no-subject question. */
    fun confirmSend() {
        noSubjectConfirmed = true
        _state.update { it.copy(dialog = null) }
        send()
    }

    /** "Envoyer plus tard" in the options: asks for the time (`ComposeDialog.Schedule`). */
    fun openSchedule() {
        if (!_state.value.editable) return
        _state.update { it.copy(dialog = ComposeDialog.Schedule) }
    }

    /**
     * Hands the message to the server for [at] (`mailSend.createScheduled`, same key on a retry so a lost answer
     * does not schedule it twice). The server deletes the draft once it is sent. The screen shows the time for a
     * moment, then closes.
     */
    fun schedule(at: Instant, zone: ZoneId) {
        _state.update { it.copy(dialog = null) }
        if (!_state.value.editable) return
        val error = notReady()
        if (error != null) {
            _state.update { it.copy(error = error) }
            return
        }
        autosaveJob?.cancel()
        _state.update { it.copy(phase = SendPhase.Sending, error = null, suggestions = emptyList()) }
        viewModelScope.launch {
            try {
                val s = saveLock.withLock { _state.value }
                repo.schedule(s.scheduledBody(at, zone, scheduleKey))
                recipients.remember(s.to + s.cc + s.bcc)
                _state.update { it.copy(phase = SendPhase.Scheduled(at)) }
                delay(SCHEDULED_SHOWN_MS)
                _state.update { it.copy(closed = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(phase = SendPhase.Editing, error = e.toScheduleError()) }
            }
        }
    }

    private fun deliver() {
        autosaveJob?.cancel()
        _state.update { it.copy(phase = SendPhase.Sending, error = null, suggestions = emptyList()) }
        viewModelScope.launch {
            try {
                // The draft is the copy the person can reopen if the delivery fails: the text that goes is the text it holds.
                // A failed save does not stop the send (the screen still holds the message while it is open).
                if (dirty || _state.value.draft == null) saveDraft()
                // A save in flight would replace the draft under the send: wait for it.
                val s = saveLock.withLock { _state.value }
                val result = repo.send(s.sendBody(undoSeconds), sendKey)
                recipients.remember(s.to + s.cc + s.bcc)
                when (result) {
                    is SendOutcome.HeldSendResultValue ->
                        hold(result.value.pendingId, minOf(result.value.remainingMs.toLong(), undoSeconds * 1000L))
                    is SendOutcome.SendResultValue -> _state.update { it.copy(phase = SendPhase.Sent, closed = true) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(phase = SendPhase.Editing, error = e.toSendError()) }
            }
        }
    }

    /** The undo window, then the outcome (spec mail-send, "Undo send"). */
    private fun hold(pendingId: String, windowMs: Long) {
        heldId = pendingId
        _state.value.draft?.let { watcher?.track(pendingId, it, optionsOf(_state.value)) }
        heldJob?.cancel()
        heldJob = viewModelScope.launch {
            var left = ((windowMs + 999) / 1000).toInt()
            while (left > 0) {
                _state.update { it.copy(phase = SendPhase.Held(pendingId, left)) }
                delay(1_000)
                left--
            }
            _state.update { it.copy(phase = SendPhase.Delivering) }
            delay(1_000)
            watch(pendingId)
        }
    }

    private suspend fun watch(pendingId: String) {
        watchedAt = System.nanoTime()
        val end = followHeldSend(repo::status, pendingId, fromMs = 0, baseMs = timings.pollMs, forMs = timings.pollForMs) { level ->
            _state.update { it.copy(waiting = level) }
        }
        // The screen is here to show the end, with the message: nothing to find again.
        watcher?.release(pendingId)
        _state.update {
            when (end) {
                HeldEnd.Sent -> it.copy(phase = SendPhase.Sent, closed = true)
                HeldEnd.Cancelled -> it.copy(phase = SendPhase.Editing, waiting = 0)
                is HeldEnd.Failed -> it.copy(phase = SendPhase.Editing, waiting = 0, error = ComposeError.SendFailed(end.error))
                HeldEnd.Unknown -> it.copy(phase = SendPhase.Unknown, waiting = 0, error = ComposeError.SendUnknown)
            }
        }
    }

    /**
     * The screen goes while the send is held or being delivered (it was left after the minute notice, or the system took the
     * screen away): the app goes on asking, and tells the outcome later.
     */
    override fun onCleared() = handOver()

    private fun optionsOf(s: ComposeUiState) = ReopenOptions(s.highPriority, s.readReceipt)

    internal fun handOver() {
        val id = heldId ?: return
        when (val phase = _state.value.phase) {
            is SendPhase.Held -> watcher?.watch(id, _state.value.subject, startsInMs = phase.secondsLeft * 1_000L, draft = _state.value.draft, options = optionsOf(_state.value))
            SendPhase.Delivering ->
                watcher?.watch(id, _state.value.subject, elapsedMs = (System.nanoTime() - watchedAt) / 1_000_000, draft = _state.value.draft, options = optionsOf(_state.value))
            else -> Unit
        }
    }

    /** "Annuler" during the undo window: the message comes back as it was, draft included. */
    fun undo() {
        val held = _state.value.phase as? SendPhase.Held ?: return
        heldJob?.cancel()
        _state.update { it.copy(phase = SendPhase.Delivering) }
        heldJob = viewModelScope.launch {
            val answer = try {
                repo.cancel(held.pendingId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(error = ComposeError.UndoFailed) }
                return@launch watch(held.pendingId)
            }
            val cancelled = when (answer) {
                is CancelSendResult.SendCancelledValue -> answer.value.cancelled
                is CancelSendResult.SendNotCancelledValue -> false
            }
            if (cancelled) {
                watcher?.release(held.pendingId)
                _state.update { it.copy(phase = SendPhase.Editing) }
            } else {
                _state.update { it.copy(error = ComposeError.UndoTooLate) }
                watch(held.pendingId)
            }
        }
    }

    // ---- Assistant ----------------------------------------------------------------------------------------

    fun openAi() {
        if (_state.value.aiReady && _state.value.editable) _state.update { it.copy(ai = it.ai ?: AiDraftState()) }
    }

    fun closeAi() {
        aiJob?.cancel()
        _state.update { it.copy(ai = null) }
    }

    /** Corriger, Reformuler or Raccourcir the text being written (`ai.run` with the text itself, not a message). */
    fun runAi(action: DraftAction) {
        val s = _state.value
        if (s.ai == null || s.ai.running || s.body.text.isBlank()) return
        _state.update { it.copy(ai = AiDraftState(action = action, running = true)) }
        val body = AiRunBody(
            action = when (action) {
                DraftAction.Fix -> AiAction.FIX
                DraftAction.Improve -> AiAction.IMPROVE
                DraftAction.Shorten -> AiAction.SHORTEN
            },
            text = s.body.text.take(AI_MAX_TEXT),
        )
        aiJob?.cancel()
        aiJob = viewModelScope.launch {
            try {
                val result = repo.aiRun(body)
                _state.update { st -> st.copy(ai = st.ai?.copy(text = result.text, running = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { st -> st.copy(ai = st.ai?.copy(running = false, failure = e.toAiFailure())) }
            }
        }
    }

    /** "Remplacer mon texte": the answer takes the place of the text, and the sheet closes. */
    fun applyAi() {
        val text = _state.value.ai?.answer ?: return
        closeAi()
        edit { it.copy(body = TextFieldValue(text, TextRange(text.length))) }
    }

    private fun Throwable.toAiFailure(): AiFailure {
        val code = (this as? ApiException)?.payload?.code
        return when {
            code == "ai_disabled" || code == "ai_not_configured" -> AiFailure.NotConfigured
            code == "ai_quota" || (this is ApiException && status == 429) -> AiFailure.Quota
            code == "ai_unreachable" || (this is ApiException && (status == 502 || status == 504)) || this is IOException -> AiFailure.Unreachable
            else -> AiFailure.Failed
        }
    }

    // ---- Request bodies -----------------------------------------------------------------------------------

    /** The chips of a field plus what is still typed in it. */
    private fun ComposeUiState.allRecipients(field: RecipientField) = addRecipients(recipients(field), parseRecipients(input(field)))

    private fun ComposeUiState.bodyContent() = if (rich) RichText.toHtml(body.text) else body.text

    private fun ComposeUiState.uploadIds() = attachments.mapNotNull { (it as? ComposeAttachment.Upload)?.serverId }

    private fun ComposeUiState.forwardedParts() =
        attachments.mapNotNull { (it as? ComposeAttachment.Forwarded)?.file?.let { f -> ForwardedAttachment(f.messageId, f.part, f.contentId) } }

    private fun ComposeUiState.sendBody(undo: Int): SendBody {
        val identity = requireNotNull(from)
        return SendBody(
            accountId = identity.accountId,
            aliasId = identity.aliasId,
            to = to.map { it.email.trim() },
            cc = cc.map { it.email.trim() }.ifEmpty { null },
            bcc = bcc.map { it.email.trim() }.ifEmpty { null },
            subject = subject.trim(),
            body = bodyContent(),
            bodyIsHtml = rich,
            quotedBody = quote?.text?.ifEmpty { null },
            quotedBodyHtml = quote?.html?.ifEmpty { null },
            editedSignature = if (signatureRemoved || signatureInText) "" else null,
            inReplyTo = quote?.inReplyTo,
            references = quote?.references,
            priority = if (highPriority) SendBody.Priority.HIGH else null,
            readReceipt = if (readReceipt) true else null,
            uploadedAttachments = uploadIds().ifEmpty { null },
            forwardedAttachments = forwardedParts().ifEmpty { null },
            undoSeconds = if (undo > 0) BigDecimal(undo) else null,
            draft = draft?.let {
                DraftPointer(uid = MailSendGetReplyDraft200ResponseDraftUidValidity.BigDecimalValue(BigDecimal(it.uid)), folder = it.folder, accountId = it.accountId)
            },
        )
    }

    private fun ComposeUiState.scheduledBody(at: Instant, zone: ZoneId, key: String): CreateScheduledBody {
        val b = sendBody(0)
        return CreateScheduledBody(
            accountId = b.accountId,
            to = b.to,
            sendAt = MailSendRescheduleScheduledRequestSendAt.StringValue(at.toString()),
            clientKey = key,
            aliasId = b.aliasId,
            cc = b.cc,
            bcc = b.bcc,
            subject = b.subject,
            body = b.body,
            bodyIsHtml = b.bodyIsHtml,
            quotedBody = b.quotedBody,
            quotedBodyHtml = b.quotedBodyHtml,
            editedSignature = b.editedSignature,
            inReplyTo = b.inReplyTo,
            references = b.references,
            priority = if (highPriority) CreateScheduledBody.Priority.HIGH else null,
            readReceipt = b.readReceipt,
            uploadedAttachments = b.uploadedAttachments,
            forwardedAttachments = b.forwardedAttachments,
            timeZone = zone.id,
            draft = b.draft,
        )
    }

    private fun Throwable.isDraftEncrypted() = this is ApiException && status == 409 && payload?.code == "draft_encrypted"

    private fun Throwable.toScheduleError(): ComposeError = when {
        this is ApiException && payload?.code == "too_far" -> ComposeError.ScheduleTooFar
        this is ApiException && payload?.code == "too_soon" -> ComposeError.ScheduleTooSoon
        this is ApiException && payload?.code == "too_many" -> ComposeError.ScheduleTooMany
        this is ApiException && (payload?.code == "rate_limited" || status == 429) -> ComposeError.RateLimited
        this is ApiException -> ComposeError.ScheduleFailed
        this is IOException -> ComposeError.Network
        else -> ComposeError.ScheduleFailed
    }

    private fun Throwable.toSendError(): ComposeError = when {
        this is ApiException && (payload?.code == "rate_limited" || status == 429) -> ComposeError.RateLimited
        this is ApiException && payload?.code == "smtp_disabled" -> ComposeError.SmtpDisabled
        this is ApiException -> ComposeError.SendFailed(payload?.error)
        this is IOException -> ComposeError.Network
        else -> ComposeError.SendFailed()
    }

    private suspend fun quietly(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Best effort: an upload nobody uses expires on the server after 24 hours.
        }
    }

    private companion object {
        /** How long "Envoi programmé …" stays on screen before the composer closes. */
        const val SCHEDULED_SHOWN_MS = 1_500L

        const val UPLOAD_RETRY_MS = 5_000L

        val HHMM: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

        // The limit of `AiRunBody.text` (AI_MAX_TEXT).
        const val AI_MAX_TEXT = 50_000
    }
}
