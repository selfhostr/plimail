package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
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
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.core.ui.share.ShareStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.FileNotFoundException
import java.io.IOException
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalTime
import java.time.OffsetDateTime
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
    private val locals: LocalDraftStore = NoLocalDrafts,
    private val handle: SavedStateHandle = SavedStateHandle(),
    private val quoteWords: QuoteWords = QuoteWords(),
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

    /** The last save failed for want of an answer, not by the server's word. */
    private var noAnswer = false
    private var suggestJob: Job? = null
    private var heldJob: Job? = null

    /** The held send of this screen, and when its outcome began to be asked for (`System.nanoTime`). */
    private var heldId: String? = null

    /** Something changed since the last save of the draft. */
    private var dirty = false

    /** The name of this message in [locals]. */
    private var localId = ""
    private var localGeneration = 0
    private var sharedId: String? = null

    /** The server's draft holds all of it: said by the server, not only asked. */
    private var serverHas = false

    /** The last save, while no answer says what became of it: the next one looks first ([settleSave]). */
    @Volatile
    private var unanswered: DraftTrace? = null

    /** Handed to the server without an answer, and nothing changed since. */
    private var maybeSent = false

    /** What was last handed over under [sendKey] or [scheduleKey]; it stays through the changes that follow. */
    private var attempt: SendAttempt? = null

    /** The time asked for, while [ComposeDialog.ScheduleChanged] or [ComposeDialog.ScheduleExists] is open. */
    private var askedTime: Pair<Instant, ZoneId>? = null

    /** What a notice about the held send opens: the server's draft, else the phone's copy. */
    private var heldDraft: DraftRef? = null
    private var watchedAt = 0L
    private val uploads = mutableMapOf<String, Job>()
    private val saveLock = Mutex()
    private val keys = AtomicInteger()
    private var aiJob: Job? = null

    /**
     * The `X-Idempotency-Key` of this message: the same with every attempt of the same content, another once it changed
     * ([handOut]). The server frees it when a send fails or is undone, so a retry sends again; after a lost answer, the
     * retry gets the first answer back.
     */
    private var sendKey: String = UUID.randomUUID().toString()

    /** The `clientKey` of a scheduled send: the same for the same content at the same time. */
    private var scheduleKey: String = UUID.randomUUID().toString()

    /** Opens the composer once for its destination; later calls (recomposition, rotation) do nothing. */
    fun start(mode: ComposeMode, sourceId: String?, initialText: String? = null, link: MailtoLink? = null, sharedId: String? = null, draft: DraftRef? = null, options: ReopenOptions = ReopenOptions(), localId: String? = null) {
        if (started) return
        this.reopened = draft
        this.reopenedOptions = options
        options.sendKey?.let {
            sendKey = it
            attempt = SendAttempt(SendKind.Send, SendAttempt.OPENED, unsure = true)
        }
        started = true
        this.link = link.takeIf { mode == ComposeMode.New }
        this.initialText = initialText?.takeIf { it.isNotBlank() }
        this.mode = mode
        this.sourceId = sourceId?.takeIf { mode != ComposeMode.New }
        if (mode == ComposeMode.New && sharedId != null) takeShared(sharedId)
        _state.update { it.copy(mode = mode) }
        val before = handle.get<String>(LOCAL_ID)
        this.localId = before ?: localId ?: UUID.randomUUID().toString()
        handle[LOCAL_ID] = this.localId
        // The system brought back the screen of a message that went, or was deleted, just before.
        if (handle.get<Boolean>(OVER) == true) return leave()
        localGeneration = locals.generation
        locals.hold(this.localId, localGeneration)
        load(asked = localId != null)
        followLocal()
        checkAi()
        loadTemplates()
    }

    /** The shared item's subject and text, as a link's; its files are uploaded once the composer is ready. */
    private fun takeShared(id: String) {
        val store = shares ?: return
        val item = store.item(id) ?: return
        sharedId = id
        link = MailtoLink(subject = item.subject)
        initialText = item.text.takeIf { it.isNotBlank() }
        sharedFiles = item.files.map { f -> PickedFile(f.name, f.type, f.size, source = "$SHARED$id/${f.key}") { store.file(id, f.key).inputStream() } }
        // Sent, scheduled, saved or discarded: the copies go. The system taking the screen away is none of these, and the
        // composer then opens again with its files.
        deleteSharedAtEnd(id)
    }

    private fun deleteSharedAtEnd(id: String) {
        viewModelScope.launch {
            _state.first { it.closed }
            shares?.delete(id)
        }
    }

    // ---- The phone's copy ---------------------------------------------------------------------------------

    /** Writes the phone's copy a moment after each change, whoever made it. */
    private fun followLocal() {
        viewModelScope.launch {
            _state.map { it.toLocal() }.distinctUntilChanged().collectLatest { copy ->
                if (copy == null) return@collectLatest
                delay(KEEP_MS)
                withContext(Dispatchers.IO) { keepNow() }
            }
        }
    }

    /** Writes the phone's copy now. */
    @Synchronized
    fun keepNow() {
        val s = _state.value
        val copy = s.toLocal() ?: return
        if (s.hasContent() || s.draft != null) keep(copy) else locals.erase(localId)
    }

    /** After a write that read the state before: the last one on the disk is the last one asked for. */
    @Synchronized
    private fun keep(copy: LocalDraft): Boolean = locals.put(copy.copy(at = System.currentTimeMillis(), saved = serverHas, sending = copy.sending || maybeSent))

    /** What the phone keeps of a message changed by the person; null while there is nothing to keep. */
    private fun ComposeUiState.toLocal(): LocalDraft? = if (editable && edited && !closed) copyOf(this) else null

    private fun copyOf(s: ComposeUiState): LocalDraft {
        val large = (s.quote?.text?.length ?: 0) + (s.quote?.html?.length ?: 0) > MAX_QUOTE_CHARS
        return LocalDraft(
            id = localId, at = 0, mode = mode, sourceId = sourceId, sharedId = sharedId,
            // The server adds the signature itself: one with pictures in it would take the room of the text.
            from = s.from?.let { if ((it.signatureHtml?.length ?: 0) > MAX_SIGNATURE_CHARS) it.copy(signatureHtml = null) else it },
            to = s.to, cc = s.cc, bcc = s.bcc, inputs = s.inputs.filterValues { it.isNotBlank() },
            subject = s.subject, body = s.body.text, rich = s.rich,
            quote = if (large) s.quote?.copy(text = "", html = "", header = emptyList()) else s.quote,
            quoteLeft = large,
            signatureRemoved = s.signatureRemoved, signatureInText = s.signatureInText, highPriority = s.highPriority, readReceipt = s.readReceipt,
            replyElsewhere = s.replyElsewhere,
            files = s.attachments.map {
                when (it) {
                    is ComposeAttachment.Upload -> KeptFile(it.name, it.type, it.size, it.serverId, it.uploadedAt, it.source, it.print)
                    is ComposeAttachment.Forwarded -> KeptFile(it.name, "", it.size, forwarded = it.file)
                }
            },
            draft = s.draft, sendKey = sendKey, scheduleKey = scheduleKey, attempt = attempt, unanswered = unanswered,
        )
    }

    /** Sent, scheduled, deleted or in the Drafts folder: the phone's copy goes, and this screen never comes back with it. */
    private fun over() {
        handle[OVER] = true
        locals.drop(localId)
    }

    /** The send was undone or refused for good. */
    private fun cameBack() {
        // Nothing went, and the server freed the key.
        attempt = attempt?.copy(unsure = false)
        comeBack()
    }

    /** The message comes back to be changed after its copy went with the send. */
    private fun comeBack() {
        locals.hold(localId, localGeneration)
        heldDraft?.keptId?.let { locals.settle(it, failed = true) }
    }

    private sealed interface Standing {
        /** The phone's copy goes on, replacing [draft] at the next save (null: as a new draft). */
        data class Phone(val draft: DraftRef?, val elsewhere: Boolean = false) : Standing

        /** A newer one was written elsewhere. */
        data class Newer(val draft: ResumedDraft) : Standing

        /** Sent or deleted, with nothing here that the server did not have. */
        data object Over : Standing
    }

    /** [copy] against what the server has now. A draft is never changed in place there: each save is another uid. */
    private suspend fun standing(copy: LocalDraft, identities: List<Identity>): Standing {
        val ref = copy.draft
        val id = copy.sourceId
        // This phone's own save, whose answer it did not live to read.
        val left = try {
            copy.unanswered?.let { repo.savedCopy(it) }
        } catch (e: ApiException) {
            if (e.meansNoServer()) throw e
            null // It cannot be looked for: what follows is still asked.
        }
        left?.let {
            unanswered = null
            return Standing.Phone(it)
        }
        if (id != null && (copy.mode == ComposeMode.Reply || copy.mode == ComposeMode.ReplyAll)) {
            val answer = repo.replyDraft(id)
            val there = resumedDraft(answer, identities)
            if (there != null) {
                if (there.ref == ref) return Standing.Phone(ref)
                // This phone's own save, whose answer it did not live to read.
                if (copy.body.isNotBlank() && there.subject == copy.subject && there.body.startsWith(copy.body.trimEnd())) return Standing.Phone(there.ref)
                val date = answer.draft?.id?.let { repo.message(it).date }?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }
                if (copy.saved || date != null && date > copy.at + CLOCKS_APART_MS) return Standing.Newer(there)
                return Standing.Phone(null, elsewhere = true)
            }
        }
        return when {
            ref == null -> Standing.Phone(null)
            repo.draftId(ref) != null -> Standing.Phone(ref)
            copy.saved || copy.sending -> Standing.Over
            else -> Standing.Phone(null, elsewhere = true)
        }
    }

    /** Opens the message the phone kept: at once without a network, else once the server was asked what became of it. */
    private suspend fun takeBack(copy: LocalDraft) {
        mode = copy.mode
        sourceId = copy.sourceId
        sharedFiles = emptyList()
        if (copy.sharedId != null && sharedId == null) {
            sharedId = copy.sharedId
            deleteSharedAtEnd(copy.sharedId)
        }
        if (copy.sendKey.isNotEmpty()) sendKey = copy.sendKey
        if (copy.scheduleKey.isNotEmpty()) scheduleKey = copy.scheduleKey
        attempt = copy.attempt
        unanswered = copy.unanswered
        var identities = listOfNotNull(copy.from)
        var standing: Standing = Standing.Phone(copy.draft)
        var quote = copy.quote
        try {
            withTimeoutOrNull(ASK_MS) {
                identities = identitiesOf(repo.accounts())
                standing = standing(copy, identities)
                if (standing is Standing.Phone && copy.quoteLeft && copy.sourceId != null) quote = quoteAgain(copy.sourceId, identities) ?: quote
                undoSeconds = repo.undoSeconds()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // No answer: what the phone has is what there is.
        }
        when (val now = standing) {
            Standing.Over -> {
                if (copy.sending) watcher?.wentWithoutAnswer(copy)
                over()
                leave()
            }
            is Standing.Newer -> {
                locals.erase(localId)
                _state.update { it.copy(mode = copy.mode) }
                resume(now.draft, identities, copy.replyElsewhere)
            }
            is Standing.Phone -> show(copy, now, identities, quote)
        }
    }

    private suspend fun quoteAgain(id: String, identities: List<Identity>): Quote? {
        val message = repo.message(id)
        return withServerQuote(startingDraft(mode, message, repo.body(id), identities.map { it.email.lowercase() }.toSet(), identities, words = quoteWords), id).quote
    }

    private fun show(copy: LocalDraft, now: Standing.Phone, identities: List<Identity>, quote: Quote?) {
        serverHas = copy.saved && now.draft != null
        dirty = !serverHas
        val fresh = System.currentTimeMillis() - UPLOAD_LIFE_MS
        val (here, again) = copy.files.partition { it.forwarded != null || it.serverId != null && it.uploadedAt > fresh }
        val (known, lost) = again.partition { it.source != null }
        _state.update {
            it.copy(
                mode = copy.mode, loading = false, identities = identities,
                from = identities.firstOrNull { i -> i.key == copy.from?.key } ?: identities.firstOrNull(),
                to = copy.to, cc = copy.cc, bcc = copy.bcc, showCcBcc = copy.cc.isNotEmpty() || copy.bcc.isNotEmpty(), inputs = copy.inputs,
                subject = copy.subject, body = TextFieldValue(copy.body, TextRange(copy.body.length)), rich = copy.rich, quote = quote,
                signatureRemoved = copy.signatureRemoved, signatureInText = copy.signatureInText,
                highPriority = copy.highPriority, readReceipt = copy.readReceipt, replyElsewhere = copy.replyElsewhere,
                attachments = here.map { f ->
                    val key = "k${keys.incrementAndGet()}"
                    f.forwarded?.let { file -> ComposeAttachment.Forwarded(key, file) }
                        ?: ComposeAttachment.Upload(key, f.name, f.size, progress = 1f, serverId = f.serverId, type = f.type, source = f.source, uploadedAt = f.uploadedAt, print = f.print)
                } + lost.map { f -> ComposeAttachment.Upload("k${keys.incrementAndGet()}", f.name, f.size, type = f.type, failed = true) },
                draft = now.draft, edited = true,
                error = when {
                    copy.sending -> ComposeError.SendUnknown
                    now.elsewhere -> ComposeError.DraftElsewhere
                    lost.isNotEmpty() -> ComposeError.FilesLost(lost.joinToString { f -> f.name })
                    else -> null
                },
            )
        }
        for (item in _state.value.attachments) {
            if (item is ComposeAttachment.Upload && item.serverId != null) item.source?.let { sources[item.key] = fromSource(item.name, item.type, item.size, it) }
        }
        for (f in known) {
            val source = f.source ?: continue
            // The phone's own files are read again until the network is back.
            addFiles(listOf(fromSource(f.name, f.type, f.size, source)), keep = !source.startsWith(ComposeRepository.DRAFT_SOURCE))
        }
        maybeSent = copy.sending
        if (!copy.sending && dirty) scheduleAutosave()
    }

    /** A file of a kept message; a size said by the server is not the file's. */
    private fun fromSource(name: String, type: String, size: Long?, source: String) =
        PickedFile(name, type, size.takeUnless { source.startsWith(ComposeRepository.DRAFT_SOURCE) }, source) { reopen(source) }

    private fun reopen(source: String): java.io.InputStream {
        val draft = source.removePrefix(ComposeRepository.DRAFT_SOURCE)
        if (draft != source) return repo.draftFile(draft.substringBefore('/'), draft.substringAfter('/'))
        val shared = source.removePrefix(SHARED).takeIf { it != source } ?: return locals.open(source)
        return shares?.file(shared.substringBefore('/'), shared.substringAfter('/'))?.inputStream() ?: throw FileNotFoundException(source)
    }

    fun retry() = load()

    /** [asked]: a message the phone kept was asked for; not there any more, there is nothing to open. */
    private fun load(asked: Boolean = false) {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, loadError = null) }
            try {
                val copy = withContext(Dispatchers.IO) { locals.read(localId) }
                if (copy != null) return@launch takeBack(copy)
                if (asked) return@launch leave()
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
                    } catch (e: Exception) {
                        // A forward without its files, nobody told, is not the message that was asked for.
                        if (mode == ComposeMode.Forward) throw e
                        null // The snippet is quoted instead.
                    }
                    withServerQuote(startingDraft(mode, message, body, identities.map { it.email.lowercase() }.toSet(), identities, words = quoteWords), id)
                } else {
                    link?.let { StartingDraft(to = it.to.asRecipients(), cc = it.cc.asRecipients(), subject = it.subject) } ?: StartingDraft()
                }
                val resumed = if (id != null && (mode == ComposeMode.Reply || mode == ComposeMode.ReplyAll)) resumeOf(id, identities) else null
                if (resumed != null) return@launch resume(resumed, identities, start.replyElsewhere)
                val from = identities.firstOrNull { it.key == start.fromKey } ?: link?.from?.pick(identities) ?: identities.firstOrNull()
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
                draft = d.ref.takeUnless { d.incomplete },
                replyElsewhere = replyElsewhere,
                error = if (identities.isEmpty()) ComposeError.NoAccount else if (d.incomplete) ComposeError.DraftIncomplete else null,
            )
        }
        // As the server has it, until a change; its files are the composer's own only once uploaded again.
        serverHas = !d.incomplete
        if (d.files.isNotEmpty()) addFiles(d.files.map(repo::draftFile), keep = false)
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
        touched()
        changed()
        _state.update { change(it).copy(edited = true) }
        scheduleAutosave()
    }

    /** The draft opened again is not the message that was sent any more. */
    private fun touched() {
        if (attempt?.print == SendAttempt.OPENED) attempt = attempt?.copy(print = "")
    }

    private fun changed() {
        dirty = true
        serverHas = false
        maybeSent = false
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

    fun addFiles(files: List<PickedFile>) {
        if (files.isNotEmpty()) touched()
        addFiles(files, keep = false)
    }

    /** [keep]: without network the upload is tried until it works or the file is removed (a shared file cannot be picked again). */
    private fun addFiles(files: List<PickedFile>, keep: Boolean) {
        if (!_state.value.editable) return
        for (file in files) {
            val key = "u${keys.incrementAndGet()}"
            changed()
            _state.update {
                it.copy(attachments = it.attachments + ComposeAttachment.Upload(key, file.name, file.size, type = file.type, source = file.source, failed = true), edited = true)
            }
            attach(key, file, keep)
        }
    }

    /** Uploads the file of the chip [key], unless the message would be too heavy: then it stays, marked. */
    private fun attach(key: String, file: PickedFile, keep: Boolean) {
        sources[key] = file
        val size = file.size
        if (size != null && _state.value.attachedBytes + size > MAX_ATTACHMENT_BYTES) return notAttached(key, file, ComposeError.TooLarge(file.name))
        updateUpload(key) { it.copy(failed = false, progress = if (size != null && size > 0) 0f else null) }
        uploads[key] = viewModelScope.launch { upload(key, file, keep) }
    }

    /**
     * How to read each file again, by key: to try once more, or when the server no longer has what was uploaded. One that
     * is not here can only come from what the server still has.
     */
    private val sources = mutableMapOf<String, PickedFile>()

    private fun notAttached(key: String, file: PickedFile, error: ComposeError) {
        updateUpload(key) { it.copy(failed = true, serverId = null) }
        _state.update { it.copy(error = error) }
    }

    /** « Réessayer »: the files that could not be attached, once more. */
    fun retryFiles() {
        val lost = _state.value.missing.filter { it.key !in sources }
        _state.update { it.copy(dialog = null, error = if (lost.isEmpty()) null else ComposeError.FilesLost(lost.joinToString { f -> f.name })) }
        _state.value.missing.forEach { item -> sources[item.key]?.let { attach(item.key, it, keep = false) } }
    }

    /** « Continuer sans »: the person decided, the message goes on without them. */
    fun withoutFiles() {
        val asked = _state.value.dialog
        _state.update { it.copy(dialog = null) }
        _state.value.missing.forEach { sources.remove(it.key) }
        edit { s -> s.copy(attachments = s.attachments - s.missing.toSet()) }
        when (asked) {
            ComposeDialog.SendWithoutFiles -> send()
            ComposeDialog.ScheduleWithoutFiles -> openSchedule()
            ComposeDialog.SaveWithoutFiles -> saveAndClose()
            else -> Unit
        }
    }

    /** True when a file is missing: the question is asked instead of going on. */
    private fun asksWithoutFiles(question: ComposeDialog): Boolean {
        if (_state.value.missing.isEmpty()) return false
        _state.update { it.copy(dialog = question) }
        return true
    }

    private suspend fun upload(key: String, file: PickedFile, keep: Boolean) {
        try {
            val printed = PrintedFile(file)
            val done = uploadTrying(key, printed.file, keep)
            val print = printed.print()
            updateUpload(key) { it.copy(serverId = done.id, progress = 1f, size = done.propertySize.toLong(), uploadedAt = System.currentTimeMillis(), print = print) }
            scheduleAutosave()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            notAttached(key, file, e.toUploadError(file.name))
        } finally {
            uploads.remove(key)
        }
    }

    private fun Throwable.toUploadError(name: String): ComposeError = when {
        this is ApiException && payload?.code == "attachment_storage_full" -> ComposeError.StorageFull
        this is ApiException && status == 413 -> ComposeError.TooLarge(name)
        this is ApiException && status == 429 -> ComposeError.RateLimited
        else -> ComposeError.UploadFailed(name)
    }

    /** The files did not get back to the server: the request they belong to was refused, nothing was saved nor sent. */
    private class FilesNotBack(val error: ComposeError) : Exception()

    /**
     * [call], and once more with the files uploaded again when the server no longer has them: another device replaced,
     * deleted or sent the draft they were saved in, or a day has passed. That 404 comes before anything is saved or sent,
     * and a message that did go answers its key first, so the second call is the same message, with the same key.
     * A file the phone cannot read again keeps its first upload, which may be there still; refused again, it is marked.
     */
    private suspend fun <T> withFiles(s: ComposeUiState, call: suspend (ComposeUiState) -> T): T {
        try {
            return call(s)
        } catch (e: ApiException) {
            if (!e.isUploadGone() || s.uploadIds().isEmpty()) throw e
        }
        val named = s.attachments.filterIsInstance<ComposeAttachment.Upload>().filter { it.serverId != null }
        val back = uploadAgain(named)
        if (back.isEmpty()) throw notThere(named)
        val again = s.copy(attachments = s.attachments.map { back[it.key] ?: it })
        try {
            return call(again)
        } catch (e: ApiException) {
            if (!e.isUploadGone()) throw e
            throw notThere(named.filterNot { it.key in back }.ifEmpty { named })
        }
    }

    /** [ApiException] of a file named by id; a file of the forwarded message says « … in message ». */
    private fun ApiException.isUploadGone() = status == 404 && payload?.error?.trim() == "Attachment not found"

    /** The files of [named] the phone could read, uploaded again, by key. */
    private suspend fun uploadAgain(named: List<ComposeAttachment.Upload>): Map<String, ComposeAttachment.Upload> {
        val back = mutableMapOf<String, ComposeAttachment.Upload>()
        for (item in named) {
            val file = sources[item.key] ?: continue
            val printed = PrintedFile(file)
            val done = try {
                uploader.upload(printed.file) { _, _ -> }
            } catch (_: FileNotFoundException) {
                continue
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                throw FilesNotBack(e.toUploadError(file.name))
            } catch (_: Exception) {
                // No network, or the page of a Wi-Fi in place of an answer.
                throw FilesNotBack(ComposeError.Network)
            }
            val upload = item.copy(serverId = done.id, size = done.propertySize.toLong(), uploadedAt = System.currentTimeMillis(), print = printed.print())
            if (_state.value.attachments.none { it.key == item.key }) {
                // Taken out by the person meanwhile.
                quietly { repo.deleteUpload(done.id) }
                continue
            }
            back[item.key] = upload
            updateUpload(item.key) { upload }
            // In case only another file was gone.
            item.serverId?.let { quietly { repo.deleteUpload(it) } }
        }
        return back
    }

    /** [files] are marked « non joint »: the message waits for the person's word. */
    private fun notThere(files: List<ComposeAttachment.Upload>): FilesNotBack {
        files.forEach { f -> updateUpload(f.key) { it.copy(failed = true, serverId = null) } }
        return FilesNotBack(ComposeError.UploadFailed(files.joinToString { it.name }))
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
        sources.remove(key)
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
            if (saveDraft() || !noAnswer) return@launch
            // Nobody answered: once more by itself, without waiting for the next letter.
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
        // The copy in Drafts may still have the file that is missing here: it stays until the person has decided. What is
        // written meanwhile is in the phone's copy.
        if (s.missing.isNotEmpty()) {
            _state.update { it.copy(draftStatus = DraftStatus.Failed) }
            return@withLock false
        }
        _state.update { it.copy(draftStatus = DraftStatus.Saving) }
        dirty = false
        noAnswer = false
        try {
            settleSave(SETTLE_MS)
            val ref = _state.value.draft
            val result = withFiles(s) {
                unanswered = it.trace(from, ref)
                // Killed before the answer, the next start looks for it.
                withContext(Dispatchers.IO) { keepNow() }
                repo.saveDraft(it.draftBody(from, ref))
            }
            unanswered = null
            val uid = result.uid?.toLong()
            val saved = if (uid != null) DraftRef(uid, result.folder, from.accountId) else null
            val at = timings.now().format(HHMM)
            serverHas = saved != null && !dirty
            _state.update { it.copy(draft = saved ?: it.draft, draftStatus = DraftStatus.Saved(at)) }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            dirty = true
            noAnswer = e !is FilesNotBack && e.meansNoServer()
            // Refused by the server's own word: nothing was saved.
            if (e is FilesNotBack || !e.meansNoServer()) unanswered = null
            else if (e is ApiException && !e.payload?.error.isNullOrBlank()) unanswered = unanswered?.copy(over = true)
            if (e.isDraftEncrypted()) {
                // Never tried again, and not a lost draft: the encrypted copy stays as it is; the next save is a new copy.
                _state.update { it.copy(draftStatus = DraftStatus.Failed, draft = null, error = ComposeError.DraftEncrypted) }
            } else if (e is FilesNotBack) {
                _state.update { it.copy(draftStatus = DraftStatus.Failed, error = e.error) }
            } else {
                _state.update { it.copy(draftStatus = DraftStatus.Failed) }
            }
            false
        }
    }

    private fun ComposeUiState.trace(from: Identity, ref: DraftRef?) =
        DraftTrace(from.accountId, System.currentTimeMillis(), subject, allRecipients(RecipientField.To).filter { it.valid }.map { it.email }, lettersOf(body.text), ref)

    /**
     * A save had no answer: the draft the server holds of it, if any, is the one the next save replaces. A slow mail server may
     * still be storing it: looked for until [patienceMs] after it was handed over. Throws without a server to ask, and
     * nothing is saved then either. Under [saveLock].
     */
    private suspend fun settleSave(patienceMs: Long) {
        val trace = unanswered ?: return
        while (true) {
            val found = try {
                repo.savedCopy(trace)
            } catch (e: ApiException) {
                if (e.meansNoServer()) throw e
                null // It cannot be looked for: better a second copy than none.
            }
            if (found != null) {
                _state.update { it.copy(draft = found) }
                break
            }
            if (trace.over || System.currentTimeMillis() - trace.at !in 0 until patienceMs) break
            delay(LOOK_AGAIN_MS)
        }
        unanswered = null
    }

    /** The same before the draft goes with its message, or is deleted; without an answer it is left as it is. */
    private suspend fun settleSaveQuietly() = quietly { saveLock.withLock { settleSave(SETTLE_SHORT_MS) } }

    /** "Annuler": closes at once when nothing was written, else asks whether to keep the draft. */
    fun cancel() {
        val s = _state.value
        if (s.phase == SendPhase.Unknown && heldDraft?.keptId != null) {
            // The phone has the only copy of what may not have gone.
            leave()
        } else if (s.loading || s.loadError != null || s.pristine || s.phase == SendPhase.Unknown) {
            close()
        } else if (s.phase == SendPhase.Delivering && s.waiting >= 2 && (s.draft != null || heldDraft != null)) {
            // Said to the person: the send goes on without this screen.
            leave()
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
            if (done && asksWithoutFiles(ComposeDialog.SaveWithoutFiles)) return@launch
            if (!done || !saveDraft()) {
                if (done && asksWithoutFiles(ComposeDialog.SaveWithoutFiles)) return@launch
                return@launch _state.update { it.copy(error = if (it.error == ComposeError.DraftEncrypted) it.error else ComposeError.SaveFailed) }
            }
            // The phone's copy first: it names the uploads, and must not come back without them.
            over()
            // The draft has its files now: the uploads would only fill the 100 MB. Not when something changed since the save.
            if (serverHas) withTimeoutOrNull(FREE_MS) { _state.value.uploadIds().forEach { id -> quietly { repo.deleteUpload(id) } } }
            leave()
        }
    }

    /** Deletes the draft and the uploaded files, then leaves. */
    fun discard() {
        _state.update { it.copy(dialog = null) }
        autosaveJob?.cancel()
        uploads.values.toList().forEach { it.cancel() }
        // First: killed on the way, a message thrown away does not come back.
        locals.drop(localId)
        viewModelScope.launch {
            settleSaveQuietly()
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
                        comeBack()
                        withContext(Dispatchers.IO) { keepNow() }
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

    private fun close() {
        over()
        leave()
    }

    /** The screen goes; the phone's copy, if there is one, is somebody else's now ([SendWatcher], the next start). */
    private fun leave() {
        handle[OVER] = true
        _state.update { it.copy(closed = true, dialog = null) }
    }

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
        if (asksWithoutFiles(ComposeDialog.SendWithoutFiles)) return
        if (_state.value.subject.isBlank() && !noSubjectConfirmed) {
            _state.update { it.copy(dialog = ComposeDialog.NoSubject) }
            return
        }
        if (asksAboutEarlier(SendKind.Send, _state.value.print())) return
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
        if (!_state.value.editable || asksWithoutFiles(ComposeDialog.ScheduleWithoutFiles)) return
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
        if (asksWithoutFiles(ComposeDialog.ScheduleWithoutFiles)) return
        askedTime = at to zone
        if (asksAboutEarlier(SendKind.Schedule, _state.value.print(at))) return
        autosaveJob?.cancel()
        _state.update { it.copy(phase = SendPhase.Sending, error = null, suggestions = emptyList()) }
        viewModelScope.launch {
            var before: SendAttempt? = null
            var handed = false
            try {
                settleSaveQuietly()
                val s = saveLock.withLock { _state.value }
                if (s.missing.isNotEmpty()) throw FilesNotBack(ComposeError.UploadFailed(s.missing.joinToString { it.name }))
                withFiles(s) {
                    handOut(SendKind.Schedule, it.print(at)).let { known -> if (!handed) before = known }
                    handed = true
                    withContext(Dispatchers.IO) { keep(copyOf(it).copy(sending = true)) }
                    repo.schedule(it.scheduledBody(at, zone, scheduleKey))
                }
                over()
                recipients.remember(s.to + s.cc + s.bcc)
                _state.update { it.copy(phase = SendPhase.Scheduled(at)) }
                delay(SCHEDULED_SHOWN_MS)
                _state.update { it.copy(closed = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: FilesNotBack) {
                filesNotBack(e, ComposeDialog.ScheduleWithoutFiles, handed, before)
            } catch (e: Exception) {
                notSent(e, before, e.toScheduleError(), ComposeDialog.ScheduleExists)
            }
        }
    }

    /** This request sent nothing: the message is as it was, and the question comes when files are missing. */
    private fun filesNotBack(e: FilesNotBack, question: ComposeDialog, handed: Boolean, before: SendAttempt?) {
        // Refused while it was prepared: an earlier try may be on its way still.
        if (handed) attempt = before ?: attempt?.copy(unsure = false)
        maybeSent = attempt?.unsure == true
        _state.update { it.copy(phase = SendPhase.Editing, error = e.error) }
        asksWithoutFiles(question)
    }

    /**
     * What the person can change of what the reader receives; [at]: when it goes, which is part of a scheduled send. Not the
     * quote nor the pictures in it: nobody writes in them here, and they may be read again in another form. A plain retry
     * must give the same.
     */
    private fun ComposeUiState.print(at: Instant? = null): String = messagePrint(
        listOf(from?.accountId, from?.aliasId) + to.evenAddresses() + null + cc.evenAddresses() + null + bcc.evenAddresses() + null +
            listOf(
                subject.evenSpaces(), bodyContent().evenSpaces(), rich.toString(), (signatureRemoved || signatureInText).toString(),
                highPriority.toString(), readReceipt.toString(), at?.toString(),
            ) +
            chips.flatMap {
                when (it) {
                    is ComposeAttachment.Upload -> listOf("file", it.name, it.print ?: it.size?.toString())
                    is ComposeAttachment.Forwarded -> listOf("part", it.file.messageId, it.file.part)
                }
            },
    )

    /** True when an earlier try may have gone and this is not simply the same one again: the question is asked instead. */
    private fun asksAboutEarlier(kind: SendKind, print: String): Boolean {
        val a = attempt?.takeIf { it.unsure } ?: return false
        val same = a.isAgain(kind, print)
        if (same && !a.spent) return false
        val question = when (kind) {
            SendKind.Send -> if (same) ComposeDialog.SendAgain else ComposeDialog.SendChanged
            SendKind.Schedule -> if (a.kind == SendKind.Schedule && a.spent) ComposeDialog.ScheduleExists else ComposeDialog.ScheduleChanged
        }
        _state.update { it.copy(dialog = question) }
        return true
    }

    /** "Envoyer" in that question: the person knows of the earlier one, this one goes under a key of its own. */
    fun sendAnyway() {
        val asked = _state.value.dialog
        _state.update { it.copy(dialog = null) }
        attempt = attempt?.copy(unsure = false, spent = true)
        when (asked) {
            ComposeDialog.SendChanged, ComposeDialog.SendAgain -> send()
            ComposeDialog.ScheduleChanged, ComposeDialog.ScheduleExists -> askedTime?.let { (at, zone) -> schedule(at, zone) }
            else -> Unit
        }
    }

    /**
     * To the scheduled mails, where the earlier version can be changed or deleted. Its key is then free: back here, the
     * same message asks the server again rather than a question that may not be true any more.
     */
    fun seeScheduled() {
        _state.update { it.copy(dialog = null) }
        attempt = attempt?.copy(print = SendAttempt.OPENED, spent = false)
    }

    /**
     * The message leaves now: under its key when it is the one the key was drawn for, else under a new one. Returns what
     * was known of the same message before. Until an answer comes it may have gone, for the phone's copy too.
     */
    private fun handOut(kind: SendKind, print: String): SendAttempt? {
        val before = attempt?.takeIf { it.isAgain(kind, print) && !it.spent }
        if (before == null && attempt != null) {
            when (kind) {
                SendKind.Send -> sendKey = UUID.randomUUID().toString()
                SendKind.Schedule -> scheduleKey = UUID.randomUUID().toString()
            }
        }
        attempt = SendAttempt(kind, print, unsure = true)
        return before
    }

    /** What [e] says of the message just handed over; [before]: what was known of it before. */
    private fun notSent(e: Exception, before: SendAttempt?, error: ComposeError, changed: ComposeDialog) {
        val verdict = e.sendVerdict()
        attempt = when (verdict) {
            SendVerdict.Refused -> attempt?.copy(unsure = false)
            SendVerdict.NotTaken -> before ?: attempt?.copy(unsure = false)
            SendVerdict.Unsure -> attempt
            SendVerdict.CheckSent, SendVerdict.Changed -> attempt?.copy(spent = true)
        }
        maybeSent = attempt?.unsure == true
        _state.update {
            if (verdict == SendVerdict.Changed) it.copy(phase = SendPhase.Editing, dialog = changed) else it.copy(phase = SendPhase.Editing, error = error)
        }
    }

    private fun deliver() {
        autosaveJob?.cancel()
        _state.update { it.copy(phase = SendPhase.Sending, error = null, suggestions = emptyList()) }
        viewModelScope.launch {
            var before: SendAttempt? = null
            var handed = false
            try {
                // The draft is the copy the person can reopen if the delivery fails: the text that goes is the text it holds.
                // A failed save does not stop the send (the screen still holds the message while it is open).
                if (dirty || _state.value.draft == null) saveDraft()
                settleSaveQuietly()
                // A save in flight would replace the draft under the send: wait for it.
                val s = saveLock.withLock { _state.value }
                // The save just found that the server lost files the phone cannot give again.
                if (s.missing.isNotEmpty()) throw FilesNotBack(ComposeError.UploadFailed(s.missing.joinToString { it.name }))
                val result = withFiles(s) {
                    handOut(SendKind.Send, it.print()).let { known -> if (!handed) before = known }
                    handed = true
                    withContext(Dispatchers.IO) { keep(copyOf(it).copy(sending = true)) }
                    repo.send(it.sendBody(undoSeconds), sendKey)
                }
                recipients.remember(s.to + s.cc + s.bcc)
                when (result) {
                    is SendOutcome.HeldSendResultValue ->
                        hold(result.value.pendingId, minOf(result.value.remainingMs.toLong(), undoSeconds * 1000L))
                    is SendOutcome.SendResultValue -> {
                        over()
                        _state.update { it.copy(phase = SendPhase.Sent, closed = true) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: FilesNotBack) {
                filesNotBack(e, ComposeDialog.SendWithoutFiles, handed, before)
            } catch (e: Exception) {
                notSent(e, before, e.toSendError(), ComposeDialog.SendChanged)
            }
        }
    }

    /** The undo window, then the outcome (spec mail-send, "Undo send"). */
    private fun hold(pendingId: String, windowMs: Long) {
        heldId = pendingId
        trackHeld(pendingId, _state.value)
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

    /** One way back per held send: the server's draft when it holds this text, else the phone's copy. */
    private fun trackHeld(pendingId: String, s: ComposeUiState) {
        val onServer = s.draft?.takeIf { serverHas }
        heldDraft = when {
            onServer != null -> onServer
            keep(copyOf(s).copy(sending = true, pendingId = pendingId)) -> DraftRef.kept(localId)
            else -> s.draft
        }
        heldDraft?.let { watcher?.track(pendingId, it, heldOptions()) }
        if (onServer != null) locals.drop(localId)
    }

    private suspend fun watch(pendingId: String) {
        watchedAt = System.nanoTime()
        val end = followHeldSend(repo::status, pendingId, fromMs = 0, baseMs = timings.pollMs, forMs = timings.pollForMs) { level ->
            _state.update { it.copy(waiting = level) }
        }
        when (end) {
            HeldEnd.Sent -> over()
            HeldEnd.Cancelled -> cameBack()
            is HeldEnd.Failed -> if (end.code == "check_sent") {
                attempt = attempt?.copy(spent = true)
                maybeSent = true
                comeBack()
            } else {
                cameBack()
            }
            HeldEnd.Unknown -> heldDraft?.keptId?.let { locals.settle(it, failed = false) }
        }
        // The screen is here to show the end, with the message: nothing to find again.
        watcher?.release(pendingId)
        _state.update {
            when (end) {
                HeldEnd.Sent -> it.copy(phase = SendPhase.Sent, closed = true)
                HeldEnd.Cancelled -> it.copy(phase = SendPhase.Editing, waiting = 0)
                is HeldEnd.Failed -> it.copy(phase = SendPhase.Editing, waiting = 0, error = sendFailure(end.error, end.code))
                HeldEnd.Unknown -> it.copy(phase = SendPhase.Unknown, waiting = 0, error = ComposeError.SendUnknown)
            }
        }
    }

    /**
     * The screen goes while the send is held or being delivered (it was left after the minute notice, or the system took the
     * screen away): the app goes on asking, and tells the outcome later.
     */
    override fun onCleared() {
        keepNow()
        locals.leave(localId)
        handOver()
    }

    /** What the server's draft cannot tell when it is the way back; the phone's copy has them itself. */
    private fun heldOptions(): ReopenOptions =
        if (heldDraft?.keptId != null) ReopenOptions() else _state.value.let { ReopenOptions(it.highPriority, it.readReceipt, sendKey) }

    internal fun handOver() {
        val id = heldId ?: return
        when (val phase = _state.value.phase) {
            is SendPhase.Held -> watcher?.watch(id, _state.value.subject, startsInMs = phase.secondsLeft * 1_000L, draft = heldDraft, options = heldOptions())
            SendPhase.Delivering ->
                watcher?.watch(id, _state.value.subject, elapsedMs = (System.nanoTime() - watchedAt) / 1_000_000, draft = heldDraft, options = heldOptions())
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
                cameBack()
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

    private fun ComposeUiState.draftBody(from: Identity, ref: DraftRef?) = SaveDraftBody(
        accountId = from.accountId,
        aliasId = from.aliasId,
        to = SaveDraftBodyTo.ListStringValue(allRecipients(RecipientField.To).map { it.email }),
        cc = allRecipients(RecipientField.Cc).map { it.email },
        bcc = allRecipients(RecipientField.Bcc).map { it.email },
        subject = subject,
        body = bodyContent(),
        bodyIsHtml = rich,
        quotedBody = quote?.text?.ifEmpty { null },
        quotedBodyHtml = quote?.html?.ifEmpty { null },
        editedSignature = if (signatureRemoved || signatureInText) "" else null,
        inReplyTo = quote?.inReplyTo,
        references = quote?.references,
        priority = if (highPriority) SaveDraftBody.Priority.HIGH else null,
        readReceipt = if (readReceipt) true else null,
        existingUid = ref?.let { MailSendRescheduleScheduledRequestSendAt.BigDecimalValue(BigDecimal(it.uid)) },
        existingFolder = ref?.folder,
        existingAccountId = ref?.accountId,
        uploadedAttachments = uploadIds().ifEmpty { null },
        forwardedAttachments = forwardedParts().ifEmpty { null },
    )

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
        this is ApiException -> sendFailure(payload?.error, payload?.code)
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

        /** How long leaving waits for the uploads to be deleted; those left go by themselves within a day. */
        const val FREE_MS = 3_000L

        /** How long after a save without an answer its draft may still appear on the server. */
        const val SETTLE_MS = 8_000L

        /** The same while the person waits for something else. */
        const val SETTLE_SHORT_MS = 3_000L
        const val LOOK_AGAIN_MS = 1_500L

        /** From the last change to the phone's copy. */
        const val KEEP_MS = 500L

        /** How long the server has to say what became of a message taken back. */
        const val ASK_MS = 3_000L

        /** An upload lasts 24 hours on the server. */
        const val UPLOAD_LIFE_MS = 23L * 60 * 60 * 1000

        /** A draft of the server is newer by more than what separates its clock from this phone's. */
        const val CLOCKS_APART_MS = 60_000L
        const val MAX_QUOTE_CHARS = 500_000
        const val MAX_SIGNATURE_CHARS = 50_000
        const val SHARED = "share:"
        const val LOCAL_ID = "compose.localId"
        const val OVER = "compose.over"

        val HHMM: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

        // The limit of `AiRunBody.text` (AI_MAX_TEXT).
        const val AI_MAX_TEXT = 50_000
    }
}
