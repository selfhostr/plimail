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
import javax.inject.Inject

data class NewGroupUiState(
    /** Everyone of the organisation but the user. */
    val people: List<ChatMember> = emptyList(),
    val name: String = "",
    val query: String = "",
    /** The ids picked, in the order they were picked (the chips). */
    val picked: List<String> = emptyList(),
    val loading: Boolean = true,
    val creating: Boolean = false,
    val photos: Map<String, String> = emptyMap(),
    val presence: Map<String, ChatStatus> = emptyMap(),
    val error: ChatError? = null,
    /** Set once the group exists: the screen opens its conversation. */
    val created: ChatTeam? = null,
) {
    val shown: List<ChatMember>
        get() {
            val q = query.fold().trim()
            return if (q.isEmpty()) people else people.filter { q in it.label.fold() || q in it.username.fold() }
        }
    val chips: List<ChatMember> get() = picked.mapNotNull { id -> people.firstOrNull { it.id == id } }
    val cleanName: String get() = name.trim().trimStart('#').trim()
    val canCreate: Boolean get() = cleanName.isNotEmpty() && cleanName.length <= NAME_MAX && picked.isNotEmpty() && !creating

    companion object {
        const val NAME_MAX = 80
    }
}

/**
 * « Nouveau groupe »: a name and several people of the organisation, picked from a searchable list and shown as chips.
 * The server lets only an organisation admin create a team (`403 chat_admin_required`), so the list screen offers
 * this only to one; the answer is still handled here. The group's conversation is the team itself.
 */
@HiltViewModel
internal class NewGroupViewModel @Inject constructor(private val repository: ChatRepository, val media: ChatMedia) : ViewModel() {
    private val _state = MutableStateFlow(NewGroupUiState())
    val state: StateFlow<NewGroupUiState> = _state.asStateFlow()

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
                _state.update { it.copy(people = members.sortedBy { m -> m.label.fold() }, loading = false, error = null) }
                val directory = repository.directory()
                _state.update { it.copy(photos = directory.photos, presence = directory.presence) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onName(value: String) = _state.update { it.copy(name = value.take(NewGroupUiState.NAME_MAX + 20), error = null) }

    fun onQuery(value: String) = _state.update { it.copy(query = value) }

    /** Picks the person, or takes them off when they are already picked. */
    fun toggle(member: ChatMember) = _state.update {
        it.copy(picked = if (member.id in it.picked) it.picked - member.id else it.picked + member.id, error = null)
    }

    fun create() {
        val s = _state.value
        if (!s.canCreate) return
        _state.update { it.copy(creating = true, error = null) }
        viewModelScope.launch {
            try {
                // The creator is a member of their own group.
                val me = repository.myId()
                val team = repository.createTeam(s.cleanName, listOf(me) + s.picked)
                _state.update { it.copy(creating = false, created = team) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(creating = false, error = e.toChatError(ChatError.Create)) }
            }
        }
    }

    fun createdHandled() = _state.update { it.copy(created = null) }
}
