package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Four characters at a time, as keys are read aloud: `3A1F 90C2 ...`. */
internal fun groupFingerprint(fingerprint: String): String =
    fingerprint.filterNot(Char::isWhitespace).uppercase().chunked(4).joinToString(" ")

data class OwnKeyItem(
    val id: String,
    val fingerprint: String,
    val emails: List<String>,
    /** Name of the linked account, null for none. */
    val accountName: String?,
    val accountId: String?,
    val auto: Boolean,
    val stale: Boolean,
    /** `passphrase` or `login`. */
    val protection: String = "passphrase",
)

data class KeyringItem(val email: String, val fingerprint: String, val source: String, val verified: Boolean)

/** What a confirmation dialog is about. */
sealed interface PgpConfirm {
    data class RemoveOwn(val id: String) : PgpConfirm
    data class RemoveKeyring(val fingerprint: String, val email: String) : PgpConfirm
    data class LinkOwn(val id: String) : PgpConfirm
}

/**
 * The import page: the pasted text, what the phone finds wrong with it ([problem], a string resource), and the
 * refusal of the server ([error], with its own sentence in [detail] when it gave one).
 */
data class PgpImport(
    val text: String = "",
    val problem: Int? = null,
    val error: SettingsError? = null,
    val detail: String? = null,
    val saving: Boolean = false,
) {
    val ready: Boolean get() = text.isNotBlank() && problem == null && !saving
}

/**
 * What the phone can tell of a pasted key without OpenPGP: a private key is refused here and never sent, and
 * anything without a public key block is not a key. The server reads the key itself and refuses the rest.
 */
internal fun pgpImportProblem(text: String): Int? = when {
    text.isBlank() -> null
    text.contains("PGP PRIVATE KEY BLOCK") -> R.string.settings_pgp_import_private
    !text.contains("-----BEGIN PGP PUBLIC KEY BLOCK-----") -> R.string.settings_pgp_import_not_key
    else -> null
}

data class PgpUiState(
    val own: List<OwnKeyItem> = emptyList(),
    val keyring: List<KeyringItem> = emptyList(),
    val accounts: List<MailAccount> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    val busy: Boolean = false,
    val confirm: PgpConfirm? = null,
    val importing: PgpImport? = null,
)

/**
 * Réglages > Clés PGP. The phone lists and manages keys; it neither generates nor imports a private key (that
 * is OpenPGP in the web client). A server without the routes answers 404 or nothing: an empty list, not an error.
 */
@HiltViewModel
class PgpViewModel @Inject constructor(
    private val api: PgpApi,
    private val accountsApi: AccountsApi,
) : ViewModel() {
    private val _state = MutableStateFlow(PgpUiState())
    val state: StateFlow<PgpUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val keys = async { attempt(SettingsError.Load) { absentIsEmpty(PgpOwnKeys()) { api.listKeys().bodyOrThrow() } } }
            val ring = async { attempt(SettingsError.Load) { absentIsEmpty(PgpKeyringList()) { api.listKeyring().bodyOrThrow() } } }
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow().map { it.toMailAccount() } } }
            val k = keys.await()
            val r = ring.await()
            val a = accounts.await().getOrDefault(emptyList())
            val failure = k.exceptionOrNull() ?: r.exceptionOrNull()
            _state.update { s ->
                s.copy(
                    own = k.getOrNull()?.keys?.map { it.toItem(a) } ?: s.own,
                    keyring = r.getOrNull()?.keys?.map { KeyringItem(it.email, it.fingerprint, it.source, it.verified) } ?: s.keyring,
                    accounts = a,
                    loading = false,
                    error = failure?.settingsError,
                )
            }
        }
    }

    private fun PgpOwnKey.toItem(accounts: List<MailAccount>) =
        OwnKeyItem(id, fingerprint, emails, accounts.firstOrNull { it.id == accountId }?.name, accountId, auto, stale, protection)

    fun ask(confirm: PgpConfirm) = _state.update { it.copy(confirm = confirm) }

    fun dismiss() = _state.update { it.copy(confirm = null) }

    fun removeOwn(id: String) = mutate { api.removeKey(id).bodyOrThrow() }

    fun removeFromKeyring(fingerprint: String) = mutate { api.removeFromKeyring(fingerprint).bodyOrThrow() }

    /** [accountId] null: no account. */
    fun link(id: String, accountId: String?) = mutate { api.patchKey(id, PgpPatchKeyBody(accountId)).bodyOrThrow() }

    fun setVerified(fingerprint: String, verified: Boolean) = mutate { api.setVerified(fingerprint, PgpSetVerifiedBody(verified)).bodyOrThrow() }

    fun openImport() = _state.update { it.copy(importing = PgpImport()) }

    fun closeImport() = _state.update { it.copy(importing = null) }

    fun onImportText(text: String) = _state.update { s -> s.copy(importing = s.importing?.copy(text = text, problem = pgpImportProblem(text), error = null, detail = null)) }

    /** `pgp.addToKeyring`, then the list again; a refusal stays on the page with the server's sentence. */
    fun submitImport() {
        val current = _state.value.importing ?: return
        if (!current.ready) return
        _state.update { it.copy(importing = current.copy(saving = true, error = null, detail = null)) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.addToKeyring(PgpAddToKeyringBody(current.text.trim(), source = "manual")).bodyOrThrow() }
                .onSuccess {
                    _state.update { it.copy(importing = null) }
                    load()
                }
                .onFailure { e ->
                    _state.update { s ->
                        s.copy(
                            importing = s.importing?.copy(
                                saving = false,
                                error = e.settingsError,
                                detail = e.settingsDetail,
                            ),
                        )
                    }
                }
        }
    }

    private fun mutate(call: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, confirm = null, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { call() }
                .onSuccess {
                    _state.update { it.copy(busy = false) }
                    load()
                }
                .onFailure { e -> _state.update { it.copy(busy = false, error = e.settingsError) } }
        }
    }

    /** 404 (a server that does not have the routes) is "no keys". */
    private suspend fun <T> absentIsEmpty(empty: T, block: suspend () -> T): T = try {
        block()
    } catch (e: ApiException) {
        if (e.status == 404) empty else throw e
    }
}
