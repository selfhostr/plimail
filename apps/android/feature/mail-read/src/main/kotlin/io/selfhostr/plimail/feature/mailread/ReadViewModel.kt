package io.selfhostr.plimail.feature.mailread

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailBulkMoveRequest
import io.selfhostr.plimail.api.models.MailSetReadRequest
import io.selfhostr.plimail.api.models.MailSetStarRequest
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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
import javax.inject.Inject

@HiltViewModel
class ReadViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val mail: MailApi,
    private val downloader: AttachmentDownloader,
    private val thumbnails: ThumbnailDecoder,
    /** The loads a body may make (its image proxy), for the WebView. */
    val bodyResources: BodyResources,
    private val undo: UndoCenter,
) : ViewModel() {
    // The fields of ReadDestination, as navigation stores them.
    private val messageId: String = checkNotNull(savedState.get<String>("messageId")) { "messageId is required" }
    private val threadId: String? = savedState.get<String>("threadId")

    private val _state = MutableStateFlow(ReadUiState(messageId = messageId))
    val state: StateFlow<ReadUiState> = _state.asStateFlow()

    private val _events = Channel<ReadEvent>(Channel.BUFFERED)
    val events: Flow<ReadEvent> = _events.receiveAsFlow()

    private val downloads = mutableMapOf<AttachmentKey, Job>()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            try {
                val detail = mail.mailGetMessage(messageId).bodyOrThrow().toReader()
                // The thread is a bonus: when it fails or lost the message, the message alone is shown.
                val thread = threadId?.let { id ->
                    runCatchingApi { mail.mailGetThread(id).bodyOrThrow().messages.map { it.toReader() } }
                }?.takeIf { list -> list.any { it.id == messageId } }
                    ?.map { if (it.id == messageId) detail.copy(isDraft = it.isDraft) else it }
                    ?: listOf(detail)
                _state.update { it.copy(loading = false, thread = thread, expanded = setOf(messageId)) }
                loadBody(messageId)
                markRead(messageId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toReadError()) }
            }
        }
    }

    /** Folds or unfolds a message of the thread; the opened one stays open. */
    fun toggleExpanded(id: String) {
        if (id == messageId) return
        val open = id !in _state.value.expanded
        _state.update { it.copy(expanded = if (open) it.expanded + id else it.expanded - id) }
        if (open) {
            if (_state.value.bodies[id] !is BodyState.Ready) loadBody(id)
            markRead(id)
        }
    }

    fun toggleDetails(id: String) = _state.update {
        it.copy(detailsOpen = if (id in it.detailsOpen) it.detailsOpen - id else it.detailsOpen + id)
    }

    fun retryBody(id: String) = loadBody(id)

    /** "Afficher": the body again with `remoteImages=1`, through the image proxy. */
    fun showImages(id: String) = loadBody(id, remoteImages = true)

    private fun loadBody(id: String, remoteImages: Boolean = false) {
        val previous = _state.value.bodies[id]
        if (previous !is BodyState.Ready) setBody(id, BodyState.Loading)
        viewModelScope.launch {
            try {
                val body = mail.mailGetBody(id, remoteImages = if (remoteImages) "1" else null).bodyOrThrow().toReader(remoteImages)
                setBody(id, BodyState.Ready(body))
                body.attachments.filter { it.thumbnailable }.forEach { loadThumbnail(id, it) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (previous is BodyState.Ready) notice(ReadNotice.ActionFailed) else setBody(id, BodyState.Failed(e.toReadError()))
            }
        }
    }

    private fun setBody(id: String, body: BodyState) = _state.update { it.copy(bodies = it.bodies + (id to body)) }

    private fun loadThumbnail(id: String, attachment: Attachment) {
        val key = AttachmentKey(id, attachment.part)
        if (key in _state.value.thumbnails) return
        viewModelScope.launch {
            val image = runCatchingApi {
                val body = mail.mailGetAttachmentThumbnail(id, attachment.part, MailApi.PropertySizeMailGetAttachmentThumbnail._128).bodyOrThrow()
                withContext(Dispatchers.IO) { body.use { thumbnails.decode(it.bytes()) } }
            } ?: return@launch
            _state.update { it.copy(thumbnails = it.thumbnails + (key to image)) }
        }
    }

    private fun markRead(id: String) {
        val message = _state.value.thread.firstOrNull { it.id == id } ?: return
        if (message.isRead) return
        updateMessage(id) { it.copy(isRead = true) }
        viewModelScope.launch { runCatchingApi { mail.mailSetRead(id, MailSetReadRequest(read = true)).bodyOrThrow() } }
    }

    private fun updateMessage(id: String, change: (ReaderMessage) -> ReaderMessage) =
        _state.update { s -> s.copy(thread = s.thread.map { if (it.id == id) change(it) else it }) }

    fun toggleFlag() {
        val message = _state.value.message ?: return
        val starred = !message.isStarred
        updateMessage(messageId) { it.copy(isStarred = starred) }
        viewModelScope.launch {
            if (runCatchingApi { mail.mailSetStar(messageId, MailSetStarRequest(starred = starred)).bodyOrThrow() } == null) {
                updateMessage(messageId) { it.copy(isStarred = !starred) }
                notice(ReadNotice.ActionFailed)
            }
        }
    }

    /** Sent at once, then the reader closes; « Annuler » marks it read again. */
    fun markUnread() = act(ReadNotice.ActionFailed) {
        mail.mailSetRead(messageId, MailSetReadRequest(read = false)).bodyOrThrow()
        undo.offer(ToastText(R.string.read_done_unread)) {
            undo.launchQuietly { mail.mailSetRead(messageId, MailSetReadRequest(read = true)).bodyOrThrow() }
        }
        true
    }

    /**
     * Archive, trash and move close the reader at once and are held for the undo window by the app's
     * [UndoCenter] (as the list and the web): the server gets them when « Annuler » is no longer offered, and
     * a refusal comes back as a toast, the reader being gone by then.
     */
    fun archive() = hold(ToastText(R.string.read_done_archived)) {
        val result = mail.mailBulkArchive(MailBulkDeleteRequest(ids = listOf(messageId))).bodyOrThrow()
        when {
            messageId in result.archived -> null
            result.noArchiveFolder.isNotEmpty() -> R.string.read_notice_no_archive
            else -> R.string.read_notice_failed
        }
    }

    fun delete() = hold(ToastText(R.string.read_done_trashed)) {
        try {
            mail.mailDeleteMessage(messageId).bodyOrThrow()
            null
        } catch (e: ApiException) {
            if (e.status != 422) throw e
            R.string.read_notice_no_trash
        }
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

    /** "Déplacer": the folders of the message's account, but its own. */
    fun openMove() {
        val message = _state.value.message ?: return
        _state.update { it.copy(move = MoveSheet()) }
        viewModelScope.launch {
            val folders = runCatchingApi { mail.mailListFolders(message.accountId).bodyOrThrow() }
            _state.update { s ->
                if (s.move == null) return@update s
                if (folders == null) s.copy(move = MoveSheet(failed = true))
                else s.copy(move = MoveSheet(folders.filter { !it.noSelect && it.path != message.folder }.map { FolderChoice(it.path, it.name) }))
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

    /** [send] answers null when done, else the string of why not; an exception is [failure]. */
    private fun hold(text: ToastText, failure: Int = R.string.read_notice_failed, send: suspend () -> Int?) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        undo.hold(text, listOf(messageId)) {
            val problem = try {
                send()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure
            }
            problem?.let { undo.inform(ToastText(it)) }
        }
        _events.trySend(ReadEvent.Close)
    }

    fun compose(mode: ComposeMode) {
        _events.trySend(ReadEvent.Compose(mode, messageId))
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
                downloader.download(id, attachment.part, attachment.filename).collect { progress ->
                    when (progress) {
                        is DownloadProgress.Running -> setDownload(
                            key,
                            DownloadState.Running(progress.total?.takeIf { it > 0 }?.let { (progress.read.toFloat() / it).coerceIn(0f, 1f) }),
                        )
                        is DownloadProgress.Done -> {
                            setDownload(key, DownloadState.Done(progress.file))
                            _events.trySend(ReadEvent.OpenFile(progress.file, attachment.type, share))
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                setDownload(key, DownloadState.Failed)
                notice(ReadNotice.DownloadFailed)
            }
        }
    }

    private fun setDownload(key: AttachmentKey, state: DownloadState) =
        _state.update { it.copy(downloads = it.downloads + (key to state)) }

    /** No app on the phone opens this file or link. */
    fun noApp() = notice(ReadNotice.NoApp)

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    private fun notice(notice: ReadNotice) = _state.update { it.copy(notice = notice) }

    /** Runs an action on the message; `true` from [block] means the message left the folder: close. */
    private fun act(failure: ReadNotice, block: suspend () -> Boolean) {
        if (_state.value.busy) return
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

internal fun Throwable.toReadError(): ReadError = when {
    this is ApiException && status == 404 -> ReadError.NotFound
    this is ApiException && (status == 503 || status == 504) -> ReadError.ServerBusy
    this is IOException -> ReadError.Network
    else -> ReadError.Unknown
}
