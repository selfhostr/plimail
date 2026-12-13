package io.selfhostr.plimail.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.network.isReady
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Whether the assistant is offered to this user, the same rule as the composer's (`ai.getSettings`: turned on, and
 * an account that can run). Nothing of the assistant shows until it says yes: the tab, the reader's entry.
 */
@HiltViewModel
class AssistantGate @Inject constructor(private val repo: AssistantRepository) : ViewModel() {
    private val _ready = MutableStateFlow(false)
    val ready: StateFlow<Boolean> = _ready.asStateFlow()
    private var job: Job? = null

    /** Asks again (sign-in, back to the foreground): a settings change on another device shows up. A failed ask keeps the last answer. */
    fun refresh() {
        job?.cancel()
        job = viewModelScope.launch {
            try {
                _ready.value = repo.settings().isReady()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or the route is missing: what was known stays, the first time it is "not offered".
            }
        }
    }

    /** Signed out: the next user starts without an assistant. */
    fun reset() {
        job?.cancel()
        _ready.value = false
    }
}
