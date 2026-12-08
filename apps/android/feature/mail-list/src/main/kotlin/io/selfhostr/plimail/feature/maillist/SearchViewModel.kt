package io.selfhostr.plimail.feature.maillist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.feature.maillist.data.SearchRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class SearchUiState(
    val query: String = "",
    val results: List<MessageItem> = emptyList(),
    /** A search was made for [query] and answered (an empty list is then « aucun résultat »). */
    val searched: Boolean = false,
    val loading: Boolean = false,
    val loadingMore: Boolean = false,
    val endReached: Boolean = true,
    /** The search failed: shown instead of a list that would look like « no result ». */
    val failed: Boolean = false,
)

@HiltViewModel
class SearchViewModel @Inject constructor(
    private val repo: SearchRepository,
    private val clock: MailClock,
) : ViewModel() {
    private val _state = MutableStateFlow(SearchUiState())
    val state: StateFlow<SearchUiState> = _state.asStateFlow()
    private var job: Job? = null

    /** The text changed: the search runs when typing pauses, and a newer text drops the older search. */
    fun onQuery(text: String) {
        job?.cancel()
        val query = text.trim()
        if (query.length < MIN_LENGTH) {
            _state.value = SearchUiState(query = text)
            return
        }
        _state.update { it.copy(query = text, loading = true, failed = false) }
        job = viewModelScope.launch {
            delay(DEBOUNCE_MS)
            run(query)
        }
    }

    /** The keyboard's search key: no wait. */
    fun submit() {
        val text = _state.value.query
        val query = text.trim()
        if (query.length < MIN_LENGTH) return
        job?.cancel()
        _state.update { it.copy(loading = true, failed = false) }
        job = viewModelScope.launch { run(query) }
    }

    fun loadMore() {
        val s = _state.value
        if (s.loading || s.loadingMore || s.endReached || !s.searched) return
        val query = s.query.trim()
        val offset = s.results.size
        _state.update { it.copy(loadingMore = true) }
        job = viewModelScope.launch {
            try {
                val page = repo.messages(query, offset)
                val now = clock.now()
                _state.update { cur ->
                    val known = cur.results.mapTo(HashSet()) { it.id }
                    cur.copy(
                        results = cur.results + page.rows.filter { it.id !in known }.map { it.toItem(now, unified = true) },
                        endReached = !page.more,
                        loadingMore = false,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(loadingMore = false) }
            }
        }
    }

    private suspend fun run(query: String) {
        try {
            val page = repo.messages(query)
            val now = clock.now()
            _state.update {
                it.copy(
                    results = page.rows.map { row -> row.toItem(now, unified = true) },
                    searched = true,
                    loading = false,
                    endReached = !page.more,
                    failed = false,
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            _state.update { it.copy(results = emptyList(), searched = false, loading = false, failed = true) }
        }
    }

    private companion object {
        const val MIN_LENGTH = 2
        const val DEBOUNCE_MS = 350L
    }
}
