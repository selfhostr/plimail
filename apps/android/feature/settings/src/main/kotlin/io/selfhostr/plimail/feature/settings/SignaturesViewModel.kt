package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.endpoints.SignaturesApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.AssignSignatureBody
import io.selfhostr.plimail.api.models.CreateSignatureBody
import io.selfhostr.plimail.api.models.Signature
import io.selfhostr.plimail.api.models.UpdateSignatureBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class SignatureItem(val id: String, val name: String, val preview: String)

/** An account, or one of its aliases, and the signature it sends with. [aliasId] null is the account itself. */
data class SignatureTarget(
    val accountId: String,
    val aliasId: String?,
    val label: String,
    val address: String,
    val signatureId: String?,
    /** The account's colour, for its chip. */
    val color: String = "",
)

data class SignaturesUiState(
    val signatures: List<SignatureItem> = emptyList(),
    val targets: List<SignatureTarget> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    /** The account whose signature is being chosen (the dialog). */
    val picking: SignatureTarget? = null,
    val assigning: Boolean = false,
)

@HiltViewModel
class SignaturesViewModel @Inject constructor(
    private val api: SignaturesApi,
    private val accountsApi: AccountsApi,
) : ViewModel() {
    private val _state = MutableStateFlow(SignaturesUiState())
    val state: StateFlow<SignaturesUiState> = _state.asStateFlow()

    /** Called each time the list shows, so a signature saved in the editor appears. */
    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow() } }
            attempt(SettingsError.Load) { api.signaturesList().bodyOrThrow() }
                .onSuccess { list ->
                    val items = list.map { SignatureItem(it.id, it.name, SignatureText.toText(it.html).lineSequence().firstOrNull { l -> l.isNotBlank() }.orEmpty()) }
                    val targets = accounts.await().getOrNull()?.flatMap { it.toTargets() }.orEmpty()
                    _state.update { it.copy(signatures = items, targets = targets, loading = false) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

    fun pick(target: SignatureTarget?) = _state.update { it.copy(picking = target) }

    /** `signatures.assign`: [signatureId] null is none (an alias then sends with its account's). */
    fun assign(target: SignatureTarget, signatureId: String?) {
        if (_state.value.assigning) return
        _state.update { it.copy(assigning = true, picking = null, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.signaturesAssign(AssignSignatureBody(target.accountId, target.aliasId, signatureId)).bodyOrThrow() }
                .onSuccess { saved ->
                    _state.update { s ->
                        s.copy(
                            assigning = false,
                            targets = s.targets.map { if (it.accountId == target.accountId && it.aliasId == target.aliasId) it.copy(signatureId = saved.signatureId) else it },
                        )
                    }
                }
                .onFailure { e -> _state.update { it.copy(assigning = false, error = e.settingsError) } }
        }
    }
}

private fun AccountWithAliases.toTargets(): List<SignatureTarget> =
    listOf(SignatureTarget(id, null, name, emailAddress, signatureId, color)) +
        aliases.map { SignatureTarget(id, it.id, it.name.ifBlank { it.email }, it.email, it.signatureId, color) }

data class SignatureEditUiState(
    val isNew: Boolean = true,
    val name: String = "",
    val text: String = "",
    /** False for a signature with formatting or images: shown rendered, until the user chooses to edit it as text. */
    val editable: Boolean = true,
    /** The signature as the server has it, images inlined, for the rendered preview; null when plain or new. */
    val previewHtml: String? = null,
    /** "Modifier en texte" was tapped: the dialog says the formatting will be lost. */
    val confirmText: Boolean = false,
    val loading: Boolean = false,
    val saving: Boolean = false,
    val confirmDelete: Boolean = false,
    val error: SettingsError? = null,
    /** Saved or deleted: the screen closes. */
    val done: Boolean = false,
)

@HiltViewModel
class SignatureEditViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val api: SignaturesApi,
    private val mailSend: MailSendApi,
) : ViewModel() {
    // The field of [SignatureEditDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String? = handle["id"]
    private val _state = MutableStateFlow(SignatureEditUiState(isNew = id == null, loading = id != null))
    val state: StateFlow<SignatureEditUiState> = _state.asStateFlow()

    init {
        if (id != null) load(id)
    }

    /** No route reads one signature: the list has them all. */
    private fun load(id: String) {
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.signaturesList().bodyOrThrow().firstOrNull { it.id == id } }
                .onSuccess { sig: Signature? ->
                    if (sig == null) {
                        _state.update { it.copy(loading = false, error = SettingsError.NotFound) }
                    } else {
                        val plain = SignatureText.isPlain(sig.html)
                        _state.update {
                            it.copy(
                                name = sig.name,
                                text = SignatureText.toText(sig.html),
                                editable = plain,
                                previewHtml = if (plain) null else sig.html,
                                loading = false,
                            )
                        }
                        if (!plain) inlineImages(sig.html)
                    }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

    /**
     * The images of a signature are `/api/signature-images/<id>`, behind the session: a page with no token
     * could not load them. They are fetched with the app's own client and put in the page as data URIs.
     */
    private fun inlineImages(html: String) {
        val ids = IMAGE.findAll(html).map { it.groupValues[1] }.toSet()
        if (ids.isEmpty()) return
        viewModelScope.launch {
            var out = html
            for (imageId in ids) {
                val uri = runCatching {
                    val response = mailSend.mailSendGetSignatureImage(imageId)
                    val body = response.body()
                    if (!response.isSuccessful || body == null) null else {
                        val type = body.contentType()?.toString()?.takeIf { it.startsWith("image/") } ?: "image/png"
                        "data:$type;base64," + java.util.Base64.getEncoder().encodeToString(body.bytes())
                    }
                }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }.getOrNull() ?: continue
                out = out.replace("/api/signature-images/$imageId", uri)
            }
            if (!_state.value.confirmText && !_state.value.editable) _state.update { it.copy(previewHtml = out) }
        }
    }

    fun askEditAsText() = _state.update { it.copy(confirmText = true) }

    fun cancelEditAsText() = _state.update { it.copy(confirmText = false) }

    /** The formatting and images are dropped on the next save: [save] sends the text as plain lines. */
    fun confirmEditAsText() = _state.update { it.copy(confirmText = false, editable = true, previewHtml = null) }

    fun onName(value: String) = _state.update { it.copy(name = value, error = null) }

    fun onText(value: String) = _state.update { it.copy(text = value, error = null) }

    fun save() {
        val s = _state.value
        if (s.saving || s.loading) return
        val name = s.name.trim()
        if (name.isEmpty()) {
            _state.update { it.copy(error = SettingsError.NameRequired) }
            return
        }
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) {
                if (id == null) {
                    api.signaturesCreate(CreateSignatureBody(name, SignatureText.toHtml(s.text))).bodyOrThrow()
                } else {
                    // A formatted signature keeps its HTML: only its name changes here.
                    val html = if (s.editable) SignatureText.toHtml(s.text) else null
                    api.signaturesUpdate(id, UpdateSignatureBody(name = name, html = html)).bodyOrThrow()
                }
            }
                .onSuccess { _state.update { it.copy(saving = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError) } }
        }
    }

    fun askDelete() = _state.update { it.copy(confirmDelete = true) }

    fun cancelDelete() = _state.update { it.copy(confirmDelete = false) }

    fun delete() {
        val id = id ?: return
        _state.update { it.copy(confirmDelete = false, saving = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.signaturesDelete(id).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(saving = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError) } }
        }
    }

    private companion object {
        val IMAGE = Regex("""/api/signature-images/([0-9a-fA-F-]{36})""")
    }
}
