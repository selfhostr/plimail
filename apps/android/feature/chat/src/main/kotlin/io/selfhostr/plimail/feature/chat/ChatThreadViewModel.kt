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
import javax.inject.Inject

data class ChatThreadUiState(
    val title: String = "",
    val direct: Boolean = false,
    val myId: String? = null,
    /** Oldest first. */
    val messages: List<ChatMessage> = emptyList(),
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    /** Older messages exist: reading up to the top asks for them. */
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val draft: String = "",
    val sending: Boolean = false,
    /** The load failed and nothing is shown. */
    val error: ChatError? = null,
    /** A send, or an older page, failed: a line over the composer, the draft kept. */
    val notice: ChatError? = null,
) {
    val canSend: Boolean get() = draft.isNotBlank() && !sending && draft.trim().length <= TEXT_MAX && notice != ChatError.DirectClosed
    val tooLong: Boolean get() = draft.trim().length > TEXT_MAX
    val empty: Boolean get() = !loading && error == null && messages.isEmpty()

    companion object {
        const val TEXT_MAX = 4000
    }
}

/**
 * One conversation. The newest page is read on opening and again at each tick of the poll (the app has no chat
 * socket yet), merged by message id; older pages are read when the list is scrolled to its top. Everything shown
 * is marked read up to the newest message's `seq`.
 */
@HiltViewModel
internal class ChatThreadViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ChatRepository,
) : ViewModel() {
    // The fields of [ChatThreadDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String = checkNotNull(handle["id"])

    private val _state = MutableStateFlow(
        ChatThreadUiState(title = handle["name"] ?: "", direct = handle.get<String>("kind") == KIND_DIRECT),
    )
    val state: StateFlow<ChatThreadUiState> = _state.asStateFlow()
    private var load: Job? = null
    private var older: Job? = null
    private var markedSeq = 0L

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
                val page = repository.messages(id)
                _state.update {
                    // The first read says whether older messages exist; later ones only add.
                    val first = it.messages.isEmpty()
                    it.copy(
                        myId = myId,
                        messages = mergeMessages(it.messages, page.messages),
                        hasMore = if (first) page.hasMore else it.hasMore,
                        loading = false,
                        refreshing = false,
                        error = null,
                    )
                }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(loading = false, refreshing = false, error = if (it.messages.isEmpty()) e.toChatError(ChatError.Load) else null)
                }
            }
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
        val text = s.draft.trim()
        _state.update { it.copy(sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val message = repository.send(id, text)
                _state.update {
                    // Typing went on while the message left: only the text just sent is cleared.
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(message)),
                        draft = if (it.draft.trim() == text) "" else it.draft,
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
    }
}
