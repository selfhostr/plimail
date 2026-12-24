package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.SieveApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.ConnectionProbe
import io.selfhostr.plimail.api.models.PortInput
import io.selfhostr.plimail.api.models.SieveStatusResponse
import io.selfhostr.plimail.api.models.TestAccountBody
import io.selfhostr.plimail.api.models.TestAccountResult
import io.selfhostr.plimail.api.models.UpdateAccountBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** What the form of an account edits. Ports are text while typed. */
data class AccountForm(
    val name: String = "",
    val email: String = "",
    val senderName: String = "",
    val imapHost: String = "",
    val imapPort: String = "993",
    val user: String = "",
    /** Empty: the password stays as it is. */
    val password: String = "",
    val skipTlsVerify: Boolean = false,
    val smtpHost: String = "",
    val smtpPort: String = "465",
    /** `SSL` or `STARTTLS`. */
    val smtpSecurity: String = "SSL",
    val smtpUser: String = "",
    val smtpPassword: String = "",
    /** A Google or Microsoft account: only its names are edited, its servers belong to the OAuth sign-in. */
    val oauthLocked: Boolean = false,
) {
    internal fun imapPortNumber(): Int? = imapPort.trim().toIntOrNull()?.takeIf { it in 1..65535 }
    internal fun smtpPortNumber(): Int? = smtpPort.trim().toIntOrNull()?.takeIf { it in 1..65535 }

    /** The servers are filled enough to be saved. */
    fun valid(): Boolean {
        if (!email.contains("@")) return false
        if (oauthLocked) return true
        val smtpOk = smtpHost.isBlank() || smtpPortNumber() != null
        return imapHost.isNotBlank() && imapPortNumber() != null && smtpOk
    }

    /** Never the passwords: a form printed in a log or a crash report must not carry them. */
    override fun toString(): String = "AccountForm(email=$email, imapHost=$imapHost, smtpHost=$smtpHost)"
}

internal fun AccountWithAliases.toForm() = AccountForm(
    name = name,
    email = emailAddress,
    senderName = senderName.orEmpty(),
    imapHost = imapHost.orEmpty(),
    imapPort = (imapPort ?: 993).toString(),
    user = authUser.orEmpty(),
    skipTlsVerify = imapSkipTlsVerify,
    smtpHost = smtpHost.orEmpty(),
    smtpPort = (smtpPort ?: 465).toString(),
    smtpSecurity = if (smtpTls == "STARTTLS") "STARTTLS" else "SSL",
    smtpUser = smtpAuthUser.orEmpty(),
    oauthLocked = oauthProvider != null,
)

/** The body of `accounts.update`. The address is not sent; an OAuth account sends its names only. */
internal fun AccountForm.toUpdateBody(): UpdateAccountBody {
    val address = email.trim()
    val smtp = smtpHost.trim()
    val names = UpdateAccountBody(name = name.trim().ifEmpty { address }, senderName = senderName.trim().ifEmpty { null })
    if (oauthLocked) return names
    return names.copy(
        imapHost = imapHost.trim(),
        imapPort = imapPortNumber()?.let { PortInput.IntValue(it) },
        imapSkipTlsVerify = skipTlsVerify,
        smtpHost = smtp.ifEmpty { null },
        smtpPort = if (smtp.isEmpty()) null else smtpPortNumber()?.let { PortInput.IntValue(it) },
        smtpTls = if (smtp.isEmpty()) null else smtpSecurity,
        authUser = user.trim().ifEmpty { address },
        authPass = password.ifEmpty { null },
        smtpAuthUser = smtpUser.trim().ifEmpty { null },
        smtpAuthPass = smtpPassword.ifEmpty { null },
    )
}

/** The body of `accounts.test`; [accountId] tests a saved account with the password it holds. */
internal fun AccountForm.toTestBody(accountId: String?): TestAccountBody {
    val address = email.trim()
    val smtp = smtpHost.trim()
    return TestAccountBody(
        accountId = accountId,
        emailAddress = address,
        imapHost = imapHost.trim(),
        imapPort = imapPortNumber()?.let { PortInput.IntValue(it) },
        imapSkipTlsVerify = skipTlsVerify,
        smtpHost = smtp.ifEmpty { null },
        smtpPort = if (smtp.isEmpty()) null else smtpPortNumber()?.let { PortInput.IntValue(it) },
        smtpTls = if (smtp.isEmpty()) null else smtpSecurity,
        authUser = user.trim().ifEmpty { address },
        authPass = password.ifEmpty { null },
        smtpAuthUser = smtpUser.trim().ifEmpty { null },
        smtpAuthPass = smtpPassword.ifEmpty { null },
    )
}

/** What "Tester la connexion" answered: [ok], or the app's French sentence for the code of the side that failed. */
data class ConnectionResult(val ok: Boolean, val error: SettingsError? = null)

internal fun TestAccountResult.toResult(): ConnectionResult {
    val probes = when (this) {
        is TestAccountResult.ImapTestResultValue -> listOfNotNull(value.imap, value.smtp)
        is TestAccountResult.JmapTestResultValue -> listOf(value.jmap)
    }
    val failures = probes.mapNotNull { (it as? ConnectionProbe.ConnectionProbeFailedValue)?.value }
    return if (failures.isEmpty()) ConnectionResult(true) else ConnectionResult(false, SettingsError.forProbe(failures.first().code.toString()))
}

