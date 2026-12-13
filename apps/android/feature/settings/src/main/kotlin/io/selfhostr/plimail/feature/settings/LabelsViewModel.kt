package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.models.MailLabelCreateBody
import io.selfhostr.plimail.api.models.MailLabelUpdateBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class LabelItem(val id: String, val name: String, val color: String)

/** The label being created ([id] null) or edited in the dialog. */
data class LabelDraft(val id: String?, val name: String, val color: String)

data class LabelsUiState(
    val labels: List<LabelItem> = emptyList(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    val detail: String? = null,
    val editing: LabelDraft? = null,
    val removing: LabelItem? = null,
    val saving: Boolean = false,
)

/** Étiquettes: create, rename, recolour, delete. */
@HiltViewModel
class LabelsViewModel @Inject constructor(private val api: LabelsApi) : ViewModel() {
    private val _state = MutableStateFlow(LabelsUiState())
    val state: StateFlow<LabelsUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.labelsList().bodyOrThrow().labels.map { LabelItem(it.id, it.name, it.color) } }
                .onSuccess { list -> _state.update { it.copy(labels = list, loading = false) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun create() = _state.update { it.copy(editing = LabelDraft(null, "", COLORS[5]), error = null, detail = null) }

    fun edit(label: LabelItem) = _state.update { it.copy(editing = LabelDraft(label.id, label.name, label.color), error = null, detail = null) }

    fun onName(value: String) = _state.update { s -> s.copy(editing = s.editing?.copy(name = value)) }

    fun onColor(value: String) = _state.update { s -> s.copy(editing = s.editing?.copy(color = value)) }

    fun cancelEdit() = _state.update { it.copy(editing = null) }

    fun save() {
        val s = _state.value
        val draft = s.editing ?: return
        val name = draft.name.trim()
        if (s.saving || name.isEmpty()) return
        _state.update { it.copy(saving = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) {
                if (draft.id == null) api.labelsCreate(MailLabelCreateBody(name, draft.color)).bodyOrThrow()
                else api.labelsUpdate(draft.id, MailLabelUpdateBody(name, draft.color)).bodyOrThrow()
            }
                .onSuccess { _state.update { it.copy(saving = false, editing = null) } }
                .onFailure { e -> _state.update { it.copy(saving = false, editing = null, error = e.settingsError, detail = e.settingsDetail) } }
            load()
        }
    }

    fun askDelete(label: LabelItem) = _state.update { it.copy(removing = label) }

    fun cancelDelete() = _state.update { it.copy(removing = null) }

    fun delete() {
        val label = _state.value.removing ?: return
        _state.update { it.copy(removing = null, saving = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.labelsDelete(label.id).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(saving = false) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError, detail = e.settingsDetail) } }
            load()
        }
    }

    companion object {
        /** The swatches of the web and of iOS. */
        val COLORS = listOf("#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899")
    }
}
