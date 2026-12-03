package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class ContactDetailUiState(
    val card: ContactCard? = null,
    val loading: Boolean = true,
    val error: ContactError? = null,
    val confirmDelete: Boolean = false,
    val deleting: Boolean = false,
    /** Set once the contact is gone: the screen goes back to the list. */
    val deleted: Boolean = false,
)

@HiltViewModel
class ContactDetailViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ContactsRepository,
) : ViewModel() {
    // The fields of [ContactDetailDestination], read by name so the JVM tests need no navigation runtime.
    private val source = ContactSource.of(checkNotNull(handle.get<String>("source")))
    private val id: String = checkNotNull(handle["id"])

    private val _state = MutableStateFlow(ContactDetailUiState())
    val state: StateFlow<ContactDetailUiState> = _state.asStateFlow()

    init {
        load()
        viewModelScope.launch { repository.changes.drop(1).collect { _state.value.let { s -> if (!s.deleting && !s.deleted) load() } } }
    }

    fun retry() = load()

    private fun load() {
        viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val book = (source as? ContactSource.Book)?.let { s -> repository.addressBooks().firstOrNull { it.id == s.bookId } }
                val card = repository.get(source, id, book)
                _state.update { it.copy(card = card, loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toContactError(ContactError.Load)) }
            }
        }
    }

    fun askDelete() = _state.update { it.copy(confirmDelete = true, error = null) }

    fun cancelDelete() = _state.update { it.copy(confirmDelete = false) }

    fun delete() {
        val card = _state.value.card ?: return
        _state.update { it.copy(confirmDelete = false, deleting = true, error = null) }
        viewModelScope.launch {
            try {
                repository.delete(card)
                _state.update { it.copy(deleting = false, deleted = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(deleting = false, error = e.toContactError(ContactError.Delete)) }
            }
        }
    }
}