/** The connection errors that signing in again can cure. */
private val SIGN_IN_ERRORS = setOf("auth_failed", "oauth_reauth", "oauth_app_config", IMAP_OFF_CODE)

data class AccountFormUiState(
    val form: AccountForm = AccountForm(),
    val loading: Boolean = true,
    val busy: Boolean = false,
    val testing: Boolean = false,
    val result: ConnectionResult? = null,
    /** The account's server refuses the connection: signing in again is offered. */
    val refused: Boolean = false,
    val confirmDelete: Boolean = false,
    /** The confirmation offers to stop what Plimail runs on the mail server: its filters and its out-of-office reply. */
    val offersStop: Boolean = false,
    val stopFilters: Boolean = true,
    /** The account is gone, but those could not be stopped: said before the screen closes. */
    val filtersLeft: Boolean = false,
    val error: SettingsError? = null,
    /** Saved or deleted: the screen closes. */
    val done: Boolean = false,
)

/**
 * Edit and remove a mail account ([AccountEditDestination]). [AccountSignInViewModel] adds one, or signs one in again.
 */
@HiltViewModel
class AccountFormViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val api: AccountsApi,
    private val sieve: SieveApi,
    changed: AccountsChanged? = null,
) : ViewModel() {
    // The field of [AccountEditDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String = checkNotNull(handle["id"]) { "AccountEditDestination needs an id" }
    private val _state = MutableStateFlow(AccountFormUiState())
    val state: StateFlow<AccountFormUiState> = _state.asStateFlow()

    /** The account can have filters on its server: IMAP, signing in with a password. */
    private var mayHaveFilters = false

    /** The server said that Plimail's filters or reply run there. */
    private var filtersRun = false

    init {
        load()
        // Signing in again was left while the server was still answering.
        viewModelScope.launch { changed?.events?.collect { load() } }
    }

    /** No route reads one account: the list has them all. */
    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.accountsList().bodyOrThrow().firstOrNull { it.id == id } }
                .onSuccess { found ->
                    mayHaveFilters = found?.protocol == "imap" && found.oauthProvider == null
                    if (found == null) _state.update { it.copy(loading = false, error = SettingsError.NotFound) }
                    else _state.update { it.copy(form = found.toForm(), refused = found.syncErrorCode in SIGN_IN_ERRORS, loading = false) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

    private var signingIn = false

    fun leaveToSignIn() {
        signingIn = true
    }

    /** Nothing unless the person left to sign in again: what was typed here stays otherwise. */
    fun refreshAfterSignIn() {
        if (!signingIn) return
        signingIn = false
        load()
    }

    fun edit(change: (AccountForm) -> AccountForm) = _state.update { it.copy(form = change(it.form), result = null, error = null) }

    /** `accounts.test`: tries the IMAP and SMTP logins of the form. */
    fun test() {
        val s = _state.value
        if (s.testing || s.busy || !s.form.valid()) return
        _state.update { it.copy(testing = true, result = null, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Test) { api.accountsTest(s.form.toTestBody(id)).bodyOrThrow().toResult() }
                .onSuccess { r -> _state.update { it.copy(testing = false, result = r) } }
                .onFailure { e -> _state.update { it.copy(testing = false, error = e.settingsError) } }
        }
    }

    fun save() {
        val s = _state.value
        if (s.busy || s.loading || !s.form.valid()) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.accountsUpdate(id, s.form.toUpdateBody()).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(busy = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(busy = false, error = e.settingsError) } }
        }
    }

    /**
     * Opens the confirmation. What Plimail runs on the mail server would outlive the account: stopping it is offered,
     * unless the server says that nothing of Plimail runs there.
     */
    fun askDelete() {
        filtersRun = false
        _state.update { it.copy(confirmDelete = true, offersStop = mayHaveFilters, stopFilters = true) }
        if (!mayHaveFilters) return
        viewModelScope.launch {
            attempt(SettingsError.Load) { sieve.sieveStatus(id).bodyOrThrow() }.onSuccess { answer ->
                val status = (answer as? SieveStatusResponse.SieveStatusValue)?.value
                filtersRun = status != null && status.plimail.exists && status.placement?.value != "inactive"
                _state.update { it.copy(offersStop = filtersRun) }
            }
        }
    }

    fun setStopFilters(on: Boolean) = _state.update { it.copy(stopFilters = on) }

    /** The person read that the filters may still run: the screen closes. */
    fun filtersLeftRead() = _state.update { it.copy(filtersLeft = false, done = true) }

    fun cancelDelete() = _state.update { it.copy(confirmDelete = false) }

    /** Only once « Supprimer » was confirmed ([askDelete]): a call before that deletes nothing. */
    fun delete() {
        if (_state.value.busy || !_state.value.confirmDelete) return
        val stop = _state.value.offersStop && _state.value.stopFilters
        _state.update { it.copy(confirmDelete = false, busy = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.accountsDelete(id, if (stop) "off" else null).bodyOrThrow() }
                .onSuccess { answer ->
                    val said = answer.serverFilters?.value
                    // `unknown`, or a server too old to know the question: worth a word only when they were seen running.
                    val left = stop && (said == "failed" || (filtersRun && (said == null || said == "unknown")))
                    _state.update { it.copy(busy = false, filtersLeft = left, done = !left) }
                }
                .onFailure { e -> _state.update { it.copy(busy = false, error = e.settingsError) } }
        }
    }
}
