package io.selfhostr.plimail.feature.tasks

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Whether the Tâches tab shows: `tasksEnabled` of the preferences (Réglages > Tâches on the web, off by default).
 * The last answer is kept, so the tab neither jumps in nor out at start; [refresh] asks again whenever the app
 * comes back to the front. An answer that does not arrive (offline) leaves the tab as it was.
 */
@HiltViewModel
class TasksTabViewModel @Inject constructor(
    private val auth: AuthApi,
    private val store: TasksEnabledStore,
) : ViewModel() {
    private val _enabled = MutableStateFlow(store.enabled)
    val enabled: StateFlow<Boolean> = _enabled.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            try {
                val on = auth.authGetPreferences().bodyOrThrow().tasksEnabled == true
                store.enabled = on
                _enabled.value = on
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or signed out: keep the last answer.
            }
        }
    }
}
