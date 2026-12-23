package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.ui.share.SkippedFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Somewhere a share can go: a conversation, or a member ([peerId]) who has none yet. */
internal data class ShareTarget(
    val key: String,
    val name: String,
    val isTeam: Boolean,
    val conversationId: String? = null,
    val peerId: String? = null,
    val username: String? = null,
    val photo: String? = null,
    val posts: Boolean = false,
) {
    fun matches(query: String): Boolean = query.isEmpty() || query in name.fold() || (username != null && query in username.fold())
}

/** Every channel and person: the latest conversations first, the hidden ones after them, then who has no conversation yet, by name. */
internal fun shareTargets(conversations: List<ChatConversation>, members: List<ChatMember>, myId: String): List<ShareTarget> {
    val talked = conversations.mapNotNull { it.peer?.id }.toSet()
    val known = conversations
        .sortedWith(compareBy<ChatConversation> { it.hidden }.thenByDescending { it.lastMessageAt.orEmpty() }.thenBy { it.name.fold() })
        .map { c -> ShareTarget("c:${c.id}", c.name, c.isTeam, conversationId = c.id, peerId = c.peer?.id, username = c.peer?.username, photo = c.peer?.photoUrl, posts = c.posts) }
    val others = members.filter { it.id != myId && it.id !in talked }.sortedBy { it.label.fold() }
        .map { ShareTarget("m:${it.id}", it.label, isTeam = false, peerId = it.id, username = it.username, photo = it.photoUrl) }
    return known + others
}

/** What keeps a share from going to a conversation, said next to the button. */
internal enum class ShareProblem { TextTooLong, TooManyFiles, FileTooLarge }

internal data class ShareUiState(
    val loading: Boolean = true,
    val text: String = "",
    val subject: String = "",
    val files: List<SharedFile> = emptyList(),
    val skipped: List<SkippedFile> = emptyList(),
    val query: String = "",
    val targets: List<ShareTarget> = emptyList(),
    val selected: String? = null,
    val maxBytes: Long = Long.MAX_VALUE,
    val error: ChatError? = null,
    /** The user is in no organisation: a mail is the only way. */
    val noOrg: Boolean = false,
) {
    val shown: List<ShareTarget> get() = query.fold().trim().let { q -> targets.filter { it.matches(q) } }
    val target: ShareTarget? get() = targets.firstOrNull { it.key == selected }
    val tooLarge: List<SharedFile> get() = files.filter { it.size > maxBytes }
    val problem: ShareProblem?
        get() = when {
            tooLarge.isNotEmpty() -> ShareProblem.FileTooLarge
            files.size > ChatThreadUiState.ATTACHMENTS_MAX -> ShareProblem.TooManyFiles
            text.toMessage().length > MAX_TEXT -> ShareProblem.TextTooLong
            else -> null
        }
    val canSend: Boolean get() = target != null && problem == null && (text.isNotBlank() || files.isNotEmpty())

    private companion object {
        /** `chat.send`: 4000 characters once trimmed. */
        const val MAX_TEXT = 4000
    }
}

/** How the screen ends: closed, a mail to write, or on its way to a conversation. */
internal sealed interface ShareEnd {
    data object Closed : ShareEnd
    data class Mail(val id: String) : ShareEnd
    data class Chat(val target: ShareTarget) : ShareEnd
}

