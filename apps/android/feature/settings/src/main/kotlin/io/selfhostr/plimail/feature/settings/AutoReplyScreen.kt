package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

@Composable
fun AutoReplyRoute(onBack: () -> Unit, viewModel: AutoReplyViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    AutoReplyScreen(state, viewModel, onBack)
}

/** Répondeur d'absence: pick the account, then its reply, with the dates it runs between. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AutoReplyScreen(state: AutoReplyUiState, vm: AutoReplyViewModel, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    val form = state.form
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsSubScreen(
        stringResource(R.string.settings_autoreply),
        onBack = onBack,
        action = { SaveAction(state.saving, enabled = form != null, onClick = vm::save) },
    ) {
        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, vm::start)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_accounts_empty))
            return@SettingsSubScreen
        }
        PickerField(
            stringResource(R.string.settings_autoreply_account),
            state.accounts.map { it.id to it.email },
            state.accountId,
            { v -> v?.let(vm::select) },
        )
        if (form == null) {
            LoadingOrError(state.loading, state.error, vm::start)
            return@SettingsSubScreen
        }
        ErrorLine(state.error, state.detail)
        if (state.saved) Text(stringResource(R.string.settings_autoreply_saved), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        SettingsGroup {
            SwitchRow(stringResource(R.string.settings_autoreply_enabled), form.enabled, { v -> vm.edit { it.copy(enabled = v) } })
            GroupDivider()
            SwitchRow(stringResource(R.string.settings_autoreply_dates), state.useDates, vm::setUseDates)
            if (state.useDates) {
                GroupDivider()
                SettingsRow(stringResource(R.string.settings_autoreply_from), value = form.startDate, onClick = { picking = "start" })
                GroupDivider()
                SettingsRow(stringResource(R.string.settings_autoreply_to), value = form.endDate, onClick = { picking = "end" })
            }
        }
        form.engineReason?.let { FootNote(it) }
        PickerField(
            stringResource(R.string.settings_autoreply_interval_label),
            (1..30).map { it.toString() to pluralStringResource(R.plurals.settings_autoreply_interval, it, it) },
            form.intervalDays.toString(),
            { v -> vm.edit { it.copy(intervalDays = v?.toIntOrNull() ?: it.intervalDays) } },
        )
        PickerField(
            stringResource(R.string.settings_autoreply_subject_mode),
            listOf("custom" to stringResource(R.string.settings_autoreply_subject_custom), "reply" to stringResource(R.string.settings_autoreply_subject_reply)),
            if (form.customSubject) "custom" else "reply",
            { v -> vm.edit { it.copy(customSubject = v != "reply") } },
        )
        if (form.customSubject) {
            PlimailTextField(form.subject, { v -> vm.edit { it.copy(subject = v) } }, stringResource(R.string.settings_autoreply_subject))
        }
        Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
            Text(stringResource(R.string.settings_autoreply_message), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
            OutlinedTextField(
                value = form.bodyText,
                onValueChange = { v -> vm.edit { it.copy(bodyText = v) } },
                minLines = 5,
                textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
                shape = RoundedCornerShape(Radius.field),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2,
                    unfocusedContainerColor = colors.surface2,
                    unfocusedBorderColor = colors.lineStrong,
                    focusedBorderColor = colors.ink2,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    val which = picking
    if (which != null && form != null) {
        val current = (if (which == "start") form.startDate else form.endDate)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        val pickerState = rememberDatePickerState(initialSelectedDateMillis = current?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli())
        DatePickerDialog(
            onDismissRequest = { picking = null },
            confirmButton = {
                TextButton(onClick = {
                    pickerState.selectedDateMillis?.let { ms ->
                        val day = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate().toString()
                        vm.edit { if (which == "start") it.copy(startDate = day) else it.copy(endDate = day) }
                    }
                    picking = null
                }) { Text(stringResource(R.string.settings_save)) }
            },
            dismissButton = { TextButton(onClick = { picking = null }) { Text(stringResource(R.string.settings_cancel)) } },
        ) { DatePicker(state = pickerState) }
    }
}
