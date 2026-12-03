package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.SystemApi
import io.selfhostr.plimail.api.models.AuthDevice
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class DevicesUiState(
    val devices: List<AuthDevice> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    /** The device the user asked to sign out, waiting for the confirmation. */
    val confirm: AuthDevice? = null,
    val revoking: String? = null,
)

/** Appareils connectés: the phones and tablets signed in with a device token; this one cannot be revoked here. */
@HiltViewModel
class DevicesViewModel @Inject constructor(private val api: AuthApi) : ViewModel() {
    private val _state = MutableStateFlow(DevicesUiState())
    val state: StateFlow<DevicesUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.authListDevices().bodyOrThrow().devices }
                .onSuccess { list -> _state.update { it.copy(devices = list.sortedByDescending { d -> d.current }, loading = false) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

    fun askRevoke(device: AuthDevice) {
        if (!device.current) _state.update { it.copy(confirm = device) }
    }

    fun cancelRevoke() = _state.update { it.copy(confirm = null) }

    fun revoke() {
        val device = _state.value.confirm ?: return
        _state.update { it.copy(confirm = null, revoking = device.id, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.authRevokeDevice(device.id).bodyOrThrow() }
                .onSuccess { _state.update { s -> s.copy(devices = s.devices.filterNot { it.id == device.id }, revoking = null) } }
                .onFailure { e -> _state.update { it.copy(revoking = null, error = e.settingsError) } }
        }
    }
}

data class AboutUiState(
    val appVersion: String = "",
    val server: String = "",
    val serverVersion: String? = null,
    val serverError: Boolean = false,
)

/** À propos: the app's version, the server's (`system.version`) and where the code is. */
@HiltViewModel
class AboutViewModel @Inject constructor(
    private val api: SystemApi,
    sessions: SessionRepository,
) : ViewModel() {
    private val _state = MutableStateFlow(AboutUiState(server = (sessions.state.value as? AuthState.SignedIn)?.session?.serverUrl.orEmpty()))
    val state: StateFlow<AboutUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.systemVersion().bodyOrThrow() }
                .onSuccess { v -> _state.update { it.copy(serverVersion = v.version) } }
                .onFailure { _state.update { it.copy(serverError = true) } }
        }
    }
}