/** « Partager »: what another app shared, and where it goes. Nothing leaves the phone before « Envoyer ». */
@HiltViewModel
internal class ShareViewModel @Inject constructor(
    private val saved: SavedStateHandle,
    private val repository: ChatRepository,
    private val store: ShareStore,
    private val scheduler: ShareScheduler,
    network: NetworkMonitor,
    val media: ChatMedia,
) : ViewModel() {
    private val id: String = saved.get<String>("id").orEmpty()
    private val _state = MutableStateFlow(ShareUiState())
    val state: StateFlow<ShareUiState> = _state.asStateFlow()
    private val _end = MutableStateFlow<ShareEnd?>(null)
    val end: StateFlow<ShareEnd?> = _end.asStateFlow()

    /** The user finished with this screen (a mail, a conversation, a close), or there is nothing left of the item. */
    private var handedOver = false
    private var unsaved = false
    private var saving: Job? = null
    private var loading: Job? = null

    init {
        val item = store.item(id)
        if (item == null || item.outgoing != null) {
            // Sent or deleted since (the screen came back from the recents).
            handedOver = true
            _end.value = ShareEnd.Closed
        } else {
            _state.update {
                it.copy(
                    text = saved.get<String>(TEXT) ?: item.text.ifBlank { if (item.files.isEmpty()) item.subject else "" },
                    subject = item.subject,
                    files = item.files,
                    skipped = item.skipped,
                    selected = saved.get<String>(TARGET) ?: item.target?.let { t -> "c:$t" },
                )
            }
            showKnown()
            load()
            viewModelScope.launch {
                network.online.collectLatest { online ->
                    // Back online is a moment before a server can be reached: a few tries, then « Réessayer ».
                    var tries = 0
                    while (online && tries++ < TRIES) {
                        loading?.join()
                        if (_state.value.error != ChatError.Network) break
                        if (tries > 1) delay(TRY_AGAIN_MS)
                        load()
                    }
                }
            }
        }
    }

    /** What the phone last read of this account's chat, until the server answers, or instead of it without network. */
    private fun showKnown() {
        val known = repository.known()
        val seat = known.seat?.takeIf { it.org != null } ?: return
        val conversations = known.conversations ?: return
        _state.update { it.copy(targets = shareTargets(conversations, known.members, seat.userId), maxBytes = seat.features.maxAttachmentBytes) }
    }

    fun retry() {
        load()
    }

    private fun load() {
        loading?.cancel()
        _state.update { it.copy(loading = true, error = null) }
        loading = viewModelScope.launch {
            try {
                val me = repository.me()
                if (me.org == null) {
                    _state.update { it.copy(loading = false, noOrg = true, targets = emptyList()) }
                    return@launch
                }
                val targets = shareTargets(repository.conversations(), repository.membersOrNull().orEmpty(), me.userId)
                _state.update { it.copy(loading = false, targets = targets, maxBytes = me.features.maxAttachmentBytes) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Load)
                _state.update { it.copy(loading = false, error = error, targets = if (error == ChatError.Gone) emptyList() else it.targets) }
            }
        }
    }

    fun onText(value: String) {
        // The saved state goes through a system transaction of limited size.
        saved[TEXT] = value.take(SAVED_TEXT)
        _state.update { it.copy(text = value) }
        unsaved = true
        saving?.cancel()
        saving = viewModelScope.launch {
            delay(SAVE_AFTER_MS)
            withContext(Dispatchers.IO) { keepText() }
        }
    }

    /** Next to the files: the screen may open again for the same item, from nothing (a tab changed under it). */
    private fun keepText() {
        unsaved = false
        store.tryUpdate(id) { if (it.outgoing == null) it.copy(text = typed(it)) else it }
    }

    fun onQuery(value: String) = _state.update { it.copy(query = value) }

    fun select(target: ShareTarget) {
        saved[TARGET] = target.key
        _state.update { it.copy(selected = target.key) }
    }

    fun removeFile(file: SharedFile) {
        store.removeFile(id, file.key)
        _state.update { s -> s.copy(files = s.files.filterNot { it.key == file.key }) }
    }

    fun mail() = finish {
        store.update(id) { it.copy(text = typed(it)) }?.let { ShareEnd.Mail(id) }
    }

    fun send() {
        val s = _state.value
        val target = s.target?.takeIf { s.canSend } ?: return
        finish {
            store.update(id) {
                it.copy(text = s.text.toMessage(), outgoing = Outgoing(target.name, target.conversationId, target.peerId))
            }?.let {
                scheduler.send(id)
                ShareEnd.Chat(target)
            }
        }
    }

    /** The user gives it up: the only thing here that deletes it. */
    fun close() {
        if (_end.value != null) return
        handedOver = true
        saving?.cancel()
        store.delete(id)
        _end.value = ShareEnd.Closed
    }

    /** The text as the user left it. The subject shown for want of a text is not one: a mail has it already. */
    private fun typed(item: SharedItem): String = _state.value.text.takeUnless { item.text.isBlank() && it == item.subject }.orEmpty()

    private fun finish(take: () -> ShareEnd?) {
        if (_end.value != null) return
        val end = try {
            take()
        } catch (_: java.io.IOException) {
            // No room left to write it down: it stays on screen, nothing went.
            _state.update { it.copy(error = ChatError.Send) }
            return
        }
        handedOver = true
        saving?.cancel()
        _end.value = end ?: ShareEnd.Closed
    }

    /** The screen went away unfinished (the system took the activity back, a tab changed): the item stays, as it is now. */
    override fun onCleared() {
        if (!handedOver && unsaved) keepText()
    }

    private companion object {
        const val TEXT = "shareText"
        const val TARGET = "shareTarget"
        const val SAVED_TEXT = 20_000
        const val SAVE_AFTER_MS = 500L
        const val TRIES = 6
        const val TRY_AGAIN_MS = 5_000L
    }
}

