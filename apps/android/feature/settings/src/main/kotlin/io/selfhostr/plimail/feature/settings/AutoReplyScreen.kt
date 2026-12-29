package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.clickable
import androidx.compose.material3.SelectableDates
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.sp
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.ui.appLocale
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

@Composable
fun AutoReplyRoute(onBack: () -> Unit, viewModel: AutoReplyViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    AutoReplyScreen(state, viewModel, onBack)
}

/**
 * iOS AutoReplyView: the account, then a card with « Répondre automatiquement », « Entre deux dates » (Du, Au) and
 * the days between two replies to a sender, the server's reason under it; « Message » with the subject and the
 * text; the error, then « Enregistrer », which reads « Enregistré » once saved and until the next change.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AutoReplyScreen(state: AutoReplyUiState, vm: AutoReplyViewModel, onBack: () -> Unit) {
    val form = state.form
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsSubScreen(stringResource(R.string.settings_autoreply), onBack = onBack) {
        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, vm::start)
            if (!state.loading && state.error == null) Footnote(stringResource(R.string.settings_accounts_empty))
            return@SettingsSubScreen
        }
        IosCard {
            PickerRow(
                stringResource(R.string.settings_autoreply_account),
                options = state.accounts.map { it.email },
                selected = state.accounts.indexOfFirst { it.id == state.accountId }.takeIf { it >= 0 },
                enabled = !state.saving,
                line = false,
            ) { vm.select(state.accounts[it].id) }
        }
        if (form == null) {
            LoadingOrError(state.loading, state.error, { state.accountId?.let(vm::select) ?: vm.start() })
            return@SettingsSubScreen
        }
        IosCard {
            ToggleRow(stringResource(R.string.settings_autoreply_enabled), form.enabled) { v -> vm.edit { it.copy(enabled = v) } }
            ToggleRow(stringResource(R.string.settings_autoreply_dates), state.useDates, line = true, onChange = vm::setUseDates)
            if (state.useDates) {
                DateRow(stringResource(R.string.settings_autoreply_from), form.startDate) { picking = "start" }
                DateRow(stringResource(R.string.settings_autoreply_to), form.endDate) { picking = "end" }
            }
            StepperRow(
                pluralStringResource(R.plurals.settings_autoreply_interval, form.intervalDays, form.intervalDays),
                form.intervalDays,
                INTERVAL,
                line = false,
                onChange = vm::setInterval,
            )
        }
        form.engineReason?.let { Footnote(it) }
        PageLabel(stringResource(R.string.settings_autoreply_message_section))
        IosCard {
            PickerRow(
                stringResource(R.string.settings_autoreply_subject_mode),
                options = listOf(stringResource(R.string.settings_autoreply_subject_custom), stringResource(R.string.settings_autoreply_subject_reply)),
                selected = if (form.customSubject) 0 else 1,
            ) { i -> vm.edit { it.copy(customSubject = i == 0) } }
            if (form.customSubject) {
                FieldRow(form.subject, { v -> vm.edit { it.copy(subject = v) } }, stringResource(R.string.settings_autoreply_subject))
            }
            FieldRow(
                form.bodyText,
                { v -> vm.edit { it.copy(bodyText = v) } },
                stringResource(R.string.settings_autoreply_message),
                minLines = 5,
                line = false,
            )
        }
        ErrorLine(state.error, state.detail)
        PageButton(
            stringResource(if (state.saved) R.string.settings_autoreply_saved else R.string.settings_save),
            primary = true,
            enabled = !state.saving,
            busy = state.saving,
            modifier = Modifier.testTag("saveAutoReply"),
            onClick = vm::save,
        )
    }
    val which = picking
    if (which != null && form != null) {
        val current = (if (which == "start") form.startDate else form.endDate)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        // « Au » starts at « Du », as the iOS DatePicker `in: start...`.
        val floor = if (which == "end") form.startDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } else null
        val pickerState = rememberDatePickerState(
            initialSelectedDateMillis = current?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli(),
            selectableDates = object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long): Boolean =
                    floor == null || !Instant.ofEpochMilli(utcTimeMillis).atZone(ZoneOffset.UTC).toLocalDate().isBefore(floor)
            },
        )
        DatePickerDialog(
            onDismissRequest = { picking = null },
            confirmButton = {
                TextButton(onClick = {
                    pickerState.selectedDateMillis?.let { ms ->
                        val day = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate().toString()
                        if (which == "start") vm.setStart(day) else vm.setEnd(day)
                    }
                    picking = null
                }) { Text(stringResource(R.string.settings_save)) }
            },
            dismissButton = { TextButton(onClick = { picking = null }) { Text(stringResource(R.string.settings_cancel)) } },
        ) { DatePicker(state = pickerState) }
    }
}

/** « Du » or « Au »: the day in the phone's format, a tap opens the date picker. */
@Composable
private fun DateRow(title: String, day: String?, onClick: () -> Unit) {
    val label = day?.let { runCatching { LocalDate.parse(it).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(appLocale())) }.getOrNull() ?: it }.orEmpty()
    PageRow(title, modifier = Modifier.clickable(role = Role.Button, onClick = onClick)) {
        Text(label, modifier = Modifier.weight(1f, fill = false), style = TextStyle(fontSize = 16.sp), color = PlimailTheme.colors.ink2)
    }
}
