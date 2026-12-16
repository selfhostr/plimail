package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.RulesApi
import io.selfhostr.plimail.api.models.InboxRuleRow
import io.selfhostr.plimail.api.models.RuleBody
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import javax.inject.Inject

data class RuleCondition(val field: String = "from", val op: String = "contains", val value: String = "", val headerName: String = "")

data class RuleAction(val type: String = "archive", val value: String = "")

/** What the rule form edits. A row with anything else in it has no draft: it is listed, switched and deleted only. */
data class RuleDraft(
    val name: String = "",
    val accountId: String? = null,
    val all: Boolean = true,
    val conditions: List<RuleCondition> = listOf(RuleCondition()),
    val actions: List<RuleAction> = listOf(RuleAction()),
    val stop: Boolean = false,
    val enabled: Boolean = true,
) {
    /** The first thing wrong with the form, or null. */
    fun problem(): RuleProblem? {
        if (name.isBlank()) return RuleProblem.Name
        for (c in conditions) {
            if (c.field == "has_attachment" || c.field == "read_status") continue
            if (c.value.isBlank()) return RuleProblem.ConditionValue
            if (c.field == "header" && c.headerName.isBlank()) return RuleProblem.HeaderName
        }
        for (a in actions) {
            if (a.type == "move" && a.value.isBlank()) return RuleProblem.Folder
            if (a.type == "forward" && !a.value.contains("@")) return RuleProblem.Address
            if (a.type == "set_category" && a.value.isEmpty()) return RuleProblem.Category
        }
        return null
    }

    fun conditionsJson(): List<JsonElement> =
        conditions.map { c ->
            when (c.field) {
                "has_attachment" -> JsonObject(mapOf("field" to JsonPrimitive(c.field)))
                "read_status" -> JsonObject(mapOf("field" to JsonPrimitive(c.field), "value" to JsonPrimitive(c.value.ifEmpty { "read" })))
                else -> JsonObject(
                    buildMap {
                        put("field", JsonPrimitive(c.field))
                        put("operator", JsonPrimitive(c.op))
                        put("value", JsonPrimitive(c.value))
                        if (c.field == "header") put("headerName", JsonPrimitive(c.headerName.trim()))
                    },
                )
            }
        }

    fun actionsJson(): List<JsonElement> =
        actions.map { a ->
            if (a.type in VALUED_ACTIONS) JsonObject(mapOf("type" to JsonPrimitive(a.type), "value" to JsonPrimitive(a.value.trim())))
            else JsonObject(mapOf("type" to JsonPrimitive(a.type)))
        }

    fun toBody() = RuleBody(
        name = JsonPrimitive(name.trim()),
        accountId = accountId,
        conditionLogic = JsonPrimitive(if (all) "AND" else "OR"),
        conditions = conditionsJson(),
        actions = actionsJson(),
        enabled = JsonPrimitive(enabled),
        stopProcessing = JsonPrimitive(stop),
    )

    companion object {
        val FIELDS = listOf("from", "to", "subject", "body", "header", "has_attachment", "read_status")
        val OPERATORS = listOf("contains", "not_contains", "equals", "starts_with", "ends_with", "regex")
        val TYPES = listOf("move", "archive", "delete", "forward", "mark_read", "star", "set_category", "notify")
        val CATEGORIES = listOf("primary", "newsletter", "promotion", "automated", "social")
        private val VALUED_ACTIONS = setOf("move", "forward", "set_category")

        /** Null when [row] holds something the form would lose when it is saved. */
        fun of(row: InboxRuleRow): RuleDraft? {
            val conditions = row.conditions.map { c ->
                val o = c as? JsonObject ?: return null
                val field = o.string("field")?.takeIf { it in FIELDS } ?: return null
                val op = o.string("operator") ?: "contains"
                if (op !in OPERATORS) return null
                if (o.keys.any { it !in setOf("field", "operator", "value", "headerName") }) return null
                RuleCondition(field, op, o.string("value").orEmpty(), o.string("headerName").orEmpty())
            }
            val actions = row.actions.map { a ->
                val o = a as? JsonObject ?: return null
                val type = o.string("type")?.takeIf { it in TYPES } ?: return null
                if (o.keys.any { it !in setOf("type", "value") }) return null
                RuleAction(type, o.string("value").orEmpty())
            }
            if (conditions.isEmpty() || actions.isEmpty()) return null
            return RuleDraft(row.name, row.accountId, row.conditionLogic != "OR", conditions, actions, row.stopProcessing, row.enabled)
        }

        private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
    }
}