/** A share on its way to a conversation, for the bar over the app. */
internal data class OutgoingRow(val id: String, val name: String, val progress: Float?, val failure: ShareFailure?, val waiting: Boolean = false)

/** Only those of [owner]: another account's wait for it, unseen. */
internal fun outgoingRows(items: List<SharedItem>, progress: Map<String, Float>, owner: String?): List<OutgoingRow> =
    items.filter { owner != null && it.owner == owner }.mapNotNull { item -> item.outgoing?.let { OutgoingRow(item.id, it.name, progress[item.id], it.failure, it.waiting) } }

@HiltViewModel
internal class ShareOutboxViewModel(
    private val store: ShareStore,
    private val scheduler: ShareScheduler,
    private val repository: ChatRepository,
    progress: ShareProgress,
    auth: StateFlow<AuthState>,
) : ViewModel() {
    @Inject
    constructor(store: ShareStore, scheduler: ShareScheduler, repository: ChatRepository, progress: ShareProgress, sessions: SessionRepository) :
        this(store, scheduler, repository, progress, sessions.state)

    val rows: StateFlow<List<OutgoingRow>> = combine(store.items, progress.sent, auth) { items, sent, a -> outgoingRows(items, sent, a.shareOwner) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, outgoingRows(store.items.value, progress.sent.value, auth.value.shareOwner))

    /** A share the phone could not take, said until [lostSeen]. */
    val lost: StateFlow<Boolean> = store.lost

    fun lostSeen() = store.lostSeen()

    fun retry(id: String) {
        store.tryUpdate(id) { item ->
            // « Peut-être déjà parti »: the user looked and wants it sent, so that doubt is over.
            item.copy(outgoing = item.outgoing?.let { o -> o.copy(failure = null, uploadedAgain = false, cutUploads = 0, attempt = o.attempt.takeIf { o.failure != ShareFailure.Unknown }) })
        } ?: return
        scheduler.send(id, again = true)
    }

    /** Stops it and deletes the copies; the files the server has but no message uses are given back. */
    fun delete(id: String) {
        val item = store.item(id) ?: return
        scheduler.cancel(id)
        store.delete(id)
        val conversationId = item.outgoing?.conversationId ?: return
        viewModelScope.launch {
            item.files.mapNotNull { it.attachmentId }.forEach { file ->
                try {
                    repository.deleteAttachment(conversationId, file)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Best effort: the server drops it after a day.
                }
            }
        }
    }
}
