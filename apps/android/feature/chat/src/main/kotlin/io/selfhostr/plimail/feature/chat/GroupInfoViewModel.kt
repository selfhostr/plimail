package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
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

data class GroupInfoUiState(
    val name: String = "",
    /** The name as the group has it now: [canRename] compares the field with it. */
    val savedName: String = "",
    val myId: String? = null,
    val createdBy: String? = null,
    val admin: Boolean = false,
    /** Members of the group, the user included. */
    val members: List<ChatMember> = emptyList(),
    /** Everyone of the organisation who is not in the group, for adding. */
    val others: List<ChatMember> = emptyList(),
    val query: String = "",
    val loading: Boolean = true,
    val busy: Boolean = false,
    val error: ChatError? = null,
    /** The server has `chat.leaveTeam`. */
    val conversationActions: Boolean = false,
    /** The bot channel: neither left nor deleted. */
    val bots: Boolean = false,
    /** The group was deleted or left: the screen leaves, and the conversation with it. */
    val deleted: Boolean = false,
) {
    /** Only the group's creator or an organisation admin renames, empties or deletes it (`chat_team_manager_required`). */
    val canManage: Boolean get() = admin || (createdBy != null && createdBy == myId)
    val canDelete: Boolean get() = canManage && !bots
    val canLeave: Boolean get() = conversationActions && !bots && !admin
    val cleanName: String get() = name.trim().trimStart('#').trim()
    val canRename: Boolean get() = canManage && !busy && cleanName.isNotEmpty() && cleanName.length <= NAME_MAX && cleanName != savedName

    val shownOthers: List<ChatMember>
        get() {
            val q = query.fold().trim()
            return if (q.isEmpty()) others else others.filter { q in it.label.fold() || q in it.username.fold() }
        }

    companion object {
        const val NAME_MAX = 80
    }
}

/**
 * A group's page: who is in it, and, for its creator or an organisation admin, renaming it, adding and removing people
 * and deleting it. The server decides (`403 chat_team_manager_required`); the screen only shows the controls to those it
 * will accept. A team is its conversation, so the conversation's id is the team's.
 */
@HiltViewModel
internal class GroupInfoViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ChatRepository,
    val media: ChatMedia,
) : ViewModel() {
    private val id: String = checkNotNull(handle["id"])
    private val _state = MutableStateFlow(GroupInfoUiState(name = handle["name"] ?: "", savedName = handle["name"] ?: ""))
    val state: StateFlow<GroupInfoUiState> = _state.asStateFlow()

    init {
        // Deleted or left, here or on another device.
        viewModelScope.launch { repository.gone.collect { gone -> if (gone == id) _state.update { it.copy(busy = false, deleted = true) } } }
        load()
    }

    fun retry() {
        _state.update { it.copy(loading = true, error = null) }
        load()
    }

    private fun load() {
        viewModelScope.launch {
            try {
                val seat = repository.me()
                val conversation = repository.conversations().firstOrNull { it.id == id }
                val members = repository.conversationMembers(id)
                val everyone = repository.members()
                val inside = members.map { it.id }.toSet()
                _state.update {
                    it.copy(
                        myId = seat.userId,
                        admin = seat.isAdmin,
                        conversationActions = seat.features.conversationActions,
                        bots = conversation?.bots == true,
                        createdBy = conversation?.createdBy,
                        savedName = conversation?.name ?: it.savedName,
                        name = if (it.name == it.savedName) conversation?.name ?: it.name else it.name,
                        members = members.sortedBy { m -> m.label.fold() },
                        others = everyone.filter { m -> m.id !in inside }.sortedBy { m -> m.label.fold() },
                        loading = false,
                        error = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onName(value: String) = _state.update { it.copy(name = value.take(GroupInfoUiState.NAME_MAX + 20), error = null) }

    fun onQuery(value: String) = _state.update { it.copy(query = value) }

    fun dismissError() = _state.update { it.copy(error = null) }

    fun rename() {
        val s = _state.value
        if (!s.canRename) return
        change(ChatError.TeamEdit) { repository.updateTeam(id, name = s.cleanName) }
    }

    fun add(member: ChatMember) {
        val s = _state.value
        if (!s.canManage || s.busy) return
        change(ChatError.TeamEdit) { repository.updateTeam(id, memberIds = (s.members.map { it.id } + member.id).distinct()) }
    }

    fun remove(member: ChatMember) {
        val s = _state.value
        // Taking oneself out would leave the group's page for a conversation the user no longer sees.
        if (!s.canManage || s.busy || member.id == s.myId) return
        change(ChatError.TeamEdit) { repository.updateTeam(id, memberIds = s.members.map { it.id }.filter { it != member.id }) }
    }

    private fun change(fallback: ChatError, call: suspend () -> ChatTeam) {
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                val team = call()
                _state.update { it.copy(savedName = team.name, name = team.name, busy = false) }
                // The answer holds only ids: read the people again, with their photo and status.
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.toChatError(fallback)) }
            }
        }
    }

    fun delete() {
        if (_state.value.canDelete) end(ConversationEnd.Delete) { repository.deleteTeam(id) }
    }

    fun leave() {
        if (_state.value.canLeave) end(ConversationEnd.Leave) { repository.leaveTeam(id) }
    }

    private fun end(end: ConversationEnd, call: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                call()
                _state.update { it.copy(busy = false, deleted = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.toChatError(end.failure)) }
            }
        }
    }
}
