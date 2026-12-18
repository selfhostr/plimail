package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.text.Normalizer
import javax.inject.Inject

data class NewDirectUiState(
    /** Everyone of the organisation but the user. */
    val people: List<ChatMember> = emptyList(),
    val query: String = "",
    val loading: Boolean = true,
    /** The person whose conversation is being opened. */
    val opening: String? = null,
    val photos: Map<String, String> = emptyMap(),
    val presence: Map<String, ChatStatus> = emptyMap(),
    val error: ChatError? = null,
    /** Set once the conversation exists: the screen opens it. */
    val opened: ChatConversation? = null,
) {
    val shown: List<ChatMember>
        get() {
            val q = query.fold().trim()
            return if (q.isEmpty()) people else people.filter { q in it.label.fold() || q in it.username.fold() }
        }
}

internal fun String.fold(): String =
    Normalizer.normalize(lowercase(), Normalizer.Form.NFD).replace(Regex("\\p{Mn}+"), "")

/** « Nouveau message »: pick someone of the organisation; the server returns the pair's conversation, new or not. */
@HiltViewModel
internal class NewDirectViewModel @Inject constructor(private val repository: ChatRepository, val media: ChatMedia) : ViewModel() {
    private val _state = MutableStateFlow(NewDirectUiState())
    val state: StateFlow<NewDirectUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun retry() {
        _state.update { it.copy(loading = true, error = null) }
        load()
    }

    private fun load() {
        viewModelScope.launch {
            try {
                val me = repository.myId()
                val members = repository.members().filter { it.id != me }
                // `chat.members` carries each person's photo and status: no other read.
                val directory = ChatDirectory.of(members)
                _state.update {
                    it.copy(people = members.sortedBy { m -> m.label.fold() }, photos = directory.photos, presence = directory.presence, loading = false, error = null)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onQuery(value: String) = _state.update { it.copy(query = value) }

    fun open(member: ChatMember) {
        if (_state.value.opening != null) return
        _state.update { it.copy(opening = member.id, error = null) }
        viewModelScope.launch {
            try {
                val conversation = repository.openDirect(member.id)
                _state.update { it.copy(opening = null, opened = conversation) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(opening = null, error = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun openedHandled() = _state.update { it.copy(opened = null) }
}
