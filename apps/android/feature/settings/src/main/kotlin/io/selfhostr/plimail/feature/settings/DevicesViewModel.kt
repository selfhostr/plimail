package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.api.endpoints.SystemApi
import io.selfhostr.plimail.api.models.AuthDevice
import io.selfhostr.plimail.api.models.AuthSession
import io.selfhostr.plimail.api.models.PushDevice
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.push.PushStore
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** What the user asked to sign out, waiting for the confirmation. */
sealed interface RevokeTarget {
    data class Device(val device: AuthDevice) : RevokeTarget
    data class Session(val session: AuthSession) : RevokeTarget
    data class Push(val device: PushDevice) : RevokeTarget

    /** `auth.revokeOtherSessions`: every browser session and every other device. */
    data object Others : RevokeTarget
}

data class DevicesUiState(
    val devices: List<AuthDevice> = emptyList(),
    val sessions: List<AuthSession> = emptyList(),
    /** The push installs of the account (`push.listDevices`): phones, browsers and tablets that get notifications. */
    val pushDevices: List<PushDevice> = emptyList(),
    /** The id of the push install of this phone, which Réglages > Notifications owns: not removed here. */
    val ownPushId: String? = null,
    val loading: Boolean = true,
    val error: SettingsError? = null,
    val confirm: RevokeTarget? = null,
    /** The id of the device or session being signed out, or [OTHERS] for all the others. */
    val revoking: String? = null,
    /** How many sessions and devices "Déconnecter les autres" ended, shown once it is done. */
    val revokedOthers: Int? = null,
    /** Opened by "Ce n'était pas moi" on the approval screen of a browser sign-in. */
    val afterRefusal: Boolean = false,
) {
    val loaded: Boolean get() = devices.isNotEmpty() || sessions.isNotEmpty() || pushDevices.isNotEmpty()

    /** Anything but this phone that "Déconnecter les autres" would end. */
    val hasOthers: Boolean get() = devices.any { !it.current } || sessions.any { !it.current }

    companion object {
        const val OTHERS = "others"
    }
}

/**
 * Sessions et appareils: the browser sessions (`auth.sessions`) and the app devices (`auth.devices`) of the
 * account. One can be signed out, or all but this phone at once. This phone (and the current browser session,
 * which a phone never is) cannot be revoked here: Se déconnecter does that.
 */
@HiltViewModel
class DevicesViewModel @Inject constructor(
    private val api: AuthApi,
    private val pushApi: PushApi,
    private val pushStore: PushStore,
    handle: SavedStateHandle,
) : ViewModel() {
    private val _state = MutableStateFlow(DevicesUiState(afterRefusal = handle.get<Boolean>("afterRefusal") == true))
    val state: StateFlow<DevicesUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val devices = async { attempt(SettingsError.Load) { api.authListDevices().bodyOrThrow().devices } }
            val sessions = async { attempt(SettingsError.Load) { api.authSessions().bodyOrThrow().sessions } }
            val push = async { attempt(SettingsError.Load) { pushApi.pushListDevices().bodyOrThrow().devices } }
            val d = devices.await()
            val s = sessions.await()
            val p = push.await()
            _state.update {
                it.copy(
                    devices = d.getOrNull()?.sortedByDescending { x -> x.current } ?: it.devices,
                    sessions = s.getOrNull()?.sortedByDescending { x -> x.current } ?: it.sessions,
                    pushDevices = p.getOrNull() ?: it.pushDevices,
                    ownPushId = runCatching { pushStore.read()?.registration?.installId }.getOrNull(),
                    loading = false,
                    error = (d.exceptionOrNull() ?: s.exceptionOrNull() ?: p.exceptionOrNull())?.settingsError,
                )
            }
        }
    }

    fun askRevoke(target: RevokeTarget) {
        val allowed = when (target) {
            is RevokeTarget.Device -> !target.device.current
            is RevokeTarget.Session -> !target.session.current
            is RevokeTarget.Push -> target.device.id != _state.value.ownPushId
            RevokeTarget.Others -> _state.value.hasOthers
        }
        if (allowed && _state.value.revoking == null) _state.update { it.copy(confirm = target) }
    }

    fun cancelRevoke() = _state.update { it.copy(confirm = null) }

    fun revoke() {
        val target = _state.value.confirm ?: return
        val key = when (target) {
            is RevokeTarget.Device -> target.device.id
            is RevokeTarget.Session -> target.session.id
            is RevokeTarget.Push -> target.device.id
            RevokeTarget.Others -> DevicesUiState.OTHERS
        }
        _state.update { it.copy(confirm = null, revoking = key, error = null, revokedOthers = null) }
        viewModelScope.launch {
            when (target) {
                is RevokeTarget.Device -> attempt(SettingsError.Delete) { api.authRevokeDevice(key).bodyOrThrow() }
                    .onSuccess { _state.update { s -> s.copy(devices = s.devices.filterNot { it.id == key }, revoking = null) } }
                    .onFailure(::failed)
                is RevokeTarget.Session -> attempt(SettingsError.Delete) { api.authRevokeSession(key).bodyOrThrow() }
                    .onSuccess { _state.update { s -> s.copy(sessions = s.sessions.filterNot { it.id == key }, revoking = null) } }
                    .onFailure(::failed)
                is RevokeTarget.Push -> attempt(SettingsError.Delete) { pushApi.pushUnregisterDevice(key).bodyOrThrow() }
                    .onSuccess { _state.update { s -> s.copy(pushDevices = s.pushDevices.filterNot { it.id == key }, revoking = null) } }
                    .onFailure(::failed)
                RevokeTarget.Others -> attempt(SettingsError.Delete) { api.authRevokeOtherSessions().bodyOrThrow().revoked.toInt() }
                    .onSuccess { n ->
                        _state.update { s ->
                            s.copy(
                                devices = s.devices.filter { it.current },
                                sessions = s.sessions.filter { it.current },
                                revoking = null,
                                revokedOthers = n,
                            )
                        }
                    }
                    .onFailure(::failed)
            }
        }
    }

    private fun failed(e: Throwable) {
        // A 404: someone else (another screen, the web) signed it out already; the list says what is left.
        _state.update { it.copy(revoking = null, error = e.settingsError) }
        if (e.settingsError == SettingsError.NotFound) load()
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
