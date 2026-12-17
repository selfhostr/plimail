package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** A conversation of the list with its last message, when the phone has read it. */
data class ConversationRow(val conversation: ChatConversation, val preview: String? = null)

data class ChatListUiState(
    val loading: Boolean = true,
    /** A pull on the list: true until the reload ends. */
    val refreshing: Boolean = false,
    val org: ChatOrg? = null,
    /** The user is in no organisation: the screen says how to get into one. */
    val noOrg: Boolean = false,
    val rows: List<ConversationRow> = emptyList(),
    val error: ChatError? = null,
) {
    val teams: List<ConversationRow> get() = rows.filter { it.conversation.isTeam }
    val directs: List<ConversationRow> get() = rows.filter { !it.conversation.isTeam }
    val unread: Int get() = rows.sumOf { it.conversation.unread }
    val empty: Boolean get() = !loading && error == null && !noOrg && rows.isEmpty()
}

/**
 * The list of conversations. The API sends no last message, so the line under each name is read with one
 * `chat.messages` (limit 1) per conversation, and again only when `lastMessageAt` moved.
 */
@HiltViewModel
internal class ChatListViewModel @Inject constructor(
    private val repository: ChatRepository,
    private val strings: ChatStrings,
) : ViewModel() {
    private val _state = MutableStateFlow(ChatListUiState())
    val state: StateFlow<ChatListUiState> = _state.asStateFlow()
    private var load: Job? = null

    /** `lastMessageAt` the preview of a conversation was read for. */
    private val previews = HashMap<String, Pair<String?, String?>>()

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
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), error = null) }
                    return@launch
                }
                val conversations = repository.conversations()
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        noOrg = false,
                        org = seat.org,
                        error = null,
                        rows = conversations.map { c -> ConversationRow(c, previewFor(c)) },
                    )
                }
                readPreviews(conversations, seat.userId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isChatGone()) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), error = null) }
                } else {
                    // Rows already shown stay: a failed tick of the poll must not blank the list.
                    _state.update {
                        it.copy(loading = false, refreshing = false, error = if (it.rows.isEmpty()) e.toChatError(ChatError.Load) else null)
                    }
                }
            }
        }
    }

    private fun previewFor(c: ChatConversation): String? = previews[c.id]?.takeIf { it.first == c.lastMessageAt }?.second

    private suspend fun readPreviews(conversations: List<ChatConversation>, myId: String) {
        val stale = conversations.filter { it.lastMessageAt != null && previews[it.id]?.first != it.lastMessageAt }
        if (stale.isEmpty()) return
        val read = coroutineScope {
            stale.chunked(PARALLEL).flatMap { batch ->
                batch.map { c ->
                    async {
                        val message = runCatching { repository.messages(c.id, limit = 1).messages.lastOrNull() }.getOrNull()
                        c to message?.let { previewOf(it, myId, withAuthor = c.isTeam, you = strings.you) }
                    }
                }.awaitAll()
            }
        }
        read.forEach { (c, text) -> if (text != null) previews[c.id] = c.lastMessageAt to text }
        _state.update { s -> s.copy(rows = s.rows.map { it.copy(preview = previewFor(it.conversation)) }) }
    }

    internal companion object {
        const val PARALLEL = 6
        const val POLL_MS = 15_000L
    }
}
