package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import javax.inject.Inject

/** A conversation of the list with its last message, when the server sent one. */
data class ConversationRow(val conversation: ChatConversation, val preview: String? = null)

/**
 * The user's own chat profile: the status they chose ([chosen], null for automatic) and the one the others see
 * ([effective]), whether their calendar's events mean do-not-disturb, and their photo, which shows in the chat only.
 */
data class MyChat(
    val userId: String? = null,
    val chosen: ChatStatus? = null,
    val effective: ChatStatus? = null,
    val calendarDnd: Boolean = true,
    val photo: String? = null,
    /** A change is on its way to the server. */
    val busy: Boolean = false,
    val error: ChatError? = null,
)

data class ChatListUiState(
    val loading: Boolean = true,
    /** A pull on the list: true until the reload ends. */
    val refreshing: Boolean = false,
    val org: ChatOrg? = null,
    /** The user is in no organisation: the screen says how to get into one. */
    val noOrg: Boolean = false,
    /** An organisation admin: the only one who may create a group. */
    val isAdmin: Boolean = false,
    val rows: List<ConversationRow> = emptyList(),
    /** Unread messages over every conversation, as the server counts them (the tab's badge). */
    val unreadTotal: Int = 0,
    val presence: Map<String, ChatStatus> = emptyMap(),
    val photos: Map<String, String> = emptyMap(),
    val mine: MyChat = MyChat(),
    val error: ChatError? = null,
) {
    val teams: List<ConversationRow> get() = rows.filter { it.conversation.isTeam }
    val directs: List<ConversationRow> get() = rows.filter { !it.conversation.isTeam }
    val unread: Int get() = rows.sumOf { it.conversation.unread }
    val empty: Boolean get() = !loading && error == null && !noOrg && rows.isEmpty()
}

/**
 * The list of conversations. The server sends each one's last message and the unread total, so one read of
 * `chat.conversations` fills the list; who is on and who has a photo come alongside, and the user's own status and
 * photo are changed from here.
 */
@HiltViewModel
internal class ChatListViewModel @Inject constructor(
    private val repository: ChatRepository,
    private val strings: ChatStrings,
    private val files: ChatFiles,
    val media: ChatMedia,
) : ViewModel() {
    private val _state = MutableStateFlow(ChatListUiState())
    val state: StateFlow<ChatListUiState> = _state.asStateFlow()
    private var load: Job? = null

    /** The first load, a return to the screen, a tick of the poll: no spinner, the rows stay while it runs. */
    fun sync() = reload(refreshing = false)

    /** The pull on the list. */
    fun refresh() = reload(refreshing = true)

    fun retry() = reload(refreshing = false)

    private fun reload(refreshing: Boolean) {
        load?.cancel()
        load = viewModelScope.launch {
            if (refreshing) _state.update { it.copy(refreshing = true) }
            try {
                val seat = repository.me()
                if (seat.org == null) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, isAdmin = false, rows = emptyList(), error = null) }
                    return@launch
                }
                val (conversations, directory, settings) = coroutineScope {
                    val c = async { repository.conversations() }
                    val d = async { repository.directory() }
                    val p = async { repository.presenceSettingsOrNull() }
                    Triple(c.await(), d.await(), p.await())
                }
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        noOrg = false,
                        org = seat.org,
                        isAdmin = seat.isAdmin,
                        unreadTotal = seat.unreadTotal,
                        error = null,
                        rows = conversations.map { c -> ConversationRow(c, previewFor(c, seat.userId)) },
                        presence = directory.presence,
                        photos = directory.photos,
                        mine = if (it.mine.busy) it.mine else mineFrom(seat.userId, settings, directory, it.mine),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isChatGone()) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, isAdmin = false, rows = emptyList(), error = null) }
                } else {
                    // Rows already shown stay: a failed tick of the poll must not blank the list.
                    _state.update {
                        it.copy(loading = false, refreshing = false, error = if (it.rows.isEmpty()) e.toChatError(ChatError.Load) else null)
                    }
                }
            }
        }
    }

    private fun previewFor(c: ChatConversation, myId: String): String? =
        c.lastMessage?.let { previewOf(it, myId, withAuthor = c.isTeam, you = strings.you) }

    private fun mineFrom(userId: String, settings: ChatPresenceSettings?, directory: ChatDirectory, before: MyChat) = before.copy(
        userId = userId,
        chosen = if (settings != null) ChatStatus.of(settings.status) else before.chosen,
        effective = settings?.effective?.let { ChatStatus.of(it.status) } ?: directory.presence[userId] ?: before.effective,
        calendarDnd = settings?.calendarDnd ?: before.calendarDnd,
        photo = directory.photos[userId],
    )

    /** Chooses what the others see: [status], or null to follow the app being open (« Automatique »). */
    fun setStatus(status: ChatStatus?) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(chosen = status, busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val settings = repository.updatePresence(status, setStatus = true, calendarDnd = null)
                _state.update { it.copy(mine = it.mine.afterSettings(settings)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    /** « Ne pas déranger pendant mes événements ». */
    fun setCalendarDnd(on: Boolean) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(calendarDnd = on, busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val settings = repository.updatePresence(null, setStatus = false, calendarDnd = on)
                _state.update { it.copy(mine = it.mine.afterSettings(settings)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    private fun MyChat.afterSettings(settings: ChatPresenceSettings) = copy(
        chosen = ChatStatus.of(settings.status),
        effective = settings.effective?.let { ChatStatus.of(it.status) } ?: effective,
        calendarDnd = settings.calendarDnd,
        busy = false,
        error = null,
    )

    /** The photo picked at [uri], sent as a JPEG: shown in the chat only. */
    fun setPhoto(uri: String) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val jpeg = files.photoJpeg(uri)
                val profile = repository.uploadPhoto(jpeg.toRequestBody("image/jpeg".toMediaType()))
                _state.update { s -> s.copy(mine = s.mine.copy(photo = profile.photoUrl, busy = false), photos = s.photos.withPhoto(profile)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Photo))) }
            }
        }
    }

    fun removePhoto() {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(busy = true, error = null)) }
        viewModelScope.launch {
            try {
                repository.deletePhoto()
                _state.update { s -> s.copy(mine = s.mine.copy(photo = null, busy = false), photos = s.photos - (s.mine.userId ?: "")) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    fun dismissProfileError() = _state.update { it.copy(mine = it.mine.copy(error = null)) }

    private fun Map<String, String>.withPhoto(profile: ChatProfile): Map<String, String> =
        if (profile.photoUrl != null) this + (profile.userId to profile.photoUrl) else this - profile.userId

    internal companion object {
        const val POLL_MS = 15_000L
    }
}
