package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.ZoneId
import javax.inject.Inject

/** `quietHours` of the preferences (shared with the web): no notification between [start] and [end], `HH:mm`. */
data class QuietHours(
    val enabled: Boolean = false,
    val start: String = "22:00",
    val end: String = "07:00",
    /** 0 (Sunday) to 6. */
    val days: List<Int> = (0..6).toList(),
    val timezone: String = ZoneId.systemDefault().id,
)

data class QuietHoursUiState(
    val hours: QuietHours = QuietHours(),
    /** Only a successful read enables the controls: a touch would otherwise save the defaults over the server's. */
    val loaded: Boolean = false,
    val error: SettingsError? = null,
)

interface QuietHoursActions {
    fun setEnabled(on: Boolean) {}
    fun setStart(clock: String) {}
    fun setEnd(clock: String) {}
}

/** Notifications › Heures calmes (iOS NotificationsView): read once, saved whole on each change, with this phone's zone. */
@HiltViewModel
class QuietHoursViewModel @Inject constructor(private val api: AuthApi) : ViewModel(), QuietHoursActions {
    private val _state = MutableStateFlow(QuietHoursUiState())
    val state: StateFlow<QuietHoursUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.authGetPreferences().bodyOrThrow().quietHours }
                .onSuccess { q ->
                    val hours = q?.let { QuietHours(it.enabled, it.start, it.end, it.days.map { d -> d.toInt() }, it.timezone) } ?: QuietHours()
                    _state.update { it.copy(hours = hours, loaded = true) }
                }
                .onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
        }
    }

    override fun setEnabled(on: Boolean) = save { it.copy(enabled = on) }
    override fun setStart(clock: String) = save { it.copy(start = clock) }
    override fun setEnd(clock: String) = save { it.copy(end = clock) }

    private fun save(change: (QuietHours) -> QuietHours) {
        if (!_state.value.loaded) return
        val before = _state.value.hours
        val next = change(before).copy(timezone = ZoneId.systemDefault().id)
        _state.update { it.copy(hours = next, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.authPatchPreferences(mapOf("quietHours" to next.json())).bodyOrThrow() }
                .onFailure { e -> _state.update { it.copy(hours = before, error = e.settingsError) } }
        }
    }
}

internal fun QuietHours.json() = JsonObject(
    mapOf(
        "enabled" to JsonPrimitive(enabled),
        "start" to JsonPrimitive(start),
        "end" to JsonPrimitive(end),
        "days" to JsonArray(days.map { JsonPrimitive(it) }),
        "timezone" to JsonPrimitive(timezone),
    ),
)
