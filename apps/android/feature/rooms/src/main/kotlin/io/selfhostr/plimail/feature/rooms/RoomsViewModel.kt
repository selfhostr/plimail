package io.selfhostr.plimail.feature.rooms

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

data class RoomsUiState(
    val loading: Boolean = true,
    val rooms: List<ChatRoom> = emptyList(),
    val error: RoomError? = null,
    /** `chatOrder.rooms` of the preferences: the user's own order, the absent ids at the end. */
    val order: List<String> = emptyList(),
    /** A change of hiding the server refused: said over the list, which stays. */
    val notice: RoomError? = null,
) {
    /** The rooms of the list, in the user's order, without what they hid. */
    val shown: List<ChatRoom> get() = RoomsLists.shown(rooms, order)
    val hidden: List<ChatRoom> get() = RoomsLists.hidden(rooms, order)
}

/**
 * The rooms of the chat list: one read of `chat.rooms` at the start, again each time the server's socket says the rooms
 * changed (and on a slow poll, for a network where the socket does not hold). A failed read keeps what is shown.
 */
@HiltViewModel
internal class RoomsViewModel @Inject constructor(
    private val repository: RoomsRepository,
    val events: RoomTicks,
    private val calls: CallManager,
    val photos: RoomPhotos = NoPhotos,
) : ViewModel() {
    private val _state = MutableStateFlow(RoomsUiState())
    val state: StateFlow<RoomsUiState> = _state.asStateFlow()

    /** The room the user is in (or joining), to mark its row. */
    val call: StateFlow<CallState> = calls.state

    fun refresh() {
        viewModelScope.launch {
            try {
                val rooms = repository.rooms()
                val order = repository.roomsOrder()
                _state.update { it.copy(loading = false, rooms = rooms, order = order ?: it.order, error = null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = if (it.rooms.isEmpty()) e.toRoomError(RoomError.Load) else null) }
            }
        }
    }

    /**
     * Takes the room off the list, or puts it back: shown at once, put back with a notice when the server refuses. A
     * call in the room goes on, the call lives in [CallManager] and not in the list.
     */
    fun setHidden(room: ChatRoom, hidden: Boolean) {
        _state.update { s -> s.copy(rooms = s.rooms.map { if (it.id == room.id) it.copy(hidden = hidden) else it }, notice = null) }
        viewModelScope.launch {
            try {
                repository.setHidden(room.id, hidden)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { s -> s.copy(rooms = s.rooms.map { if (it.id == room.id) it.copy(hidden = room.hidden) else it }, notice = e.toRoomError(RoomError.Hide)) }
            }
        }
    }

    fun delete(room: ChatRoom) {
        viewModelScope.launch {
            try {
                repository.delete(room.id)
                _state.update { s -> s.copy(rooms = s.rooms.filterNot { it.id == room.id }) }
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.toRoomError(RoomError.Delete)) }
            }
        }
    }

    fun dismissError() {
        _state.update { it.copy(error = null, notice = null) }
    }

    internal companion object {
        const val POLL_MS = 15_000L
    }
}
