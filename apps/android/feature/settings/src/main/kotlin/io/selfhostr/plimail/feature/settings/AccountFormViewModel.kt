package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.AutodiscoverBody
import io.selfhostr.plimail.api.models.ConnectionProbe
import io.selfhostr.plimail.api.models.CreateAccountBody
import io.selfhostr.plimail.api.models.PortInput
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
    /** Empty when editing: the password stays as it is. */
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

    /** The servers are filled enough to be saved (a new account also needs its password). */
    fun valid(isNew: Boolean): Boolean {
        if (!email.contains("@") || (isNew && password.isEmpty())) return false
        if (oauthLocked) return true
        val smtpOk = smtpHost.isBlank() || smtpPortNumber() != null
        return imapHost.isNotBlank() && imapPortNumber() != null && smtpOk
    }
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

/** The body of `accounts.create`: only what is filled, as the web sends it. */
internal fun AccountForm.toCreateBody(): CreateAccountBody {
    val address = email.trim()
    val smtp = smtpHost.trim()
    return CreateAccountBody(
        name = name.trim().ifEmpty { address },
        emailAddress = address,
        senderName = senderName.trim().ifEmpty { null },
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

/** What "Tester la connexion" answered: [ok], or the server's sentence when a side failed. */
data class ConnectionResult(val ok: Boolean, val message: String? = null)

internal fun TestAccountResult.toResult(): ConnectionResult {
    val probes = when (this) {
        is TestAccountResult.ImapTestResultValue -> listOfNotNull(value.imap, value.smtp)
        is TestAccountResult.JmapTestResultValue -> listOf(value.jmap)
    }
    val failures = probes.mapNotNull { (it as? ConnectionProbe.ConnectionProbeFailedValue)?.value }
    return if (failures.isEmpty()) ConnectionResult(true) else ConnectionResult(false, failures.first().error.ifBlank { null })
}

data class AccountFormUiState(
    val isNew: Boolean = true,
    val form: AccountForm = AccountForm(),
    val loading: Boolean = false,
    val busy: Boolean = false,
    val discovering: Boolean = false,
    val testing: Boolean = false,
    val result: ConnectionResult? = null,
    /** The provider asks for OAuth, which the phone does not do: the account is added on the web. */
    val oauthProvider: String? = null,
    val confirmDelete: Boolean = false,
    val error: SettingsError? = null,
    val detail: String? = null,
    /** Saved or deleted: the screen closes. */
    val done: Boolean = false,
)

/** Add, edit and remove a mail account ([AccountEditDestination]); `id` null is a new one. */
@HiltViewModel
class AccountFormViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val api: AccountsApi,
) : ViewModel() {
    // The field of [AccountEditDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String? = handle["id"]
    private val _state = MutableStateFlow(AccountFormUiState(isNew = id == null, loading = id != null))
    val state: StateFlow<AccountFormUiState> = _state.asStateFlow()

    init {
        if (id != null) load()
    }

    /** No route reads one account: the list has them all. */
    fun load() {
        val id = id ?: return
        _state.update { it.copy(loading = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.accountsList().bodyOrThrow().firstOrNull { it.id == id } }
                .onSuccess { found ->
                    if (found == null) _state.update { it.copy(loading = false, error = SettingsError.NotFound) }
                    else _state.update { it.copy(form = found.toForm(), loading = false) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun edit(change: (AccountForm) -> AccountForm) = _state.update { it.copy(form = change(it.form), result = null, error = null, detail = null) }

    /** `accounts.autodiscover`: fills the servers from the address. Nothing is saved. */
    fun discover() {
        val s = _state.value
        if (s.discovering || s.busy || !s.form.email.contains("@")) return
        _state.update { it.copy(discovering = true, error = null, detail = null, result = null) }
        viewModelScope.launch {
            attempt(SettingsError.Discover) { api.accountsAutodiscover(AutodiscoverBody(s.form.email.trim())).bodyOrThrow() }
                .onSuccess { found ->
                    _state.update { cur ->
                        val smtp = found.smtp
                        val email = cur.form.email.trim()
                        cur.copy(
                            discovering = false,
                            oauthProvider = found.oauth?.value,
                            form = cur.form.copy(
                                name = cur.form.name.ifBlank { email },
                                imapHost = found.imap.host,
                                imapPort = found.imap.port.toString(),
                                user = if (found.username == email) "" else found.username,
                                smtpHost = smtp?.host.orEmpty(),
                                smtpPort = (smtp?.port ?: 465).toString(),
                                smtpSecurity = smtp?.tls?.value ?: "SSL",
                                smtpUser = found.smtpUsername.orEmpty(),
                            ),
                        )
                    }
                }
                .onFailure { e -> _state.update { it.copy(discovering = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    /** `accounts.test`: tries the IMAP and SMTP logins of the form. */
    fun test() {
        val s = _state.value
        if (s.testing || s.busy || !s.form.valid(s.isNew)) return
        _state.update { it.copy(testing = true, result = null, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Test) { api.accountsTest(s.form.toTestBody(id)).bodyOrThrow().toResult() }
                .onSuccess { r -> _state.update { it.copy(testing = false, result = r) } }
                .onFailure { e -> _state.update { it.copy(testing = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun save() {
        val s = _state.value
        if (s.busy || s.loading || !s.form.valid(s.isNew)) return
        _state.update { it.copy(busy = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) {
                if (id == null) api.accountsCreate(s.form.toCreateBody()).bodyOrThrow()
                else api.accountsUpdate(id, s.form.toUpdateBody()).bodyOrThrow()
            }
                .onSuccess { _state.update { it.copy(busy = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(busy = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun askDelete() = _state.update { it.copy(confirmDelete = true) }

    fun cancelDelete() = _state.update { it.copy(confirmDelete = false) }

    fun delete() {
        val id = id ?: return
        if (_state.value.busy) return
        _state.update { it.copy(confirmDelete = false, busy = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.accountsDelete(id).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(busy = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(busy = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }
}
