package io.selfhostr.plimail.feature.compose.scheduled

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.core.network.NetworkMonitor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import javax.inject.Inject

/** What the screen asks before going on. */
sealed interface ScheduledDialog {
    val message: ScheduledMessage

    data class PickTime(override val message: ScheduledMessage) : ScheduledDialog

    /** It may have gone already: send it now, or [at] its time, all the same? */
    data class Confirm(override val message: ScheduledMessage, val at: Pair<Instant, ZoneId>? = null) : ScheduledDialog
}

data class ScheduledUiState(
    /** null until the server answered once. */
    val messages: List<ScheduledMessage>? = null,
    val loading: Boolean = true,
    /** The last reading failed; the messages read before stay. */
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** Every account's address, said when there are several. */
    val addresses: Map<String, String> = emptyMap(),
    val busy: Set<String> = emptySet(),
    val dialog: ScheduledDialog? = null,
)

/** « Programmés »: what will leave, when, and what went wrong. */
@HiltViewModel
class ScheduledViewModel @Inject constructor(
    private val repo: ScheduledRepository,
    private val sends: ScheduledSends,
    private val network: NetworkMonitor,
) : ViewModel() {
    private val _state = MutableStateFlow(ScheduledUiState(offline = !network.online.value))
    val state: StateFlow<ScheduledUiState> = _state.asStateFlow()
    private var reading: Job? = null

    init {
        viewModelScope.launch { sends.busy.collect { busy -> _state.update { it.copy(busy = busy) } } }
        viewModelScope.launch { sends.changes.collect { refresh() } }
        viewModelScope.launch {
            network.online.collect { online ->
                _state.update { it.copy(offline = !online) }
                if (online) refresh() else _state.update { it.copy(loading = false) }
            }
        }
    }

    /** The newest question counts: one asked before an action would show what was. */
    fun refresh() {
        reading?.cancel()
        _state.update { it.copy(loading = true) }
        reading = viewModelScope.launch {
            try {
                val messages = repo.list()
                _state.update { it.copy(messages = messages, loading = false, failed = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(loading = false, failed = true) }
                return@launch
            }
            if (_state.value.addresses.isEmpty()) {
                try {
                    val addresses = repo.addresses()
                    _state.update { it.copy(addresses = addresses) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Only a help: the next reading asks again.
                }
            }
        }
    }

    /** While the screen shows: the mails leave by themselves. */
    suspend fun follow() {
        while (true) {
            delay(if (_state.value.messages.orEmpty().any { it.moves(Instant.now()) }) SOON_MS else QUIET_MS)
            if (network.online.value && reading?.isActive != true) refresh()
        }
    }

    fun act(message: ScheduledMessage, action: ScheduledAction) {
        when (action) {
            ScheduledAction.KeepTime -> {
                val at = instantOf(message.sendAt)
                // The screen may have been open for hours.
                if (at != null && isAhead(at, Instant.now())) schedule(message, at, ZoneId.systemDefault()) else pick(message)
            }
            ScheduledAction.ChangeTime -> pick(message)
            ScheduledAction.SendNow -> asking(ScheduledDialog.Confirm(message)) { sends.sendNow(message) }
            ScheduledAction.ToDraft -> sends.toDraft(message)
            ScheduledAction.Cancel, ScheduledAction.Remove -> sends.cancel(message)
            ScheduledAction.Restore -> sends.restore(message)
        }
    }

    private fun pick(message: ScheduledMessage) = _state.update { it.copy(dialog = ScheduledDialog.PickTime(message)) }

    fun schedule(message: ScheduledMessage, at: Instant, zone: ZoneId) {
        dismiss()
        asking(ScheduledDialog.Confirm(message, at to zone)) { sends.reschedule(message, at, zone) }
    }

    private fun asking(question: ScheduledDialog.Confirm, start: () -> Deferred<ScheduledOutcome>) {
        val answer = start()
        viewModelScope.launch { if (answer.await() == ScheduledOutcome.AskFirst) _state.update { it.copy(dialog = question) } }
    }

    fun confirm() {
        val asked = _state.value.dialog as? ScheduledDialog.Confirm ?: return
        dismiss()
        val at = asked.at
        if (at == null) sends.sendNow(asked.message, confirm = true) else sends.reschedule(asked.message, at.first, at.second, confirm = true)
    }

    fun dismiss() = _state.update { it.copy(dialog = null) }

    private companion object {
        const val SOON_MS = 4_000L
        const val QUIET_MS = 30_000L
    }
}
