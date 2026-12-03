package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.SignaturesApi
import io.selfhostr.plimail.api.models.CreateSignatureBody
import io.selfhostr.plimail.api.models.Signature
import io.selfhostr.plimail.api.models.UpdateSignatureBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class SignatureItem(val id: String, val name: String, val preview: String)

data class SignaturesUiState(
    val signatures: List<SignatureItem> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
)

@HiltViewModel
class SignaturesViewModel @Inject constructor(private val api: SignaturesApi) : ViewModel() {
    private val _state = MutableStateFlow(SignaturesUiState())
    val state: StateFlow<SignaturesUiState> = _state.asStateFlow()

    /** Called each time the list shows, so a signature saved in the editor appears. */
    fun load() {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.signaturesList().bodyOrThrow() }
                .onSuccess { list ->
                    val items = list.map { SignatureItem(it.id, it.name, SignatureText.toText(it.html).lineSequence().firstOrNull { l -> l.isNotBlank() }.orEmpty()) }
                    _state.update { it.copy(signatures = items, loading = false) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }
}

data class SignatureEditUiState(
    val isNew: Boolean = true,
    val name: String = "",
    val text: String = "",
    /** False for a signature with formatting or images: shown read-only, to change on the web. */
    val editable: Boolean = true,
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
                        _state.update {
                            it.copy(name = sig.name, text = SignatureText.toText(sig.html), editable = SignatureText.isPlain(sig.html), loading = false)
                        }
                    }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError) } }
        }
    }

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
}