enum class RuleProblem(val message: Int) {
    Name(R.string.settings_rule_problem_name),
    ConditionValue(R.string.settings_rule_problem_value),
    HeaderName(R.string.settings_rule_problem_header),
    Folder(R.string.settings_rule_problem_folder),
    Address(R.string.settings_rule_problem_address),
    Category(R.string.settings_rule_problem_category),
}

data class RuleItem(val id: String, val name: String, val accountId: String?, val enabled: Boolean)

data class RulesUiState(
    val rules: List<RuleItem> = emptyList(),
    /** Id to display name, for the line under each rule. */
    val accounts: Map<String, String> = emptyMap(),
    val loading: Boolean = true,
    val error: SettingsError? = null,
    val detail: String? = null,
    /** The ids whose switch is being saved. */
    val saving: Set<String> = emptySet(),
)

/** Règles de tri: the list, in the order the server applies them, and each rule's switch. */
@HiltViewModel
class RulesViewModel @Inject constructor(
    private val api: RulesApi,
    private val accountsApi: AccountsApi,
) : ViewModel() {
    private val _state = MutableStateFlow(RulesUiState())
    val state: StateFlow<RulesUiState> = _state.asStateFlow()
    private var rows: List<InboxRuleRow> = emptyList()

    /** Called each time the list shows, so a rule saved in the editor appears. */
    fun load() {
        _state.update { it.copy(loading = true, error = null, detail = null) }
        viewModelScope.launch {
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow() } }
            attempt(SettingsError.Load) { api.rulesList().bodyOrThrow() }
                .onSuccess { list ->
                    rows = list
                    val names = accounts.await().getOrNull()?.associate { it.id to it.emailAddress }.orEmpty()
                    _state.update { it.copy(rules = list.map(InboxRuleRow::toItem), accounts = names, loading = false) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    /**
     * `rules.update` with the row sent back whole, so a rule the form cannot represent keeps its conditions and
     * actions as they are. The switch moves at once and goes back if the server refuses.
     */
    fun setEnabled(id: String, on: Boolean) {
        val row = rows.firstOrNull { it.id == id } ?: return
        if (id in _state.value.saving) return
        setSwitch(id, on)
        _state.update { it.copy(saving = it.saving + id, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.rulesUpdate(id, row.toBody(enabled = on)).bodyOrThrow() }
                .onSuccess { saved ->
                    rows = rows.map { if (it.id == id) saved else it }
                    setSwitch(id, saved.enabled)
                }
                .onFailure { e ->
                    setSwitch(id, !on)
                    _state.update { it.copy(error = e.settingsError, detail = e.settingsDetail) }
                }
            _state.update { it.copy(saving = it.saving - id) }
        }
    }

    private fun setSwitch(id: String, on: Boolean) = _state.update { s ->
        s.copy(rules = s.rules.map { if (it.id == id) it.copy(enabled = on) else it })
    }
}

private fun InboxRuleRow.toItem() = RuleItem(id, name, accountId, enabled)

internal fun InboxRuleRow.toBody(enabled: Boolean = this.enabled) = RuleBody(
    name = JsonPrimitive(name),
    accountId = accountId,
    conditionLogic = JsonPrimitive(conditionLogic),
    conditions = conditions.map { it ?: JsonNull },
    actions = actions.map { it ?: JsonNull },
    enabled = JsonPrimitive(enabled),
    stopProcessing = JsonPrimitive(stopProcessing),
)

data class RuleEditUiState(
    val isNew: Boolean = true,
    /** Null for a rule the form cannot represent (once loaded). */
    val draft: RuleDraft? = RuleDraft(),
    val name: String = "",
    val enabled: Boolean = true,
    val accounts: List<Pair<String, String>> = emptyList(),
    val loading: Boolean = false,
    /** The rule (or, for a new one, the accounts) came back: until then the page shows loading or the error. */
    val loaded: Boolean = false,
    val saving: Boolean = false,
    val confirmDelete: Boolean = false,
    val problem: RuleProblem? = null,
    val error: SettingsError? = null,
    val detail: String? = null,
    val done: Boolean = false,
)

/** Create, edit, switch and delete one rule ([RuleEditDestination]); `id` null is a new one. */
@HiltViewModel
class RuleEditViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val api: RulesApi,
    private val accountsApi: AccountsApi,
) : ViewModel() {
    private val id: String? = handle["id"]
    private val _state = MutableStateFlow(RuleEditUiState(isNew = id == null, loading = true))
    val state: StateFlow<RuleEditUiState> = _state.asStateFlow()
    private var row: InboxRuleRow? = null

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, error = null, detail = null) }
        viewModelScope.launch {
            val accounts = async { attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow() } }
            attempt(SettingsError.Load) { if (id == null) null else api.rulesList().bodyOrThrow().firstOrNull { it.id == id } }
                .onSuccess { found ->
                    val list = accounts.await().getOrNull()?.map { it.id to it.emailAddress }.orEmpty()
                    if (id != null && found == null) {
                        _state.update { it.copy(loading = false, error = SettingsError.NotFound) }
                    } else {
                        row = found
                        _state.update {
                            it.copy(
                                draft = if (found == null) RuleDraft() else RuleDraft.of(found),
                                name = found?.name.orEmpty(),
                                enabled = found?.enabled ?: true,
                                accounts = list,
                                loading = false,
                                loaded = true,
                            )
                        }
                    }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun edit(change: (RuleDraft) -> RuleDraft) = _state.update { s ->
        s.draft?.let { s.copy(draft = change(it), problem = null, error = null, detail = null) } ?: s
    }

    fun addCondition() = edit { it.copy(conditions = it.conditions + RuleCondition()) }

    fun removeCondition(index: Int) = edit { d -> if (d.conditions.size > 1) d.copy(conditions = d.conditions.filterIndexed { i, _ -> i != index }) else d }

    fun changeCondition(index: Int, change: (RuleCondition) -> RuleCondition) =
        edit { d -> d.copy(conditions = d.conditions.mapIndexed { i, c -> if (i == index) change(c) else c }) }

    fun addAction() = edit { it.copy(actions = it.actions + RuleAction()) }

    fun removeAction(index: Int) = edit { d -> if (d.actions.size > 1) d.copy(actions = d.actions.filterIndexed { i, _ -> i != index }) else d }

    fun changeAction(index: Int, change: (RuleAction) -> RuleAction) =
        edit { d -> d.copy(actions = d.actions.mapIndexed { i, a -> if (i == index) change(a) else a }) }

    /** The switch of a rule the form cannot represent: saved with the next save of the screen, or at once by [saveSwitch]. */
    fun setEnabled(on: Boolean) = _state.update { s -> s.copy(enabled = on, draft = s.draft?.copy(enabled = on)) }

    fun save() {
        val s = _state.value
        val draft = s.draft ?: return
        if (s.saving || s.loading) return
        val problem = draft.problem()
        if (problem != null) {
            _state.update { it.copy(problem = problem) }
            return
        }
        _state.update { it.copy(saving = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) {
                if (id == null) api.rulesCreate(draft.toBody()).bodyOrThrow() else api.rulesUpdate(id, draft.toBody()).bodyOrThrow()
            }
                .onSuccess { _state.update { it.copy(saving = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    /** A rule the form cannot represent: only its switch is saved, the row goes back whole. */
    fun saveSwitch() {
        val s = _state.value
        val current = row ?: return
        if (s.saving || s.loading) return
        _state.update { it.copy(saving = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.rulesUpdate(current.id, current.toBody(enabled = s.enabled)).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(saving = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun askDelete() = _state.update { it.copy(confirmDelete = true) }

    fun cancelDelete() = _state.update { it.copy(confirmDelete = false) }

    fun delete() {
        val id = id ?: return
        if (_state.value.saving) return
        _state.update { it.copy(confirmDelete = false, saving = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Delete) { api.rulesDelete(id).bodyOrThrow() }
                .onSuccess { _state.update { it.copy(saving = false, done = true) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }
}
