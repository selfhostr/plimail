package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * "Envoyer plus tard": three ready times (1 hour, tomorrow 08:00, next Monday 08:00) and "Choisir une date et une
 * heure", which asks for a day then a time. Same choices as the web composer.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ScheduleDialog(onPick: (ZonedDateTime) -> Unit, onDismiss: () -> Unit) {
    val zone = remember { ZoneId.systemDefault() }
    val now = remember { ZonedDateTime.now(zone) }
    var step by remember { mutableStateOf(ScheduleStep.Presets) }
    var day by remember { mutableStateOf<LocalDate?>(null) }
    when (step) {
        ScheduleStep.Presets -> AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text(stringResource(R.string.compose_schedule_title)) },
            text = {
                Column {
                    PresetRow(stringResource(R.string.compose_in_one_hour), SchedulePresets.inOneHour(now)) { onPick(it) }
                    PresetRow(stringResource(R.string.compose_tomorrow_morning), SchedulePresets.tomorrowMorning(now)) { onPick(it) }
                    PresetRow(stringResource(R.string.compose_monday_morning), SchedulePresets.nextMondayMorning(now)) { onPick(it) }
                    Text(
                        stringResource(R.string.compose_pick_date),
                        modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable { step = ScheduleStep.Day }
                            .padding(vertical = Space.s4),
                        color = PlimailTheme.colors.ink,
                        style = TextStyle(fontSize = FontSize.input),
                    )
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.compose_undo)) } },
        )
        ScheduleStep.Day -> {
            val tomorrow = SchedulePresets.tomorrowMorning(now)
            val state = rememberDatePickerState(initialSelectedDateMillis = tomorrow.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
            DatePickerDialog(
                onDismissRequest = onDismiss,
                confirmButton = {
                    TextButton(
                        enabled = state.selectedDateMillis != null,
                        onClick = {
                            day = state.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate() }
                            step = ScheduleStep.Time
                        },
                    ) { Text(stringResource(R.string.compose_pick_time)) }
                },
                dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.compose_undo)) } },
            ) { DatePicker(state = state) }
        }
        ScheduleStep.Time -> {
            val state = rememberTimePickerState(initialHour = 8, initialMinute = 0, is24Hour = uses24Hour())
            AlertDialog(
                onDismissRequest = onDismiss,
                title = { Text(stringResource(R.string.compose_pick_time)) },
                text = { TimePicker(state = state) },
                confirmButton = {
                    TextButton(onClick = { day?.let { onPick(ZonedDateTime.of(it, LocalTime.of(state.hour, state.minute), zone)) } }) {
                        Text(stringResource(R.string.compose_schedule))
                    }
                },
                dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.compose_undo)) } },
            )
        }
    }
}

private enum class ScheduleStep { Presets, Day, Time }

@Composable
private fun PresetRow(label: String, at: ZonedDateTime, onPick: (ZonedDateTime) -> Unit) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable { onPick(at) }.padding(vertical = Space.s2),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(label, color = colors.ink, style = TextStyle(fontSize = FontSize.input))
        Text(scheduleLabel(at.toInstant(), at.zone, uses24Hour()), color = colors.ink3, style = TextStyle(fontSize = FontSize.xs, textAlign = TextAlign.Start))
    }
}

/** "lundi 8 décembre, 08:00" in the phone's language; [h24]: the user's clock (Réglages > Apparence). */
internal fun scheduleLabel(at: Instant, zone: ZoneId = ZoneId.systemDefault(), h24: Boolean = true): String {
    val moment = at.atZone(zone)
    return DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.getDefault()).format(moment) + ", " + clockText(moment.toLocalTime(), h24)
}
