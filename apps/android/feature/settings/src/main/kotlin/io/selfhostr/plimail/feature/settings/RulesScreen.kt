package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

@Composable
fun RulesRoute(onBack: () -> Unit, onOpen: (String?) -> Unit, viewModel: RulesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.load()
        onPauseOrDispose {}
    }
    RulesScreen(state, onBack, onOpen, viewModel::setEnabled, viewModel::load)
}

/**
 * iOS RulesView: Règles de tri in the order the server applies them, each with its switch, « Nouvelle règle » at
 * the end, the note, then the error. iOS deletes by swiping; Android deletes from the rule's page.
 */
@Composable
internal fun RulesScreen(state: RulesUiState, onBack: () -> Unit, onOpen: (String?) -> Unit, onEnabled: (String, Boolean) -> Unit, onRetry: () -> Unit) {
    SettingsSubScreen(stringResource(R.string.settings_rules), onBack = onBack) {
        if (state.rules.isEmpty() && (state.loading || state.error != null)) {
            LoadingOrError(state.loading, state.error, onRetry)
            return@SettingsSubScreen
        }
        SettingsGroup {
            state.rules.forEach { r ->
                SettingsRow(
                    r.name,
                    supporting = r.accountId?.let { state.accounts[it] } ?: stringResource(R.string.settings_rules_all_accounts),
                    chevron = true,
                    onClick = { onOpen(r.id) },
                    trailing = {
                        Switch(
                            checked = r.enabled,
                            onCheckedChange = { onEnabled(r.id, it) },
                            enabled = r.id !in state.saving,
                        )
                    },
                )
                GroupDivider()
            }
            SettingsRow(stringResource(R.string.settings_rule_new), modifier = Modifier.testTag("newRuleRow"), icon = SettingsIcons.Add, onClick = { onOpen(null) })
        }
        Footnote(stringResource(R.string.settings_rules_note))
        ErrorLine(state.error, state.detail)
    }
}

@Composable
fun RuleEditRoute(onDone: () -> Unit, viewModel: RuleEditViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onDone() }
    RuleEditScreen(state, viewModel, onBack = onDone)
}

@Composable
private fun fieldTitle(field: String) = stringResource(
    when (field) {
        "from" -> R.string.settings_rule_field_from
        "to" -> R.string.settings_rule_field_to
        "subject" -> R.string.settings_rule_field_subject
        "body" -> R.string.settings_rule_field_body
        "header" -> R.string.settings_rule_field_header
        "has_attachment" -> R.string.settings_rule_field_attachment
        else -> R.string.settings_rule_field_read
    },
)

@Composable
private fun operatorTitle(op: String) = stringResource(
    when (op) {
        "contains" -> R.string.settings_rule_op_contains
        "not_contains" -> R.string.settings_rule_op_not_contains
        "equals" -> R.string.settings_rule_op_equals
        "starts_with" -> R.string.settings_rule_op_starts_with
        "ends_with" -> R.string.settings_rule_op_ends_with
        else -> R.string.settings_rule_op_regex
    },
)

@Composable
private fun actionTitle(type: String) = stringResource(
    when (type) {
        "move" -> R.string.settings_rule_action_move
        "archive" -> R.string.settings_rule_action_archive
        "delete" -> R.string.settings_rule_action_delete
        "forward" -> R.string.settings_rule_action_forward
        "mark_read" -> R.string.settings_rule_action_mark_read
        "star" -> R.string.settings_rule_action_star
        "set_category" -> R.string.settings_rule_action_category
        else -> R.string.settings_rule_action_notify
    },
)

@Composable
private fun categoryTitle(category: String) = stringResource(
    when (category) {
        "primary" -> R.string.settings_category_primary
        "newsletter" -> R.string.settings_category_newsletter
        "promotion" -> R.string.settings_category_promotion
        "automated" -> R.string.settings_category_automated
        else -> R.string.settings_category_social
    },
)

