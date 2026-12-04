package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.LockSettings
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.net.URI
import javax.inject.Inject

data class SettingsUiState(
    val username: String = "",
    val server: String = "",
    /** Null until the server answered (the row then shows no value rather than a wrong one). */
    val accountCount: Int? = null,
    val notifiedCount: Int? = null,
    val deviceCount: Int? = null,
    val theme: ThemeMode = ThemeMode.System,
    val lock: LockSettings = LockSettings(),
    val signingOut: Boolean = false,
)

/** Réglages (docs/design/mobile/Settings.dc.html): who is signed in, the counts of each row, and sign-out. */
@HiltViewModel
class SettingsViewModel @Inject constructor(
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
    private val accountsApi: AccountsApi,
    private val appearance: AppearanceStore,
    private val appLock: AppLock,
) : ViewModel() {
    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    init {
        (sessions.state.value as? AuthState.SignedIn)?.session?.let { s ->
            _state.update { it.copy(username = s.username, server = hostOf(s.serverUrl)) }
        }
        viewModelScope.launch { appearance.mode.collect { m -> _state.update { it.copy(theme = m) } } }
        viewModelScope.launch { appLock.settings.collect { l -> _state.update { it.copy(lock = l) } } }
    }

    /** Called each time the screen shows (first time, and back from a sub-screen that changed a count). */
    fun refresh() {
        viewModelScope.launch {
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow() } }
            val devices = async { attempt(SettingsError.Load) { authApi.authListDevices().bodyOrThrow().devices } }
            val browsers = async { attempt(SettingsError.Load) { authApi.authSessions().bodyOrThrow().sessions } }
            accounts.await().onSuccess { list ->
                _state.update { it.copy(accountCount = list.size, notifiedCount = list.count { a -> !a.notificationsMuted }) }
            }
            // Sessions et appareils: the apps and the browsers together.
            val d = devices.await().getOrNull()
            val b = browsers.await().getOrNull()
            if (d != null && b != null) _state.update { it.copy(deviceCount = d.size + b.size) }
        }
    }

    /**
     * `auth.logout` with the device token revokes it on the server (it leaves Appareils connectés); the local
     * copy is dropped either way, so a phone offline still signs out. The app then shows the sign-in.
     */
    fun signOut() {
        if (_state.value.signingOut) return
        _state.update { it.copy(signingOut = true) }
        viewModelScope.launch {
            try {
                authApi.authLogout(AuthLogoutRequest())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or already revoked: the token idles out on the server.
            }
            sessions.signOut()
            _state.update { it.copy(signingOut = false) }
        }
    }

    private fun hostOf(url: String): String = runCatching { URI(url).host }.getOrNull()?.takeIf { it.isNotEmpty() } ?: url
}
