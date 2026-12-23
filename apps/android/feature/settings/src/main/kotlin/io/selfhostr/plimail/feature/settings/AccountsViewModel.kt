package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.ChatNotifications
import io.selfhostr.plimail.api.models.UpdateAccountBody
import io.selfhostr.plimail.core.network.NotificationPlaces
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
    /**
     * Where it notifies (`all`, `computer`, `phone`, `none`), as the server holds it; null on a server that knows the
     * mute switch only (the screen then keeps its single switch).
     */
    val notifications: String? = null,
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
    notifications = NotificationPlaces.known(notifications?.value),
    syncError = syncError?.takeIf { it.isNotBlank() },
)

/** What the account says, with the older switch as the fallback. */
val MailAccount.choice: String get() = NotificationPlaces.ofAccount(notifications, notificationsMuted)

/** The two halves of a choice, each with its own switch. */
enum class NotifyPlace {
    Computer,
    Phone,
    ;

    fun apply(choice: String, on: Boolean): String = when (this) {
        Computer -> NotificationPlaces.withComputer(choice, on)
        Phone -> NotificationPlaces.withPhone(choice, on)
    }

    fun of(choice: String): Boolean = when (this) {
        Computer -> NotificationPlaces.computer(choice)
        Phone -> NotificationPlaces.phone(choice)
    }
}

data class AccountsUiState(
    val accounts: List<MailAccount> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    /** The ids whose switch is being saved. */
    val saving: Set<String> = emptySet(),
) {
    /** The server tells the computer from the phone: the screen offers a switch for each. */
    val byPlace: Boolean get() = accounts.any { it.notifications != null }
}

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
                .onSuccess { list ->
                    // An answer older than a tap never undoes it.
                    _state.update { if (pending > 0) it.copy(loading = false) else it.copy(accounts = list, loading = false) }
                }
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

    /** The writes of places, one after the other in the order of the taps; [pending] counts those not finished. */
    private val writes = Mutex()
    private var pending = 0

    /**
     * One half of an account's choice, shown at once. Each write waits for the ones before it, reads the account again
     * and takes the other half from what the server holds now, so that two quick taps both count and a change made
     * meanwhile on the computer is never written back over. Only `notifications` is sent. A refusal puts the server's
     * value back once the last write is done.
     */
    fun setPlace(id: String, place: NotifyPlace, on: Boolean) {
        val shown = _state.value.accounts.firstOrNull { it.id == id } ?: return
        if (shown.notifications == null) return setNotifications(id, on)
        val before = shown.choice
        setChoice(id, place.apply(before, on))
        _state.update { it.copy(error = null) }
        pending++
        viewModelScope.launch {
            try {
                writes.withLock {
                    var held = before
                    attempt(SettingsError.Save) {
                        held = api.accountsList().bodyOrThrow().firstOrNull { it.id == id }?.toMailAccount()?.choice ?: held
                        val wire = ChatNotifications.entries.first { it.value == place.apply(held, on) }
                        api.accountsUpdate(id, UpdateAccountBody(notifications = wire)).bodyOrThrow()
                    }
                        .onSuccess { saved -> if (pending == 1) setSaved(id, saved.notifications?.value, saved.notificationsMuted) }
                        .onFailure { e ->
                            if (pending == 1) setChoice(id, held)
                            _state.update { it.copy(error = e.settingsError) }
                        }
                }
            } finally {
                pending--
            }
        }
    }

    private fun setChoice(id: String, choice: String) = _state.update { s ->
        s.copy(accounts = s.accounts.map { if (it.id == id) it.copy(notifications = choice, notificationsMuted = choice == NotificationPlaces.NONE) else it })
    }

    private fun setSaved(id: String, choice: String?, muted: Boolean) = _state.update { s ->
        s.copy(accounts = s.accounts.map { if (it.id == id) it.copy(notifications = NotificationPlaces.known(choice) ?: it.notifications, notificationsMuted = muted) else it })
    }

    private fun setMuted(id: String, muted: Boolean) = _state.update { s ->
        s.copy(accounts = s.accounts.map { if (it.id == id) it.copy(notificationsMuted = muted) else it })
    }
}

interface AccountsActions {
    fun back() {}
    fun retry() {}
    fun setNotifications(id: String, on: Boolean) {}
    fun setPlace(id: String, place: NotifyPlace, on: Boolean) {}
}

internal fun AccountsViewModel.actions(onBack: () -> Unit) = object : AccountsActions {
    override fun back() = onBack()
    override fun retry() = load()
    override fun setNotifications(id: String, on: Boolean) = this@actions.setNotifications(id, on)
    override fun setPlace(id: String, place: NotifyPlace, on: Boolean) = this@actions.setPlace(id, place, on)
}