@Composable
internal fun RuleEditScreen(state: RuleEditUiState, vm: RuleEditViewModel, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    val draft = state.draft
    SettingsSubScreen(
        stringResource(if (state.isNew) R.string.settings_rule_new else R.string.settings_rule_edit),
        onBack = onBack,
    ) {
        if (state.loading || !state.loaded) {
            LoadingOrError(state.loading, state.error, vm::load)
            return@SettingsSubScreen
        }
        if (draft == null) {
            // Something the form cannot show: the rule keeps what it has, and can be switched or deleted.
            Text(state.name, style = TextStyle(fontSize = FontSize.input), color = colors.ink)
            Footnote(stringResource(R.string.settings_rule_locked))
            SettingsGroup { SwitchRow(stringResource(R.string.settings_rule_enabled), state.enabled, vm::setEnabled) }
        } else {
            PlimailTextField(draft.name, { v -> vm.edit { it.copy(name = v) } }, stringResource(R.string.settings_rule_name))
            PickerField(
                stringResource(R.string.settings_rule_account),
                listOf<Pair<String?, String>>(null to stringResource(R.string.settings_rules_all_accounts)) + state.accounts,
                draft.accountId,
                { v -> vm.edit { it.copy(accountId = v) } },
            )
            SettingsGroup { SwitchRow(stringResource(R.string.settings_rule_enabled), draft.enabled, { v -> vm.edit { it.copy(enabled = v) } }) }

            PageLabel(stringResource(R.string.settings_rule_if))
            PickerField(
                stringResource(R.string.settings_rule_logic),
                listOf(
                    "all" to stringResource(R.string.settings_rule_logic_all),
                    "any" to stringResource(R.string.settings_rule_logic_any),
                ),
                if (draft.all) "all" else "any",
                { v -> vm.edit { it.copy(all = v != "any") } },
            )
            draft.conditions.forEachIndexed { i, c ->
                Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                    PickerField(
                        stringResource(R.string.settings_rule_field),
                        RuleDraft.FIELDS.map { it to fieldTitle(it) },
                        c.field,
                        { v -> vm.changeCondition(i) { it.copy(field = v ?: "from", value = if (v == "read_status") "read" else it.value) } },
                    )
                    if (c.field == "header") {
                        PlimailTextField(c.headerName, { v -> vm.changeCondition(i) { it.copy(headerName = v) } }, stringResource(R.string.settings_rule_header_name))
                    }
                    if (c.field == "read_status") {
                        PickerField(
                            stringResource(R.string.settings_rule_state),
                            listOf("read" to stringResource(R.string.settings_rule_read), "unread" to stringResource(R.string.settings_rule_unread)),
                            c.value.ifEmpty { "read" },
                            { v -> vm.changeCondition(i) { it.copy(value = v ?: "read") } },
                        )
                    } else if (c.field != "has_attachment") {
                        PickerField(
                            stringResource(R.string.settings_rule_operator),
                            RuleDraft.OPERATORS.map { it to operatorTitle(it) },
                            c.op,
                            { v -> vm.changeCondition(i) { it.copy(op = v ?: "contains") } },
                        )
                        PlimailTextField(c.value, { v -> vm.changeCondition(i) { it.copy(value = v) } }, stringResource(R.string.settings_rule_value))
                    }
                    if (draft.conditions.size > 1) TextButton(onClick = { vm.removeCondition(i) }) { Text(stringResource(R.string.settings_rule_remove_condition), color = colors.warningInk) }
                }
            }
            SecondaryButton(stringResource(R.string.settings_rule_add_condition), onClick = vm::addCondition)

            PageLabel(stringResource(R.string.settings_rule_then))
            draft.actions.forEachIndexed { i, a ->
                Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                    PickerField(
                        stringResource(R.string.settings_rule_action),
                        RuleDraft.TYPES.map { it to actionTitle(it) },
                        a.type,
                        { v -> vm.changeAction(i) { it.copy(type = v ?: "archive", value = "") } },
                    )
                    when (a.type) {
                        "move" -> PlimailTextField(a.value, { v -> vm.changeAction(i) { it.copy(value = v) } }, stringResource(R.string.settings_rule_folder))
                        "forward" -> PlimailTextField(
                            a.value,
                            { v -> vm.changeAction(i) { it.copy(value = v) } },
                            stringResource(R.string.settings_rule_address),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                        )
                        "set_category" -> PickerField(
                            stringResource(R.string.settings_rule_category),
                            listOf<Pair<String?, String>>("" to stringResource(R.string.settings_rule_choose)) + RuleDraft.CATEGORIES.map { it to categoryTitle(it) },
                            a.value,
                            { v -> vm.changeAction(i) { it.copy(value = v.orEmpty()) } },
                        )
                    }
                    if (draft.actions.size > 1) TextButton(onClick = { vm.removeAction(i) }) { Text(stringResource(R.string.settings_rule_remove_action), color = colors.warningInk) }
                }
            }
            SecondaryButton(stringResource(R.string.settings_rule_add_action), onClick = vm::addAction)
            SettingsGroup { SwitchRow(stringResource(R.string.settings_rule_stop), draft.stop, { v -> vm.edit { it.copy(stop = v) } }) }
        }
        ErrorLine(state.error, state.detail)
        state.problem?.let { Text(stringResource(it.message), style = TextStyle(fontSize = FontSize.md), color = colors.warningInk) }
        PageButton(
            stringResource(R.string.settings_save),
            primary = true,
            enabled = !state.saving,
            busy = state.saving,
            modifier = Modifier.testTag("saveRule"),
            onClick = if (draft == null) vm::saveSwitch else vm::save,
        )
        if (!state.isNew) {
            PageButton(stringResource(R.string.settings_rule_delete), primary = false, enabled = !state.saving, onClick = vm::askDelete)
        }
    }
    if (state.confirmDelete) {
        AlertDialog(
            onDismissRequest = vm::cancelDelete,
            title = { Text(stringResource(R.string.settings_rule_delete_title)) },
            confirmButton = { TextButton(onClick = vm::delete) { Text(stringResource(R.string.settings_rule_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = vm::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}
