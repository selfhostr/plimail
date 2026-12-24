package io.selfhostr.plimail.feature.settings

import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthUpdateRecoveryEmailRequest
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import javax.inject.Inject

/** Which form of the page is open: a new address (or the link again) asks for an address and the password; removing, the password. */
enum class RecoveryForm { Add, Change, Resend, Remove }

/** What the page says after a call went through. [Sent] carries the address the link went to. */
sealed interface RecoveryDone {
    data class Sent(val email: String) : RecoveryDone

    /** An older server sets the address at once, with no link: it is in force as soon as the page reads it again. */
    data class Saved(val email: String) : RecoveryDone
    data object Cancelled : RecoveryDone
    data object Removed : RecoveryDone
}

/** The calm sentence for each way `auth.updateRecoveryEmail` can answer (specs/api/auth.md#authupdaterecoveryemail), as on the web. */
enum class RecoveryError(@StringRes val message: Int) {
    WrongPassword(R.string.settings_recovery_error_wrong_password),
    ReauthRequired(R.string.settings_recovery_error_reauth_required),
    NoPassword(R.string.settings_recovery_error_no_password),
    RateLimited(R.string.settings_recovery_error_rate_limited),
    TooManyLinks(R.string.settings_recovery_error_too_many_links),
    Invalid(R.string.settings_recovery_error_invalid),
    Taken(R.string.settings_recovery_error_taken),
    SmtpDisabled(R.string.settings_recovery_error_smtp_disabled),
    SendFailed(R.string.settings_recovery_error_send_failed),
    Network(R.string.settings_error_network),
    SessionEnded(R.string.settings_error_session_ended),
    Locked(R.string.settings_error_locked),
    Other(R.string.settings_recovery_error_other),
}

internal fun Throwable.toRecoveryError(): RecoveryError {
    if (this is IOException) return RecoveryError.Network
    if (this !is ApiException) return RecoveryError.Other
    val code = payload?.code
    return when {
        status == 401 -> RecoveryError.SessionEnded
        status == 423 -> RecoveryError.Locked
        code == "wrong_password" -> RecoveryError.WrongPassword
        code == "reauth_required" -> RecoveryError.ReauthRequired
        code == "no_password" -> RecoveryError.NoPassword
        isSwitchedOff -> RecoveryError.SmtpDisabled
        // The password's own budget has a code; the budget of links (5 an hour) has none.
        code == "rate_limited" -> RecoveryError.RateLimited
        status == 429 -> RecoveryError.TooManyLinks
        status == 409 -> RecoveryError.Taken
        status == 400 -> RecoveryError.Invalid
        status == 500 -> RecoveryError.SendFailed
        else -> RecoveryError.Other
    }
}

data class RecoveryUiState(
    val loaded: Boolean = false,
    val loadError: SettingsError? = null,
    /** The address in force: where reset links, sign-in codes and security notices go. */
    val email: String? = null,
    /** The address waiting for its link (absent from an older server: null). */
    val pending: String? = null,
    val form: RecoveryForm? = null,
    val address: String = "",
    val password: String = "",
    val busy: Boolean = false,
    val error: RecoveryError? = null,
    val done: RecoveryDone? = null,
    /** Every address of the person's own mailboxes in this Plimail, lower case. */
    val ownAddresses: Set<String> = emptySet(),
) {
    val typed: String get() = address.trim().lowercase()
    val sameAsCurrent: Boolean get() = typed.isNotEmpty() && typed == email
    /** A mailbox connected here is a warning, never a refusal. */
    val ownMailbox: Boolean get() = typed in ownAddresses && !sameAsCurrent
    val canSend: Boolean
        get() = !busy && when (form) {
            RecoveryForm.Remove -> password.isNotEmpty()
            null -> false
            else -> LOOKS_LIKE_ADDRESS.matches(typed) && !sameAsCurrent && password.isNotEmpty()
        }
}

private val LOOKS_LIKE_ADDRESS = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

/**
 * Réglages > Adresse de secours (web: Sécurité > Adresse de secours). A new address only becomes active once the link mailed
 * to it is opened, so « En attente » is a state of its own. Every change but cancelling a pending one asks for the password;
 * cancelling saves the address in force again, which drops the pending change without one.
 */
@HiltViewModel
class RecoveryAddressViewModel @Inject constructor(
    private val api: AuthApi,
    private val accounts: AccountsApi,
) : ViewModel() {
    private val _state = MutableStateFlow(RecoveryUiState())
    val state: StateFlow<RecoveryUiState> = _state.asStateFlow()

    init {
        load()
        viewModelScope.launch {
            attempt(SettingsError.Load) {
                accounts.accountsList().bodyOrThrow().flatMap { a -> listOf(a.emailAddress) + a.aliases.map { it.email } }
                    .map { it.trim().lowercase() }.toSet()
            }.onSuccess { own -> _state.update { it.copy(ownAddresses = own) } }
        }
    }

    fun load() {
        viewModelScope.launch { read() }
    }

    private suspend fun read() {
        attempt(SettingsError.Load) { api.authGetRecoveryEmail().bodyOrThrow() }
            .onSuccess { r -> _state.update { it.copy(loaded = true, loadError = null, email = r.email?.trim()?.lowercase(), pending = r.pendingEmail) } }
            // What is shown stays when a later read fails.
            .onFailure { e -> _state.update { if (it.loaded) it else it.copy(loadError = e.settingsError) } }
    }

    fun open(form: RecoveryForm) = _state.update {
        it.copy(form = form, address = if (form == RecoveryForm.Resend) it.pending.orEmpty() else "", password = "", error = null, done = null)
    }

    fun close() = _state.update { it.copy(form = null, password = "", error = null) }
    fun address(v: String) = _state.update { it.copy(address = v, error = null) }
    fun password(v: String) = _state.update { it.copy(password = v, error = null) }

    /** « Envoyer le lien » or « Retirer », depending on the form. */
    fun submit() {
        val s = _state.value
        if (!s.canSend) return
        val form = s.form ?: return
        val target = if (form == RecoveryForm.Remove) null else s.typed
        call(target, s.password, if (target == null) RecoveryDone.Removed else RecoveryDone.Sent(target))
    }

    /** Asks for nothing: saving the address in force again drops the change waiting for its link. */
    fun cancelPending() {
        val s = _state.value
        if (s.busy || s.pending == null) return
        call(s.email, null, RecoveryDone.Cancelled)
    }

    private fun call(email: String?, password: String?, done: RecoveryDone) {
        _state.update { it.copy(busy = true, error = null, done = null) }
        viewModelScope.launch {
            val failure = try {
                api.authUpdateRecoveryEmail(AuthUpdateRecoveryEmailRequest(email = email, currentPassword = password?.ifEmpty { null })).bodyOrThrow()
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e.toRecoveryError()
            }
            if (failure == null) {
                _state.update { it.copy(busy = false, form = null, address = "", password = "", done = done) }
                read()
                val now = _state.value
                if (done is RecoveryDone.Sent && now.email == done.email && now.pending == null) {
                    _state.update { it.copy(done = RecoveryDone.Saved(done.email)) }
                }
            } else {
                _state.update { it.copy(busy = false, error = failure) }
            }
        }
    }
}
