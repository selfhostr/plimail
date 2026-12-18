package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import io.selfhostr.plimail.core.ui.ChatFocus
import java.io.File
import javax.inject.Inject

/**
 * A file picked for the next message. It uploads as soon as it is picked ([progress] 0..1), is [uploaded] once the
 * server holds it, and [failed] when that did not work: it must then be removed, or the message cannot go.
 */
data class PendingAttachment(
    val key: Long,
    val uri: String,
    val name: String,
    val mime: String,
    val size: Long,
    val progress: Float = 0f,
    val uploaded: ChatAttachment? = null,
    val failed: Boolean = false,
) {
    val isImage: Boolean get() = mime.startsWith("image/")
    val uploading: Boolean get() = uploaded == null && !failed
}

/** The GIF sheet: the search, its results (the trending ones for an empty search) and where the next page starts. */
data class GifUiState(
    val query: String = "",
    val gifs: List<ChatGif> = emptyList(),
    val loading: Boolean = true,
    val nextOffset: Int? = null,
    val error: ChatError? = null,
)

/** A file downloaded to the cache, for the app that opens it. */
data class DownloadedFile(val file: File, val mime: String, val name: String)

data class ChatThreadUiState(
    val title: String = "",
    val direct: Boolean = false,
    val myId: String? = null,
    /** The other person of a direct message, once known: their photo and status show in the bar. */
    val peerId: String? = null,
    /** Oldest first. */
    val messages: List<ChatMessage> = emptyList(),
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    /** Older messages exist: reading up to the top asks for them. */
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val draft: String = "",
    val sending: Boolean = false,
    val attachments: List<PendingAttachment> = emptyList(),
    val features: ChatFeatures = ChatFeatures(),
    val gif: GifUiState? = null,
    val photos: Map<String, String> = emptyMap(),
    val presence: Map<String, ChatStatus> = emptyMap(),
    /** The members of the conversation by id, for the job title and custom status of the other person. */
    val people: Map<String, ChatMember> = emptyMap(),
    /** The message being edited: the composer holds its text and sending saves it. */
    val editing: String? = null,
    /** The attachment being downloaded to be opened. */
    val opening: String? = null,
    val toOpen: DownloadedFile? = null,
    /** False while a conversation opened from a notification has not said whether it is a group. */
    val kindResolved: Boolean = true,
    /** The load failed and nothing is shown. */
    val error: ChatError? = null,
    /** A send, or an older page, failed: a line over the composer, the draft kept. */
    val notice: ChatError? = null,
) {
    val hasText: Boolean get() = draft.isNotBlank()
    val peer: ChatMember? get() = peerId?.let { people[it] }
    val canSend: Boolean
        get() = if (editing != null) {
            // A message with files may lose its text; any other keeps one.
            (hasText || messages.firstOrNull { it.id == editing }?.attachments?.isNotEmpty() == true) && !sending && draft.trim().length <= TEXT_MAX
        } else {
            (hasText || attachments.isNotEmpty()) && !sending && draft.trim().length <= TEXT_MAX &&
                attachments.none { it.uploading || it.failed } && notice != ChatError.DirectClosed
        }
    val tooLong: Boolean get() = draft.trim().length > TEXT_MAX

    /** Whether the user may edit or delete [message]: their own, not a webhook's, not already deleted. */
    fun canChange(message: ChatMessage): Boolean =
        !message.deleted && !message.webhook && message.authorId != null && message.authorId == myId
    val empty: Boolean get() = !loading && error == null && messages.isEmpty()

    companion object {
        const val TEXT_MAX = 4000
        const val ATTACHMENTS_MAX = 10
    }
}

/**
 * One conversation. The newest page is read on opening and again at each tick of the poll (the app has no chat
 * socket yet), merged by message id, so a reaction put by someone else arrives with the next tick; older pages are
 * read when the list is scrolled to its top. Everything shown is marked read up to the newest message's `seq`.
 * Files upload as they are picked and go with the message; a picked GIF is sent as a message of its link. The user's own
 * messages can be edited (the composer takes the text) and deleted; both are answered by the message as the server holds
 * it. A push for this conversation, swallowed because it is open, asks for a reload at once ([ChatFocus]).
 */
