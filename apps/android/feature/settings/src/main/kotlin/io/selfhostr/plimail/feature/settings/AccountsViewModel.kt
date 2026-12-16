package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.UpdateAccountBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** A mail account as the settings show it. */
data class MailAccount(
    val id: String,
    val name: String,
    val email: String,
    /** `#rrggbb` of the web, the dot before the name. */
    val color: String,
    val enabled: Boolean = true,
    val notificationsMuted: Boolean = false,
    /** The sync error of the server, shown in red under the address (point rouge only on error). */
    val syncError: String? = null,
)

internal fun AccountWithAliases.toMailAccount() = MailAccount(
    id = id,
    name = name,
    email = emailAddress,
    color = color,
    enabled = enabled ?: true,
    notificationsMuted = notificationsMuted,
    syncError = syncError?.takeIf { it.isNotBlank() },
)

data class AccountsUiState(
    val accounts: List<MailAccount> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    /** The ids whose switch is being saved. */
    val saving: Set<String> = emptySet(),
)

/** Notifications: the accounts, each one's notifications on or off. */
@HiltViewModel
class AccountsViewModel @Inject constructor(private val api: AccountsApi) : ViewModel() {
    private val _state = MutableStateFlow(AccountsUiState())
    val state: StateFlow<AccountsUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.accountsList().bodyOrThrow().map { it.toMailAccount() } }
                .onSuccess { list -> _state.update { it.copy(accounts = list, loading = false) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

    /**
     * `accounts.update` with `notificationsMuted` only (the other fields are left out, so kept). The switch
     * moves at once and goes back if the server refuses.
     */
    fun setNotifications(id: String, on: Boolean) {
        if (id in _state.value.saving) return
        setMuted(id, !on)
        _state.update { it.copy(saving = it.saving + id, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.accountsUpdate(id, UpdateAccountBody(notificationsMuted = !on)).bodyOrThrow() }
                .onSuccess { saved -> setMuted(id, saved.notificationsMuted) }
                .onFailure { e ->
                    setMuted(id, on)
                    _state.update { it.copy(error = e.settingsError) }
                }
            _state.update { it.copy(saving = it.saving - id) }
        }
    }

    private fun setMuted(id: String, muted: Boolean) = _state.update { s ->
        s.copy(accounts = s.accounts.map { if (it.id == id) it.copy(notificationsMuted = muted) else it })
    }
}

interface AccountsActions {
    fun back() {}
    fun retry() {}
    fun setNotifications(id: String, on: Boolean) {}
}

internal fun AccountsViewModel.actions(onBack: () -> Unit) = object : AccountsActions {
    override fun back() = onBack()
    override fun retry() = load()
    override fun setNotifications(id: String, on: Boolean) = this@actions.setNotifications(id, on)
}
