package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.PreferencesJsonApi
import io.selfhostr.plimail.core.network.NotificationPlaces
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject

data class ChatDefaultUiState(
    /** `chatNotifications` as the server holds it; null until it has been read (the switches stay off and disabled). */
    val choice: String? = null,
    val saving: Boolean = false,
    val error: SettingsError? = null,
)

interface ChatDefaultActions {
    fun setPlace(place: NotifyPlace, on: Boolean) {}
}

/**
 * Notifications › Messagerie › Par défaut (`chatNotifications` of the preferences, shared with the web): where the
 * conversations that have no choice of their own notify (specs/api/chat.md, Mute and hide). The server moves those
 * conversations with it; this screen only writes the default.
 */
@HiltViewModel
class ChatDefaultViewModel @Inject constructor(private val api: AuthApi, private val json: PreferencesJsonApi) : ViewModel(), ChatDefaultActions {
    private val _state = MutableStateFlow(ChatDefaultUiState())
    val state: StateFlow<ChatDefaultUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            attempt(SettingsError.Load) { read() }
                .onSuccess { c -> _state.update { it.copy(choice = c) } }
                .onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
        }
    }

    /**
     * What the server holds now: absent means `all` (auth.md, patchPreferences). Read as plain JSON, the generated
     * `Preferences` model drops the key.
     */
    private suspend fun read(): String =
        NotificationPlaces.known((json.get()["chatNotifications"] as? JsonPrimitive)?.takeIf { it.isString }?.content) ?: NotificationPlaces.ALL

    /**
     * One half of the default. The preferences are read again first and the other half comes from what the server
     * holds now, so that what was changed meanwhile on the computer is not written back over.
     */
    override fun setPlace(place: NotifyPlace, on: Boolean) {
        val shown = _state.value.choice ?: return
        if (_state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            var held = shown
            attempt(SettingsError.Save) {
                held = read()
                val next = place.apply(held, on)
                _state.update { it.copy(choice = next) }
                api.authPatchPreferences(mapOf("chatNotifications" to JsonPrimitive(next))).bodyOrThrow()
            }
                .onFailure { e -> _state.update { it.copy(choice = held, error = e.settingsError) } }
            _state.update { it.copy(saving = false) }
        }
    }
}
