package io.selfhostr.plimail.feature.chat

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
import javax.inject.Inject

/** A conversation of the list with its last message, when the server sent one. */
data class ConversationRow(val conversation: ChatConversation, val preview: String? = null)

data class ChatListUiState(
    val loading: Boolean = true,
    /** A pull on the list: true until the reload ends. */
    val refreshing: Boolean = false,
    val org: ChatOrg? = null,
    /** The user is in no organisation: the screen says how to get into one. */
    val noOrg: Boolean = false,
    val rows: List<ConversationRow> = emptyList(),
    /** Unread messages over every conversation, as the server counts them (the tab's badge). */
    val unreadTotal: Int = 0,
    val presence: Map<String, ChatStatus> = emptyMap(),
    val photos: Map<String, String> = emptyMap(),
    val error: ChatError? = null,
    /** `chat.me` says `features.rooms`: the list shows the voice rooms section. */
    val roomsEnabled: Boolean = false,
    /** `chat.me` says `createChannels: false` (an external user): no group and no voice room is offered. */
    val canCreateChannels: Boolean = true,
) {
    val teams: List<ConversationRow> get() = rows.filter { it.conversation.isTeam }
    val directs: List<ConversationRow> get() = rows.filter { !it.conversation.isTeam }
    val unread: Int get() = rows.sumOf { it.conversation.unread }
    val empty: Boolean get() = !loading && error == null && !noOrg && rows.isEmpty()
}

/**
 * The list of conversations. The server sends each one's last message and the unread total, so one read of
 * `chat.conversations` fills the list, the peers of the direct messages bringing their photo and status. The user's own profile is
 * [MyProfileViewModel]'s.
 */
@HiltViewModel
internal class ChatListViewModel @Inject constructor(
    private val repository: ChatRepository,
    private val strings: ChatStrings,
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
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), roomsEnabled = false, error = null) }
                    return@launch
                }
                // The direct messages carry their peer's photo and status: one read fills the list.
                val conversations = repository.conversations()
                val directory = ChatDirectory.of(conversations.mapNotNull { it.peer })
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        noOrg = false,
                        org = seat.org,
                        unreadTotal = seat.unreadTotal,
                        roomsEnabled = seat.features.rooms,
                        canCreateChannels = seat.createChannels,
                        error = null,
                        rows = conversations.map { c -> ConversationRow(c, previewFor(c, seat.userId)) },
                        presence = directory.presence,
                        photos = directory.photos,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isChatGone()) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), roomsEnabled = false, error = null) }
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

    internal companion object {
        const val POLL_MS = 15_000L
    }
}