@HiltViewModel
internal class ChatThreadViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ChatRepository,
    private val files: ChatFiles,
    val media: ChatMedia,
) : ViewModel() {
    // The fields of [ChatThreadDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String = checkNotNull(handle["id"])
    private val kind: String = handle["kind"] ?: ""
    internal val conversationId: String get() = id

    private val _state = MutableStateFlow(ChatThreadUiState(title = handle["name"] ?: "", direct = kind == KIND_DIRECT, kindResolved = kind.isNotEmpty()))
    val state: StateFlow<ChatThreadUiState> = _state.asStateFlow()
    private var load: Job? = null
    private var older: Job? = null
    private var gifLoad: Job? = null
    private var markedSeq = 0L
    private var ticks = 0
    private var resolved = false
    private var nextKey = 1L
    private val uploads = HashMap<Long, Job>()
    private var draftBeforeEdit = ""

    init {
        viewModelScope.launch { ChatFocus.refresh.collect { if (it == id) sync() } }
        // The group's page, closed after a rename, leaves the new name for the title.
        viewModelScope.launch { handle.getStateFlow<String?>(RENAMED_KEY, null).collect { name -> if (name != null) _state.update { it.copy(title = name) } } }
    }

    fun sync() = reload(refreshing = false)

    fun refresh() = reload(refreshing = true)

    fun retry() {
        _state.update { it.copy(loading = true, error = null) }
        reload(refreshing = false)
    }

    private fun reload(refreshing: Boolean) {
        load?.cancel()
        load = viewModelScope.launch {
            if (refreshing) _state.update { it.copy(refreshing = true) }
            try {
                val myId = repository.myId()
                val features = repository.features()
                val page = repository.messages(id)
                _state.update {
                    // The first read says whether older messages exist; later ones only add.
                    val first = it.messages.isEmpty()
                    it.copy(
                        myId = myId,
                        features = features,
                        messages = mergeMessages(it.messages, page.messages),
                        hasMore = if (first) page.hasMore else it.hasMore,
                        loading = false,
                        refreshing = false,
                        error = null,
                    )
                }
                markRead()
                // Who is on, who has a photo and what each shows change slowly: one read of the members every few ticks, and on a pull.
                if (ticks++ % DIRECTORY_EVERY == 0 || refreshing) {
                    val directory = repository.directory(id)
                    _state.update { s ->
                        // A direct message's other person is the member who is not the user.
                        val peer = if (s.direct && s.peerId == null) directory.people.keys.firstOrNull { it != myId } else s.peerId
                        s.copy(photos = directory.photos, presence = directory.presence, people = directory.people, peerId = peer)
                    }
                }
                // Only a conversation opened from a notification does not know its kind.
                if (!resolved && kind.isEmpty()) resolveConversation()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(loading = false, refreshing = false, error = if (it.messages.isEmpty()) e.toChatError(ChatError.Load) else null)
                }
            }
        }
    }

    /**
     * The kind of a conversation opened from a notification (which carries its name only), and with it a direct
     * message's other person (for the bar's photo and dot).
     */
    private suspend fun resolveConversation() {
        val c = runCatching { repository.conversations() }.getOrNull()?.firstOrNull { it.id == id } ?: return
        resolved = true
        val peer = c.peer
        _state.update {
            it.copy(
                direct = !c.isTeam,
                kindResolved = true,
                peerId = peer?.id,
                title = if (it.title.isBlank()) c.name else it.title,
                people = if (peer != null) it.people + (peer.id to peer) else it.people,
            )
        }
    }

    /** Older messages, when the list reached its top. */
    fun loadOlder() {
        val s = _state.value
        if (!s.hasMore || s.loadingMore || s.messages.isEmpty() || older?.isActive == true) return
        older = viewModelScope.launch {
            _state.update { it.copy(loadingMore = true, notice = null) }
            try {
                val page = repository.messages(id, before = s.messages.first().seq)
                _state.update { it.copy(messages = mergeMessages(it.messages, page.messages), hasMore = page.hasMore, loadingMore = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loadingMore = false, notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onDraft(value: String) = _state.update { it.copy(draft = value, notice = if (it.notice == ChatError.DirectClosed) it.notice else null) }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    fun send() {
        val s = _state.value
        if (!s.canSend) return
        if (s.editing != null) return saveEdit(s.editing, s.draft.trim())
        val text = s.draft.trim()
        val ids = s.attachments.mapNotNull { it.uploaded?.id }
        val sentKeys = s.attachments.map { it.key }.toSet()
        _state.update { it.copy(sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val message = repository.send(id, text, ids)
                _state.update {
                    // Typing went on while the message left: only the text just sent is cleared.
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(message)),
                        draft = if (it.draft.trim() == text) "" else it.draft,
                        attachments = it.attachments.filterNot { a -> a.key in sentKeys },
                        sending = false,
                        loading = false,
                    )
                }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(sending = false, notice = e.toChatError(ChatError.Send)) }
            }
        }
    }

    // --- Editing and deleting ---

    /** Puts the text of the user's own message in the composer; sending then saves it instead of posting. */
    fun startEdit(messageId: String) {
        val s = _state.value
        val message = s.messages.firstOrNull { it.id == messageId } ?: return
        if (!s.canChange(message) || s.editing == messageId) return
        if (s.editing == null) draftBeforeEdit = s.draft
        _state.update { it.copy(editing = messageId, draft = message.text, notice = null) }
    }

    /** Gives the composer back its draft. */
    fun cancelEdit() {
        if (_state.value.editing == null) return
        _state.update { it.copy(editing = null, draft = draftBeforeEdit, notice = null) }
        draftBeforeEdit = ""
    }

    private fun saveEdit(messageId: String, text: String) {
        _state.update { it.copy(sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val saved = repository.edit(id, messageId, text)
                _state.update {
                    it.copy(messages = mergeMessages(it.messages, listOf(saved)), editing = null, draft = draftBeforeEdit, sending = false)
                }
                draftBeforeEdit = ""
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Edit)
                _state.update {
                    // Deleted meanwhile: nothing left to edit, the composer goes back to its draft.
                    if (error == ChatError.MessageDeleted || error == ChatError.NotAuthor || error == ChatError.Gone) {
                        it.copy(editing = null, draft = draftBeforeEdit, sending = false, notice = error)
                    } else {
                        it.copy(sending = false, notice = error)
                    }
                }
            }
        }
    }

    /** Deletes the user's own message: it stays in the thread as « Message supprimé ». */
    fun deleteMessage(messageId: String) {
        val message = _state.value.messages.firstOrNull { it.id == messageId } ?: return
        if (!_state.value.canChange(message)) return
        viewModelScope.launch {
            try {
                val deleted = repository.delete(id, messageId)
                _state.update {
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(deleted)),
                        editing = if (it.editing == messageId) null else it.editing,
                        draft = if (it.editing == messageId) draftBeforeEdit else it.draft,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = e.toChatError(ChatError.Delete)) }
            }
        }
    }

    // --- Files ---

    /** Files from the Photo Picker or the document picker: each is described, checked against the limits, and uploaded. */
    fun addFiles(uris: List<String>) {
        viewModelScope.launch {
            for (uri in uris) {
                if (_state.value.attachments.size >= ChatThreadUiState.ATTACHMENTS_MAX) {
                    _state.update { it.copy(notice = ChatError.TooMany) }
                    break
                }
                val picked = try {
                    files.describe(uri)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    _state.update { it.copy(notice = ChatError.Attach) }
                    continue
                }
                if (picked.size > _state.value.features.maxAttachmentBytes) {
                    _state.update { it.copy(notice = ChatError.TooLarge) }
                    continue
                }
                val key = nextKey++
                _state.update {
                    it.copy(
                        attachments = it.attachments + PendingAttachment(key, uri, picked.name, picked.mime, picked.size),
                        notice = null,
                    )
                }
                uploads[key] = launch { upload(key, picked) }
            }
        }
    }

    private suspend fun upload(key: Long, picked: PickedFile) {
        try {
            val body = picked.uploadBody { p -> setAttachment(key) { it.copy(progress = p) } }
            val attachment = repository.upload(id, picked.name, body)
            setAttachment(key) { it.copy(uploaded = attachment, progress = 1f) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            setAttachment(key) { it.copy(failed = true) }
            _state.update { it.copy(notice = e.toChatError(ChatError.Attach)) }
        } finally {
            uploads.remove(key)
        }
    }

    private fun setAttachment(key: Long, change: (PendingAttachment) -> PendingAttachment) =
        _state.update { s -> s.copy(attachments = s.attachments.map { if (it.key == key) change(it) else it }) }

    /** Takes a file off the next message: stops its upload, and deletes it from the server once it was there. */
    fun removeAttachment(key: Long) {
        val removed = _state.value.attachments.firstOrNull { it.key == key } ?: return
        uploads.remove(key)?.cancel()
        _state.update { s -> s.copy(attachments = s.attachments.filterNot { it.key == key }, notice = null) }
        removed.uploaded?.let { uploaded ->
            viewModelScope.launch { runCatching { repository.deleteAttachment(id, uploaded.id) } }
        }
    }

    /** A tap on a file of the thread: downloaded to the cache, then [toOpen] says the app can open it. */
    fun open(attachment: ChatAttachment) {
        if (_state.value.opening != null) return
        _state.update { it.copy(opening = attachment.id, notice = null) }
        viewModelScope.launch {
            try {
                val file = media.file(attachment.url, attachment.filename)
                _state.update { it.copy(opening = null, toOpen = DownloadedFile(file, attachment.contentType, attachment.filename)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(opening = null, notice = e.toChatError(ChatError.Open)) }
            }
        }
    }

    fun openHandled(failed: Boolean = false) = _state.update { it.copy(toOpen = null, notice = if (failed) ChatError.Open else it.notice) }

    // --- Reactions ---

    /** Puts the user's [emoji] on a message, or takes it off when it is there: shown at once, then what the server says. */
    fun toggleReaction(messageId: String, emoji: String) {
        val message = _state.value.messages.firstOrNull { it.id == messageId } ?: return
        val on = message.reactions.firstOrNull { it.emoji == emoji }?.me != true
        val before = message.reactions
        setReactions(messageId, applyReaction(before, emoji, on))
        viewModelScope.launch {
            try {
                setReactions(messageId, repository.react(id, messageId, emoji, on))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                setReactions(messageId, before)
                _state.update { it.copy(notice = e.toChatError(ChatError.React)) }
            }
        }
    }

    private fun setReactions(messageId: String, reactions: List<ChatReaction>) =
        _state.update { s -> s.copy(messages = s.messages.map { if (it.id == messageId) it.copy(reactions = reactions) else it }) }

    // --- GIFs ---

    fun openGifs() {
        if (!_state.value.features.gifs) return
        _state.update { it.copy(gif = GifUiState()) }
        searchGifs("")
    }

    fun closeGifs() {
        gifLoad?.cancel()
        _state.update { it.copy(gif = null) }
    }

    /** A new search (an empty one is the trending GIFs). */
    fun searchGifs(query: String) {
        gifLoad?.cancel()
        _state.update { it.copy(gif = (it.gif ?: GifUiState()).copy(query = query, gifs = emptyList(), loading = true, nextOffset = null, error = null)) }
        gifLoad = viewModelScope.launch { readGifs(query, 0) }
    }

    fun moreGifs() {
        val g = _state.value.gif ?: return
        val offset = g.nextOffset ?: return
        if (g.loading || gifLoad?.isActive == true) return
        _state.update { it.copy(gif = g.copy(loading = true)) }
        gifLoad = viewModelScope.launch { readGifs(g.query, offset) }
    }

    private suspend fun readGifs(query: String, offset: Int) {
        try {
            val page = repository.gifs(query, offset)
            _state.update { s ->
                val g = s.gif ?: return@update s
                if (g.query != query) return@update s
                s.copy(gif = g.copy(gifs = g.gifs + page.gifs, nextOffset = page.nextOffset, loading = false, error = null))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { s -> s.copy(gif = s.gif?.copy(loading = false, error = e.toChatError(ChatError.Gifs))) }
        }
    }

    /** A picked GIF goes as a message whose text is its link; the server shows it animated. */
    fun sendGif(gif: ChatGif) {
        if (_state.value.sending) return
        _state.update { it.copy(gif = null, sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val message = repository.send(id, gif.url)
                _state.update { it.copy(messages = mergeMessages(it.messages, listOf(message)), sending = false, loading = false) }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(sending = false, notice = e.toChatError(ChatError.Send)) }
            }
        }
    }

    /** Moves the read mark to the newest message shown; a failure is silent (the next tick tries again). */
    private suspend fun markRead() {
        val last = _state.value.messages.lastOrNull() ?: return
        if (last.order <= markedSeq) return
        try {
            repository.markRead(id, last.seq)
            markedSeq = last.order
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    internal companion object {
        const val POLL_MS = 6_000L
        const val DIRECTORY_EVERY = 5
    }
}
