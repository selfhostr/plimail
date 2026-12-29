package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.auth.MoveResumer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class ContactsListUiState(
    val query: String = "",
    val filter: ContactFilter = ContactFilter.All,
    val books: List<AddressBookInfo> = emptyList(),
    val groups: List<Pair<String, List<ContactSummary>>> = emptyList(),
    val total: Int = 0,
    /** More contacts match than the list holds (500 from the server's contacts, 5000 from a book). */
    val truncated: Boolean = false,
    val loading: Boolean = true,
    /** A pull on the list reloads it: true until that load ends. */
    val refreshing: Boolean = false,
    val error: ContactError? = null,
) {
    val empty: Boolean get() = !loading && error == null && groups.isEmpty()
}

@HiltViewModel
class ContactsListViewModel @Inject constructor(
    private val repository: ContactsRepository,
    private val told: ContactNotices = ContactNotices(),
    private val resumer: MoveResumer? = null,
) : ViewModel() {
    val notices: StateFlow<List<ContactNotice>> = told.all

    private val _state = MutableStateFlow(ContactsListUiState())
    val state: StateFlow<ContactsListUiState> = _state.asStateFlow()
    private var load: Job? = null

    init {
        viewModelScope.launch {
            try {
                val books = repository.addressBooks()
                _state.update { it.copy(books = books) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Without the address books the server's own contacts still show.
            }
        }
        reload(debounce = false)
        viewModelScope.launch { repository.changes.drop(1).collect { reload(debounce = false) } }
    }

    fun onQuery(value: String) {
        _state.update { it.copy(query = value) }
        reload(debounce = true)
    }

    fun onFilter(filter: ContactFilter) {
        if (filter == _state.value.filter) return
        _state.update { it.copy(filter = filter, groups = emptyList()) }
        reload(debounce = false)
    }

    fun dismissNotice(notice: ContactNotice) = told.dismiss(notice)

    /** « Abandonner », confirmed; or the end of a notice that nothing was moved. */
    fun discard(notice: ContactNotice) {
        val id = notice.move ?: return
        viewModelScope.launch {
            resumer?.discard(id)
        }
    }

    fun retry() = reload(debounce = false)

    /** The pull on the list. */
    fun refresh() {
        _state.update { it.copy(refreshing = true) }
        repository.pulled()
        reload(debounce = false)
    }

    /** The search runs on the server as the user types, after a short pause; a newer search cancels the older. */
    private fun reload(debounce: Boolean) {
        load?.cancel()
        load = viewModelScope.launch {
            if (debounce) delay(SEARCH_DELAY_MS)
            _state.update { it.copy(loading = true, error = null) }
            val current = _state.value
            try {
                val page = repository.list(current.filter, current.query)
                _state.update {
                    it.copy(
                        groups = groupByLetter(page.contacts),
                        total = page.total,
                        truncated = page.truncated,
                        loading = false,
                        refreshing = false,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, refreshing = false, error = e.toContactError(ContactError.Load)) }
            }
        }
    }

    internal companion object {
        const val SEARCH_DELAY_MS = 300L
    }
}
