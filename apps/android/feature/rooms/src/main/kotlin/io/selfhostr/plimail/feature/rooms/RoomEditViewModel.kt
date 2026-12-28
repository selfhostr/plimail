package io.selfhostr.plimail.feature.rooms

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
import java.text.Normalizer
import javax.inject.Inject

data class RoomEditUiState(
    /** Null: a room being made. */
    val roomId: String? = null,
    val loading: Boolean = true,
    val name: String = "",
    val access: RoomAccess = RoomAccess.Org,
    val limitText: String = "",
    val people: List<RoomMember> = emptyList(),
    val picked: Set<String> = emptySet(),
    val query: String = "",
    val saving: Boolean = false,
    val error: RoomError? = null,
    val showErrors: Boolean = false,
    val canManage: Boolean = true,
    /** Saved or deleted: the screen closes. */
    val done: Boolean = false,
) {
    val editing: Boolean get() = roomId != null
    val cleanName: String get() = name.trim()

    /** The limit as typed: null for none, [LIMIT_INVALID] for what is not a number of 2 to 50. */
    val limit: Int?
        get() = limitText.trim().takeIf { it.isNotEmpty() }?.let { text -> text.toIntOrNull()?.takeIf { it in ROOM_LIMIT_MIN..ROOM_LIMIT_MAX } ?: LIMIT_INVALID }
    val limitInvalid: Boolean get() = limit == LIMIT_INVALID
    val nameInvalid: Boolean get() = cleanName.isEmpty() || cleanName.length > ROOM_NAME_MAX
    val canSave: Boolean get() = !loading && !saving && canManage && !nameInvalid && !limitInvalid

    val shown: List<RoomMember>
        get() {
            val q = query.fold().trim()
            return if (q.isEmpty()) people else people.filter { q in it.label.fold() || q in it.username.fold() }
        }

    companion object {
        const val LIMIT_INVALID = -1
    }
}

private fun String.fold(): String = Normalizer.normalize(lowercase(), Normalizer.Form.NFD).filter { it.category != CharCategory.NON_SPACING_MARK }

/** The dialog of a room: its name, who gets in, the members it opens to, its limit. Creating, editing and deleting. */
@HiltViewModel
internal class RoomEditViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val repository: RoomsRepository,
) : ViewModel() {
    // The argument of RoomEditDestination, under its property's name in the handle (Navigation puts it there).
    private val roomId: String? = savedStateHandle["roomId"]
    private val _state = MutableStateFlow(RoomEditUiState(roomId = roomId))
    val state: StateFlow<RoomEditUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            try {
                val people = runCatching { repository.members() }.getOrDefault(emptyList())
                val room = roomId?.let { id -> repository.rooms().firstOrNull { it.id == id } ?: throw RoomGone() }
                _state.update { s ->
                    s.copy(
                        loading = false,
                        people = people,
                        name = room?.name ?: s.name,
                        access = room?.accessKind ?: s.access,
                        limitText = room?.limit?.toString() ?: s.limitText,
                        picked = room?.memberIds?.toSet() ?: s.picked,
                        canManage = room?.canManage ?: true,
                        error = if (room != null && !room.canManage) RoomError.ManagerRequired else null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: RoomGone) {
                _state.update { it.copy(loading = false, error = RoomError.Gone) }
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toRoomError(RoomError.Load)) }
            }
        }
    }

    private class RoomGone : Exception()

    fun onName(value: String) = _state.update { it.copy(name = value.take(ROOM_NAME_MAX + 20), error = null) }
    fun onAccess(value: RoomAccess) = _state.update { it.copy(access = value, error = null) }
    fun onLimit(value: String) = _state.update { it.copy(limitText = value.filter(Char::isDigit).take(3), error = null) }
    fun onQuery(value: String) = _state.update { it.copy(query = value) }

    fun toggle(member: RoomMember) = _state.update {
        it.copy(picked = if (member.id in it.picked) it.picked - member.id else it.picked + member.id)
    }

    fun save() {
        val s = _state.value
        if (s.saving) return
        if (!s.canSave) {
            _state.update { it.copy(showErrors = true) }
            return
        }
        _state.update { it.copy(saving = true, error = null) }
        val limit = s.limit
        viewModelScope.launch {
            try {
                val members = s.picked.toList()
                if (roomId == null) repository.create(s.cleanName, s.access, members, limit) else repository.update(roomId, s.cleanName, s.access, members, limit)
                _state.update { it.copy(saving = false, done = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, error = e.toRoomError(RoomError.Save)) }
            }
        }
    }

    fun delete() {
        val id = roomId ?: return
        if (_state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                repository.delete(id)
                _state.update { it.copy(saving = false, done = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, error = e.toRoomError(RoomError.Delete)) }
            }
        }
    }
}
