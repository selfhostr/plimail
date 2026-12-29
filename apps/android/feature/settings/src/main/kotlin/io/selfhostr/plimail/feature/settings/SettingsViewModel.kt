package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.auth.LockSettings
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.net.URI
import javax.inject.Inject

data class SettingsUiState(
    val server: String = "",
    /** The rows of Comptes, each opening its form. Null until the server answered. */
    val accounts: List<MailAccount>? = null,
    /** Null until the server answered (the row then shows no value rather than a wrong one). */
    val deviceCount: Int? = null,
    val theme: ThemeMode = ThemeMode.System,
    val lock: LockSettings = LockSettings(),
    val signingOut: Boolean = false,
    /** What other apps shared and is not sent yet: the confirmation says a sign-out deletes it. */
    val waitingShares: Int = 0,
    /** The titles of what is being moved and would be lost: asked before a sign-out that could not end them. */
    val movesAtStake: List<String> = emptyList(),
    /** « Regrouper les mails par conversation »: off by default, as on the web. */
    val groupConversations: Boolean = false,
    /** The row « Ajouter un compte ». */
    val canAddAccount: Boolean = ADD_ACCOUNT_FROM_PHONE,
)

/** Whether « Ajouter un compte » shows in the settings (false: accounts are added on the web only). */
internal const val ADD_ACCOUNT_FROM_PHONE = true

/** Réglages (iOS SettingsView): the accounts, the values of the rows, and sign-out. */
@HiltViewModel
class SettingsViewModel @Inject constructor(
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
    private val accountsApi: AccountsApi,
    private val appearance: AppearanceStore,
    private val appLock: AppLock,
    private val grouping: ConversationGrouping,
    private val shares: ShareStore? = null,
    private val changed: AccountsChanged? = null,
    private val moves: MoveResumer? = null,
) : ViewModel() {
    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    init {
        (sessions.state.value as? AuthState.SignedIn)?.session?.let { s ->
            _state.update { it.copy(server = hostOf(s.serverUrl)) }
        }
        viewModelScope.launch { appearance.mode.collect { m -> _state.update { it.copy(theme = m) } } }
        viewModelScope.launch { appLock.settings.collect { l -> _state.update { it.copy(lock = l) } } }
        viewModelScope.launch { grouping.grouped.collect { g -> _state.update { it.copy(groupConversations = g) } } }
        viewModelScope.launch { grouping.refresh() }
        viewModelScope.launch { changed?.events?.collect { refresh() } }
        viewModelScope.launch { shares?.items?.collect { _ -> _state.update { it.copy(waitingShares = shares.waiting(sessions.state.value.shareOwner)) } } }
    }

    /** The switch changes at once; the mail list is read again in the new kind of rows. */
    fun setGroupConversations(on: Boolean) {
        viewModelScope.launch { attempt(SettingsError.Save) { grouping.setGrouped(on) } }
    }

    /** Called each time the screen shows (first time, and back from a sub-screen that changed a count). */
    fun refresh() {
        viewModelScope.launch {
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow().map { it.toMailAccount() } } }
            val devices = async { attempt(SettingsError.Load) { authApi.authListDevices().bodyOrThrow().devices } }
            val browsers = async { attempt(SettingsError.Load) { authApi.authSessions().bodyOrThrow().sessions } }
            // The accounts already shown stay when the server does not answer.
            accounts.await().onSuccess { list -> _state.update { it.copy(accounts = list) } }
            // Appareils connectés: the apps and the browsers together.
            val d = devices.await().getOrNull()
            val b = browsers.await().getOrNull()
            if (d != null && b != null) _state.update { it.copy(deviceCount = d.size + b.size) }
        }
    }

    /**
     * `auth.logout` with the device token revokes it on the server (it leaves Appareils connectés); the local
     * copy is dropped either way, so a phone offline still signs out. The app then shows the sign-in.
     *
     * What was deleted in one place and is not made in the other yet is ended first, within a few seconds; else the person
     * decides ([SettingsUiState.movesAtStake]), and [anyway] loses it.
     */
    fun signOut(anyway: Boolean = false) {
        if (_state.value.signingOut) return
        // « Réessayer ».
        val again = _state.value.movesAtStake.isNotEmpty()
        _state.update { it.copy(signingOut = true, movesAtStake = emptyList()) }
        if (moves == null || anyway) return leave()
        viewModelScope.launch {
            val left = moves.finish(retry = again)
            if (left.isEmpty()) leave() else _state.update { s -> s.copy(signingOut = false, movesAtStake = left.map { it.title }) }
        }
    }

    /** « Annuler »: still signed in, and what is being moved goes on. */
    fun stay() = _state.update { it.copy(movesAtStake = emptyList()) }

    private fun leave() {
        // First: whatever ends the session during the call, the user asked for a sign-out.
        val owner = sessions.state.value.shareOwner
        shares?.erase(owner)
        viewModelScope.launch {
            // [last]: shared since, while the server answered.
            appLock.leave(last = { shares?.erase(owner) }) { authApi.authLogout(AuthLogoutRequest()) }
            _state.update { it.copy(signingOut = false) }
        }
    }

    private fun hostOf(url: String): String = runCatching { URI(url).host }.getOrNull()?.takeIf { it.isNotEmpty() } ?: url
}
