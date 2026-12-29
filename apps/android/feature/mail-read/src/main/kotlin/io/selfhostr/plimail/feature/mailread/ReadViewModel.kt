package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.feature.maillist.data.kind
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.api.models.MailFolder
import android.util.Log
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MailArchiveThreadsRequest
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailBulkMoveRequest
import io.selfhostr.plimail.api.models.MailLabel
import io.selfhostr.plimail.api.models.MailLabelApplyBody
import io.selfhostr.plimail.api.models.MailSetReadRequest
import io.selfhostr.plimail.api.models.MailSetStarRequest
import io.selfhostr.plimail.api.models.MailThreadInFolder
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.designsystem.parseLabelColor
import io.selfhostr.plimail.core.designsystem.withLabels
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.PromotionsRepository
import io.selfhostr.plimail.feature.maillist.offline.epochMs
import io.selfhostr.plimail.feature.maillist.offline.parts
import io.selfhostr.plimail.feature.maillist.offline.searchText
import io.selfhostr.plimail.feature.maillist.offline.toCachedRow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Instant
import javax.inject.Inject

@HiltViewModel
class ReadViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val mail: MailApi,
    private val accountsApi: AccountsApi,
    private val labelsApi: LabelsApi,
    private val downloader: AttachmentDownloader,
    private val thumbnails: ThumbnailDecoder,
    /** The loads a body may make (its image proxy), for the WebView. */
    val bodyResources: BodyResources,
    private val undo: UndoCenter,
    /** The messages opened before, with their bodies: what the reader shows when the server cannot answer. */
    private val cache: MailCache,
    private val network: NetworkMonitor,
    favicons: FaviconCache? = null,
    /** The lists: they learn here what changed, as they read only their first page again on the way back. */
    private val list: MailRepository? = null,
    private val promotions: PromotionsRepository? = null,
) : ViewModel() {
    /** Where the top line gets the sender's icon (the list's cache: an icon shown there is shown here at once). */
    val favicons: FaviconSource? = favicons
    // The fields of ReadDestination, as navigation stores them.
    private val messageId: String = checkNotNull(savedState.get<String>("messageId")) { "messageId is required" }
    private val threadId: String? = savedState.get<String>("threadId")
    private val unified: Boolean = savedState.get<Boolean>("unified") ?: false

    private val _state = MutableStateFlow(opening())
    val state: StateFlow<ReadUiState> = _state.asStateFlow()

    private val _events = Channel<ReadEvent>(Channel.BUFFERED)
    val events: Flow<ReadEvent> = _events.receiveAsFlow()

    private val downloads = mutableMapOf<AttachmentKey, Job>()
    private val thumbnailsAsked = mutableSetOf<AttachmentKey>()

    /** Messages marked read here: an answer of the server that was on its way does not bring them back as unread. */
    private val markedRead = mutableSetOf<String>()

    /** What the server's bodies said of their sender, which may come before the messages. */
    private val verdicts = mutableMapOf<String, Boolean>()

    init {
        load()
        loadLabels()
        followPromotions()
    }

    private fun followPromotions() {
        val source = promotions ?: return
        viewModelScope.launch { source.state.collect { known -> _state.update { it.copy(promotions = known) } } }
        if (source.state.value == null) viewModelScope.launch { source.refresh() }
    }

    /** « Ce n'est pas une promotion »: back to the inbox, and its sender stays there. */
    fun notPromotion() {
        val message = _state.value.shown ?: return
        val source = promotions ?: return
        if (_state.value.correction?.busy == true || refusedOffline()) return
        viewModelScope.launch {
            val done = source.notPromotion(message.id) ?: return@launch notice(ReadNotice.PromoFailed)
            _state.update { it.copy(correction = PromoCorrection(message.id, done.id, done.moved)) }
            if (done.moved) {
                updateMessage(message.id) { it.copy(folder = "INBOX") }
                list?.goneInReader(listOf(message.id))
                source.refresh()
            }
        }
    }

    fun undoNotPromotion() {
        val correction = _state.value.correction ?: return
        val id = correction.id ?: return
        val source = promotions ?: return
        if (correction.busy || refusedOffline()) return
        _state.update { it.copy(correction = correction.copy(busy = true)) }
        viewModelScope.launch {
            val done = source.undoNotPromotion(id, refile = correction.moved)
            if (done == null) {
                _state.update { it.copy(correction = correction) }
                return@launch notice(ReadNotice.PromoFailed)
            }
            if (done.moved) {
                val account = _state.value.shown?.accountId
                source.state.value?.account(account.orEmpty())?.folder?.let { folder ->
                    updateMessage(correction.shownId) { it.copy(folder = folder) }
                }
                source.refresh()
            }
            _state.update { it.copy(correction = null) }
        }
    }

    /** The first frame: what the list the mail was opened from knows of it. */
    private fun opening(): ReadUiState {
        val row = list?.row(messageId) ?: return ReadUiState(messageId = messageId)
        return ReadUiState(
            messageId = messageId,
            loading = false,
            thread = listOf(row.toReader(list.accounts.value?.firstOrNull { it.id == row.accountId })),
            threadCount = if (threadId != null) row.count else 0,
            labels = list.labels.value.map { it.toOption() },
        )
    }

    private fun MailLabel.toOption() = LabelOption(id, name, parseLabelColor(color))

    /** The user's labels, for the chips and the picker; without them the chips are just left out. */
    private fun loadLabels() {
        viewModelScope.launch {
            val list = runCatchingApi { labelsApi.labelsList().bodyOrThrow().labels } ?: return@launch
            _state.update { s -> s.copy(labels = list.map { it.toOption() }) }
        }
    }

    /**
     * What the phone holds shows at once: the row of the list, then the message and the body it kept. The server is asked
     * for the message, its body and its conversation together, and its answers take the place of what is there.
     */
    fun load() {
        _state.update { it.copy(loading = it.message == null, error = null, threadLoading = threadId != null) }
        viewModelScope.launch {
            val copy = quietly { cache.message(messageId) }
            val kept = copy?.let { quietly { PlimailHttp.json.decodeFromString(MessageDetail.serializer(), it.detail) } }?.toReader()
            if (kept != null) {
                show(kept)
                markRead(messageId)
            }
            val stored = CompletableDeferred<Unit>()
            loadBody(messageId, kept = copy?.body, stored = stored)
            // A bonus: when it fails or lost the message, the message alone is shown.
            val conversation = threadId?.let { id ->
                async { runCatchingApi { mail.mailGetThread(id, unified = if (unified) "true" else null).bodyOrThrow().messages.map { it.toReader() } } }
            }
            try {
                val detail = try {
                    fetchMessage(messageId)
                } finally {
                    stored.complete(Unit)
                }
                show(detail.withVerdict())
                markRead(messageId)
                val others = conversation?.await()?.takeIf { list -> list.any { it.id == messageId } }
                _state.update { s ->
                    // The message as it is now: it may have been read or flagged meanwhile.
                    val mine = s.message ?: detail
                    val thread = others?.map { if (it.id == messageId) mine.copy(isDraft = it.isDraft) else it.keepRead().withVerdict() }
                        // The newest mail on top, as the web lists a conversation.
                        ?.sortedWith(compareByDescending { it.date ?: Instant.MIN })
                    s.copy(threadLoading = false, thread = thread ?: listOf(mine))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                conversation?.cancel()
                val error = e.toReadError()
                // The server's word that it is gone counts, its silence does not when the message is here. Deleted or moved on
                // another device: nothing went wrong, back to the list, which its row has left (fetchMessage).
                if (error == ReadError.NotFound) {
                    _state.update { it.copy(threadLoading = false, busy = true) }
                    undo.inform(ToastText(R.string.read_gone))
                    _events.trySend(ReadEvent.Close)
                    return@launch
                }
                _state.update { s ->
                    when {
                        kept == null -> s.copy(loading = false, threadLoading = false, error = error)
                        else -> s.copy(loading = false, threadLoading = false)
                    }
                }
            }
        }
    }

    /** The opened message, in place of what was shown of it. */
    private fun show(message: ReaderMessage) = _state.update { s ->
        s.copy(loading = false, thread = if (s.message == null) listOf(message) else s.thread.map { if (it.id == messageId) message else it })
    }

    private fun ReaderMessage.keepRead() = if (id in markedRead && !isRead) copy(isRead = true) else this

    private fun ReaderMessage.withVerdict() = verdicts[id]?.let { copy(senderVerified = it) } ?: this

    /** Shows another mail of the conversation (iOS `ThreadStrip`): its body loads and it is marked read. */
    fun select(id: String) {
        if (_state.value.thread.none { it.id == id }) return
        _state.update { it.copy(selected = id.takeIf { id != messageId }) }
        if (_state.value.bodies[id] !is BodyState.Ready) loadBody(id)
        markRead(id)
    }

    /** The mail on screen, which "Répondre" answers. */
    private val shownId: String get() = _state.value.shown?.id ?: messageId

    fun retryBody(id: String) = loadBody(id)

    /** "Afficher": the body again with `remoteImages=1`, through the image proxy. */
    fun showImages(id: String) = loadBody(id, remoteImages = true)

    /** [stored]: done once the message is on the phone, which keeps no body without it. */
    private fun loadBody(id: String, remoteImages: Boolean = false, kept: String? = null, stored: Deferred<Unit>? = null) {
        val previous = _state.value.bodies[id]
        if (previous !is BodyState.Ready) setBody(id, BodyState.Loading)
        viewModelScope.launch {
            if (!remoteImages && previous !is BodyState.Ready) keptBody(id, kept)?.let { showBody(id, it, remoteImages = false) }
            try {
                val gen = cache.generation
                val fetched = mail.mailGetBody(id, remoteImages = if (remoteImages) "1" else null).bodyOrThrow()
                fetched.senderVerified?.let { verdicts[id] = it }
                showBody(id, fetched, remoteImages)
                if (!remoteImages) {
                    stored?.await()
                    keepBody(id, gen, fetched)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                when {
                    previous is BodyState.Ready -> notice(ReadNotice.ActionFailed)
                    // The kept one stays on screen.
                    _state.value.bodies[id] !is BodyState.Ready -> setBody(id, BodyState.Failed(e.toReadError()))
                }
            }
        }
    }

    private fun showBody(id: String, fetched: MessageBody, remoteImages: Boolean) {
        val body = fetched.toReader(remoteImages)
        // The body's verdict is the message's own, said again: when it knows, the row follows.
        fetched.senderVerified?.let { v -> updateMessage(id) { it.copy(senderVerified = v) } }
        // The user asked for the images while the plain body was on its way.
        val shown = (_state.value.bodies[id] as? BodyState.Ready)?.body
        if (shown?.remoteImagesRequested == true && !remoteImages) return
        setBody(id, BodyState.Ready(body))
        body.attachments.filter { it.thumbnailable }.forEach { loadThumbnail(id, it) }
    }

    /** The kept body, [json] when it was read already. */
    private suspend fun keptBody(id: String, json: String?): MessageBody? = quietly {
        (json ?: cache.message(id)?.body)?.let { withContext(Dispatchers.IO) { PlimailHttp.json.decodeFromString(MessageBody.serializer(), it) } }
    }

    /** The server's message, kept on the phone for next time. A message the server no longer has leaves the phone too. */
    private suspend fun fetchMessage(id: String): ReaderMessage {
        val gen = cache.generation
        val detail = try {
            mail.mailGetMessage(id).bodyOrThrow()
        } catch (e: ApiException) {
            if (e.status == 404 && !e.meansNoServer()) {
                quietly { cache.guarded(gen) { cache.remove(listOf(id)) } }
                list?.goneInReader(listOf(id))
            }
            throw e
        }
        quietly {
            val json = PlimailHttp.json.encodeToString(MessageDetail.serializer(), detail)
            cache.guarded(gen) { cache.putMessage(id, detail.accountId, json, detail.toCachedRow(), epochMs(detail.date)) }
        }
        return detail.toReader().keepRead()
    }

    /** The body as first shown, for next time (the remote images, asked for later, are not kept); [gen] is from before it was asked. */
    private suspend fun keepBody(id: String, gen: Int, body: MessageBody) = quietly {
        // A body with its images is megabytes: read through off the main thread.
        val (json, text) = withContext(Dispatchers.IO) { PlimailHttp.json.encodeToString(MessageBody.serializer(), body) to body.searchText() }
        cache.guarded(gen) { cache.putBody(id, json, text, body.parts()) }
    }

    private fun setBody(id: String, body: BodyState) = _state.update { it.copy(bodies = it.bodies + (id to body)) }

    private fun loadThumbnail(id: String, attachment: Attachment) {
        val key = AttachmentKey(id, attachment.part)
        // The kept body names it, then the server's.
        if (key in _state.value.thumbnails || !thumbnailsAsked.add(key)) return
        viewModelScope.launch {
            val image = runCatchingApi {
                val body = mail.mailGetAttachmentThumbnail(id, attachment.part, MailApi.PropertySizeMailGetAttachmentThumbnail._128).bodyOrThrow()
                withContext(Dispatchers.IO) { body.use { thumbnails.decode(it.bytes()) } }
            }
            if (image == null) {
                thumbnailsAsked -= key
                return@launch
            }
            _state.update { it.copy(thumbnails = it.thumbnails + (key to image)) }
        }
    }

    private fun markRead(id: String) {
        val message = _state.value.thread.firstOrNull { it.id == id } ?: return
        if (message.isRead) return
        markedRead += id
        updateMessage(id) { it.copy(isRead = true) }
        viewModelScope.launch { runCatchingApi { mail.mailSetRead(id, MailSetReadRequest(read = true)).bodyOrThrow() } }
    }

    private fun updateMessage(id: String, change: (ReaderMessage) -> ReaderMessage) =
        _state.update { s -> s.copy(thread = s.thread.map { if (it.id == id) change(it) else it }) }

    fun toggleFlag() {
        val message = _state.value.message ?: return
        if (refusedOffline()) return
        val starred = !message.isStarred
        updateMessage(messageId) { it.copy(isStarred = starred) }
        viewModelScope.launch {
            if (undo.awaiting { runCatchingApi { mail.mailSetStar(messageId, MailSetStarRequest(starred = starred)).bodyOrThrow() } } == null) {
                updateMessage(messageId) { it.copy(isStarred = !starred) }
                notice(ReadNotice.ActionFailed)
            } else {
                list?.changedInReader(messageId, starred = starred)
            }
        }
    }

    /** Sent at once, then the reader closes; « Annuler » marks it read again. */
    fun markUnread() = act(ReadNotice.ActionFailed) {
        mail.mailSetRead(messageId, MailSetReadRequest(read = false)).bodyOrThrow()
        list?.changedInReader(messageId, read = false)
        undo.offer(ToastText(R.string.read_done_unread)) {
            undo.launchQuietly {
                mail.mailSetRead(messageId, MailSetReadRequest(read = true)).bodyOrThrow()
                list?.changedInReader(messageId, read = true)
            }
        }
        true
    }

    /**
     * Archive, trash and move close the reader at once and are held for the undo window by the app's
     * [UndoCenter] (as the list and the web): the server gets them when « Annuler » is no longer offered, and
     * a refusal comes back as a toast, the reader being gone by then.
     */
    fun archive() = hold(ToastText(R.string.read_done_archived)) {
        // A conversation goes whole (every mail of it in this folder), not just the mail shown.
        val conversation = conversationInFolder()
        if (conversation != null) {
            val result = mail.mailArchiveThreads(MailArchiveThreadsRequest(listOf(conversation))).bodyOrThrow()
            return@hold when {
                result.threads.firstOrNull()?.let { it.moved.size >= it.ids.size } == true -> null
                result.noArchiveFolder.isNotEmpty() -> R.string.read_notice_no_archive
                else -> R.string.read_notice_failed
            }
        }
        val result = mail.mailBulkArchive(MailBulkDeleteRequest(ids = listOf(messageId))).bodyOrThrow()
        when {
            messageId in result.archived -> null
            result.noArchiveFolder.isNotEmpty() -> R.string.read_notice_no_archive
            else -> R.string.read_notice_failed
        }
    }

    fun delete() = hold(ToastText(R.string.read_done_trashed)) {
        // A conversation goes to the trash with all its mails: a move, never a permanent delete.
        val conversation = conversationInFolder()
        if (conversation != null) {
            return@hold try {
                val result = mail.mailTrashThreads(MailArchiveThreadsRequest(listOf(conversation))).bodyOrThrow()
                if (result.threads.firstOrNull()?.let { it.moved.size >= it.ids.size } == true) null else R.string.read_notice_failed
            } catch (e: ApiException) {
                if (e.status != 422) throw e
                R.string.read_notice_no_trash
            }
        }
        try {
            mail.mailDeleteMessage(messageId).bodyOrThrow()
            null
        } catch (e: ApiException) {
            if (e.status != 422) throw e
            R.string.read_notice_no_trash
        }
    }

    /** The conversation of the opened mail, in the folder it was opened from; null for a single mail. */
    private fun conversationInFolder(): MailThreadInFolder? {
        val message = _state.value.message ?: return null
        return threadId?.let { MailThreadInFolder(threadId = it, folder = message.folder, accountId = message.accountId) }
    }

    /** « Indésirable »: the server moves the message to the account's junk folder, after the undo window. */
    fun markSpam() = hold(ToastText(R.string.read_done_spam)) {
        try {
            mail.mailMarkSpam(messageId).bodyOrThrow()
            null
        } catch (e: ApiException) {
            if (e.status != 422) throw e
            R.string.read_notice_no_junk
        }
    }

    /** « Pas un spam »: the server puts the message back in the inbox of its account, after the undo window. */
    fun markHam() = hold(ToastText(R.string.read_done_not_spam)) {
        mail.mailMarkHam(messageId).bodyOrThrow()
        null
    }

    fun openLabels() {
        if (_state.value.message == null || refusedOffline()) return
        loadLabels()
        _state.update { it.copy(labelSheet = true) }
    }

    fun closeLabels() = _state.update { it.copy(labelSheet = false) }

    /** The chips change at once; the message goes back to what it had when the server refuses. */
    fun applyLabels(add: List<String>, remove: List<String>) {
        _state.update { it.copy(labelSheet = false) }
        val before = _state.value.message?.labelIds ?: return
        if ((add.isEmpty() && remove.isEmpty()) || refusedOffline()) return
        val after = withLabels(before, add, remove)
        updateMessage(messageId) { it.copy(labelIds = after) }
        viewModelScope.launch {
            val result = runCatchingApi {
                labelsApi.labelsApply(MailLabelApplyBody(ids = listOf(messageId), add = add.ifEmpty { null }, remove = remove.ifEmpty { null })).bodyOrThrow()
            }
            if (result == null || result.failed.isNotEmpty()) {
                updateMessage(messageId) { it.copy(labelIds = before) }
                notice(ReadNotice.LabelsFailed)
            } else {
                list?.changedInReader(messageId, labels = after)
            }
        }
    }

    fun askUnsubscribe() {
        if (_state.value.message?.canUnsubscribe != true || refusedOffline()) return
        _state.update { it.copy(confirmUnsubscribe = true) }
    }

    fun dismissUnsubscribe() = _state.update { it.copy(confirmUnsubscribe = false) }

    /** One click when the sender offers it; else the sender's page (or a prepared mail) opens in the phone's app. */
    fun confirmUnsubscribe() {
        _state.update { it.copy(confirmUnsubscribe = false) }
        if (refusedOffline()) return
        viewModelScope.launch {
            val outcome = try {
                mail.mailUnsubscribe(messageId).bodyOrThrow().toOutcome()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice(ReadNotice.ActionFailed)
                return@launch
            }
            when (outcome) {
                is UnsubscribeOutcome.OneClick -> notice(ReadNotice.Unsubscribed)
                // The sender's site is shown before it opens: the question of every link of a mail.
                is UnsubscribeOutcome.Page -> _state.update { it.copy(pendingLink = outcome.url) }
                is UnsubscribeOutcome.Mail -> {
                    val message = _state.value.message ?: return@launch
                    notice(ReadNotice.UnsubscribeMail)
                    val received = (message.to + message.cc).map { it.email } + message.accountEmail
                    _events.trySend(ReadEvent.PrepareMail(outcome.address, message.accountId, received))
                }
                UnsubscribeOutcome.None -> {
                    notice(ReadNotice.UnsubscribeNone)
                    return@launch
                }
            }
            // Done only when the sender's server took the one click: a page or a mail is still to be finished.
            if (outcome == UnsubscribeOutcome.OneClick) updateMessage(messageId) { it.copy(unsubscribed = true) }
        }
    }

    /** "Déplacer": the folders of the message's account, but its own, then those of the user's other accounts. */
    fun openMove() {
        val message = _state.value.message ?: return
        if (refusedOffline()) return
        _state.update { it.copy(move = MoveSheet()) }
        viewModelScope.launch {
            val folders = runCatchingApi { mail.mailListFolders(message.accountId).bodyOrThrow() }
            _state.update { s ->
                if (s.move == null) return@update s
                if (folders == null) s.copy(move = MoveSheet(failed = true))
                else s.copy(move = MoveSheet(folders.filter { !it.noSelect && it.path != message.folder }.map { it.choice() }))
            }
            if (folders == null) return@launch
            // An account whose folders cannot be read is left out rather than hold up the sheet.
            val accounts = runCatchingApi { accountsApi.accountsList().bodyOrThrow() }.orEmpty()
            for (account in accounts.filter { it.enabled != false && it.id != message.accountId }) {
                val others = runCatchingApi { mail.mailListFolders(account.id).bodyOrThrow() }
                    ?.filter { !it.noSelect }?.map { it.choice() }?.takeIf { it.isNotEmpty() } ?: continue
                val entry = AccountFolders(account.id, "${account.name.ifBlank { account.emailAddress }} · ${account.emailAddress}", others)
                _state.update { s -> s.move?.let { s.copy(move = it.copy(others = it.others + entry)) } ?: s }
            }
        }
    }

    fun closeMove() = _state.update { it.copy(move = null) }

    fun moveTo(path: String) {
        _state.update { it.copy(move = null) }
        hold(ToastText(R.string.read_done_moved), failure = R.string.read_notice_move_failed) {
            val result = mail.mailBulkMove(MailBulkMoveRequest(ids = listOf(messageId), folder = path)).bodyOrThrow()
            if (messageId in result.moved) null else R.string.read_notice_move_failed
        }
    }

    /** A folder of another account: five mails a request at most, the server copies, checks, then removes. */
    fun moveToAccount(accountId: String, path: String) {
        _state.update { it.copy(move = null) }
        hold(ToastText(R.string.read_done_moved), failure = R.string.read_notice_move_failed) {
            val outcome = mail.moveToAccount(listOf(messageId), accountId, path)
            when {
                messageId in outcome.moved -> null
                outcome.failed[messageId] in setOf("source_kept", "not_verified") -> R.string.read_notice_move_copied
                else -> R.string.read_notice_move_failed
            }
        }
    }

    /** [send] answers null when done, else the string of why not; an exception is [failure]. */
    private fun hold(text: ToastText, failure: Int = R.string.read_notice_failed, send: suspend () -> Int?) {
        if (_state.value.busy || refusedOffline()) return
        _state.update { it.copy(busy = true) }
        val gen = cache.generation
        // Taken now: the refusal may come when this screen is gone, and says which mail it is about.
        val subject = _state.value.message?.subject.forToast()
        undo.hold(text, listOf(messageId)) {
            val problem = try {
                send()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure
            }
            // It left its folder: the phone does not show it there without a network.
            if (problem == null) {
                quietly { cache.guarded(gen) { cache.remove(listOf(messageId)) } }
                // Before its row stops being hidden.
                if (cache.generation == gen) list?.goneInReader(listOf(messageId))
            }
            // Told at once on screen, else at the next opening.
            problem?.let { undo.tellLater(ToastText(it, subject = subject)) }
        }
        _events.trySend(ReadEvent.Close)
    }

    fun compose(mode: ComposeMode) {
        _events.trySend(ReadEvent.Compose(mode, shownId))
    }

    /** "Ouvrir dans l'éditeur" of the assistant: a reply to this message that opens with [text]. */
    fun replyWith(text: String) {
        _events.trySend(ReadEvent.Compose(ComposeMode.Reply, shownId, text))
    }

    /** A link touched in a body: only web, mail and phone links, and only after the user confirms. */
    fun onLink(url: String) {
        val scheme = url.substringBefore(':', "").lowercase()
        if (scheme !in setOf("http", "https", "mailto", "tel")) return
        _state.update { it.copy(pendingLink = url) }
    }

    fun confirmLink() {
        val url = _state.value.pendingLink ?: return
        _state.update { it.copy(pendingLink = null) }
        _events.trySend(ReadEvent.OpenLink(url))
    }

    fun dismissLink() = _state.update { it.copy(pendingLink = null) }

    /** Downloads the attachment, or opens it (or hands it to the share sheet) when it is already here. */
    fun openAttachment(id: String, attachment: Attachment, share: Boolean = false) {
        val key = AttachmentKey(id, attachment.part)
        val current = _state.value.downloads[key]
        if (current is DownloadState.Done && current.file.isFile) {
            _events.trySend(ReadEvent.OpenFile(current.file, attachment.type, share))
            return
        }
        if (downloads[key]?.isActive == true) return
        setDownload(key, DownloadState.Running(null))
        downloads[key] = viewModelScope.launch {
            try {
                // Kept on the phone: a copy of it is opened, the server is not asked.
                val kept = quietly { cache.attachment(id, attachment.part)?.let { downloader.copyOf(it, id, attachment.part, attachment.filename) } }
                if (kept != null) {
                    setDownload(key, DownloadState.Done(kept))
                    _events.trySend(ReadEvent.OpenFile(kept, attachment.type, share))
                    return@launch
                }
                if (!network.online.value && !downloader.isHere(id, attachment.part, attachment.filename)) throw IOException("no network")
                downloader.download(id, attachment.part, attachment.filename).collect { progress ->
                    when (progress) {
                        is DownloadProgress.Running -> setDownload(
                            key,
                            DownloadState.Running(progress.total?.takeIf { it > 0 }?.let { (progress.read.toFloat() / it).coerceIn(0f, 1f) }),
                        )
                        is DownloadProgress.Done -> {
                            setDownload(key, DownloadState.Done(progress.file))
                            _events.trySend(ReadEvent.OpenFile(progress.file, attachment.type, share))
                            quietly { cache.adoptAttachment(id, attachment.part, progress.file) }
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                setDownload(key, DownloadState.Failed)
                notice(if (e.meansNoServer()) ReadNotice.NotKept else ReadNotice.DownloadFailed)
            }
        }
    }

    private fun setDownload(key: AttachmentKey, state: DownloadState) =
        _state.update { it.copy(downloads = it.downloads + (key to state)) }

    /** No app on the phone opens this file or link. */
    fun noApp() = notice(ReadNotice.NoApp)

    /** An attachment was copied (or not) into the document the user picked. */
    fun saved(ok: Boolean) = notice(if (ok) ReadNotice.Saved else ReadNotice.SaveFailed)

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    private fun notice(notice: ReadNotice) = _state.update { it.copy(notice = notice) }

    /** No network: a change to the message is refused at once rather than queued, and the snackbar says why. */
    private fun refusedOffline(): Boolean {
        if (network.online.value) return false
        notice(ReadNotice.Offline)
        return true
    }

    /** Runs an action on the message; `true` from [block] means the message left the folder: close. */
    private fun act(failure: ReadNotice, block: suspend () -> Boolean) {
        if (_state.value.busy || refusedOffline()) return
        _state.update { it.copy(busy = true) }
        viewModelScope.launch {
            val close = try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice(failure)
                false
            }
            _state.update { it.copy(busy = false) }
            if (close) _events.trySend(ReadEvent.Close)
        }
    }
}

/** The result, or null for an API or network failure (a coroutine cancellation still propagates). */
private suspend fun <T> runCatchingApi(block: suspend () -> T): T? = try {
    block()
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

/** The cache is a convenience: a failure to read or write it is as if nothing was kept. */
private suspend fun <T> quietly(block: suspend () -> T): T? = try {
    block()
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    Log.w("ReadViewModel", "mail cache failed", e)
    null
}

internal fun Throwable.toReadError(): ReadError = when {
    this is ApiException && status == 404 && !meansNoServer() -> ReadError.NotFound
    this is ApiException && (status == 503 || status == 504) -> ReadError.ServerBusy
    meansNoServer() -> ReadError.Network
    else -> ReadError.Unknown
}

private fun MailFolder.choice() = FolderChoice(path, name, delimiter, special = kind() !is FolderKind.Other)
