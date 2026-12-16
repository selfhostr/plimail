package io.selfhostr.plimail.feature.agenda

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.core.content.ContextCompat
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.EditorHeader
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneOffset

/** A date or a time being picked: which end, and what. */
private enum class Picking { StartDate, StartTime, EndDate, EndTime }

/** Create or edit an event: title, calendar, dates, repeat, reminder, place, guests, notes. */
@Composable
fun EventEditorScreen(state: AgendaUiState, editor: EditorState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    var picking by remember { mutableStateOf<Picking?>(null) }
    val one = editor.scope == EditScope.This
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            // iOS EditorHeader: the cross closes without saving, the check saves.
            val canSave = !editor.saving && editor.calendarId.isNotEmpty() && editor.title.isNotBlank()
            EditorHeader(
                onClose = actions::closeEditor,
                confirmIcon = Symbols.Check,
                confirmLabel = stringResource(if (editor.isNew) R.string.editor_add else R.string.editor_save),
                canConfirm = canSave,
                busy = editor.saving,
                onConfirm = actions::save,
                title = stringResource(if (editor.isNew) R.string.editor_new else R.string.editor_edit),
                closeLabel = stringResource(R.string.editor_close),
            )
            Column(
                modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = Space.s8, vertical = Space.s6),
                verticalArrangement = Arrangement.spacedBy(Space.s8),
            ) {
                editor.error?.let { Text(errorText(it), fontSize = FontSize.md, color = colors.warningInk) }
                if (one) FootNote(stringResource(R.string.editor_this_only))
                PlimailTextField(
                    value = editor.title,
                    onValueChange = { v -> actions.updateEditor { it.copy(title = v) } },
                    label = stringResource(R.string.editor_title),
                    placeholder = stringResource(R.string.editor_title_placeholder),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                )
                val calendars = state.writableCalendars
                if (!one && calendars.size > 1) {
                    val current = calendars.firstOrNull { it.id == editor.calendarId }
                    Chooser(
                        label = stringResource(R.string.event_calendar),
                        value = current?.label.orEmpty(),
                        dot = parseColor(current?.color, colors.info),
                        options = calendars.map { it.label to parseColor(it.color, colors.info) },
                    ) { i -> actions.updateEditor { it.withCalendar(calendars[i].id, state) } }
                }
                if (state.calendar(editor.calendarId) != null) {
                    ColorRow(state, editor) { c -> actions.updateEditor { it.copy(color = c) } }
                }

                SwitchRow(stringResource(R.string.editor_all_day), editor.allDay, actions::setAllDay)
                DateTimeRow(
                    label = stringResource(R.string.editor_start),
                    value = editor.start,
                    allDay = editor.allDay,
                    onDate = { picking = Picking.StartDate },
                    onTime = { picking = Picking.StartTime },
                )
                DateTimeRow(
                    label = stringResource(R.string.editor_end),
                    value = editor.end,
                    allDay = editor.allDay,
                    error = !editor.datesValid,
                    onDate = { picking = Picking.EndDate },
                    onTime = { picking = Picking.EndTime },
                )

                if (!one) {
                    if (editor.customRepeat) {
                        Chooser(stringResource(R.string.event_repeat), stringResource(R.string.editor_repeat_custom), options = emptyList()) {}
                    } else {
                        val repeats = Repeat.entries
                        Chooser(stringResource(R.string.event_repeat), repeatLabel(editor.repeat), options = repeats.map { repeatLabel(it) to null }) { i ->
                            actions.updateEditor { it.copy(repeat = repeats[i]) }
                        }
                    }
                }
                Reminders(editor, actions)

                PlimailTextField(
                    value = editor.location,
                    onValueChange = { v -> actions.updateEditor { it.copy(location = v) } },
                    label = stringResource(R.string.event_location),
                    placeholder = stringResource(R.string.editor_location_placeholder),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                )

                if (!one && (editor.isNew || editor.occurrence?.organizerIsMe == true)) {
                    Attendees(editor, actions)
                }

                PlimailTextField(
                    value = editor.notes,
                    onValueChange = { v -> actions.updateEditor { it.copy(notes = v) } },
                    label = stringResource(R.string.event_notes),
                    placeholder = stringResource(R.string.editor_notes_placeholder),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                )
            }
        }
    }
    when (picking) {
        Picking.StartDate -> DateDialog(editor.start.toLocalDate(), { picking = null }) { d -> actions.setStart(d.atTime(editor.start.toLocalTime())) }
        Picking.EndDate -> DateDialog(editor.end.toLocalDate(), { picking = null }) { d ->
            actions.updateEditor { it.copy(end = d.atTime(it.end.toLocalTime())) }
        }
        Picking.StartTime -> TimeDialog(editor.start.toLocalTime(), { picking = null }) { t -> actions.setStart(editor.start.toLocalDate().atTime(t)) }
        Picking.EndTime -> TimeDialog(editor.end.toLocalTime(), { picking = null }) { t ->
            actions.updateEditor { it.copy(end = it.end.toLocalDate().atTime(t)) }
        }
        null -> Unit
    }
}

@Composable
private fun FieldLabel(text: String) = Text(text, fontSize = FontSize.md, color = PlimailTheme.colors.ink2)

/** The 50 high box of a text field, for a value picked rather than typed. */
@Composable
private fun FieldBox(modifier: Modifier = Modifier, error: Boolean = false, onClick: (() -> Unit)?, content: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(12.dp)
    Box(
        modifier = modifier
            .heightIn(min = Size.field)
            .background(colors.surface2, shape)
            .border(1.dp, if (error) colors.warning else colors.lineStrong, shape)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = Space.s7),
        contentAlignment = Alignment.CenterStart,
    ) { content() }
}

@Composable
private fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value = checked, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, modifier = Modifier.weight(1f), fontSize = FontSize.input, color = colors.ink)
        Switch(
            checked = checked,
            onCheckedChange = null,
            colors = SwitchDefaults.colors(
                checkedTrackColor = colors.signal,
                checkedThumbColor = androidx.compose.ui.graphics.Color.White,
                uncheckedTrackColor = colors.surface2,
                uncheckedBorderColor = colors.lineStrong,
                uncheckedThumbColor = colors.ink2,
            ),
        )
    }
}

@Composable
private fun DateTimeRow(label: String, value: LocalDateTime, allDay: Boolean, error: Boolean = false, onDate: () -> Unit, onTime: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        FieldLabel(label)
        Row(horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
            FieldBox(Modifier.weight(1f), error = error, onClick = onDate) {
                Text(shortDate(value.toLocalDate()), fontSize = FontSize.input, color = PlimailTheme.colors.ink)
            }
            if (!allDay) {
                FieldBox(error = error, onClick = onTime) {
                    Text(formatTime(value.toLocalTime()), fontSize = FontSize.input, color = PlimailTheme.colors.ink)
                }
            }
        }
    }
}

/** A field that opens a menu of [options] (label, optional colour dot); no options: shown, not editable. */
@Composable
private fun Chooser(
    label: String?,
    value: String,
    dot: androidx.compose.ui.graphics.Color? = null,
    options: List<Pair<String, androidx.compose.ui.graphics.Color?>>,
    modifier: Modifier = Modifier,
    onPick: (Int) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val colors = PlimailTheme.colors
    Column(modifier, verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        if (label != null) FieldLabel(label)
        Box {
            FieldBox(Modifier.fillMaxWidth(), onClick = if (options.isEmpty()) null else ({ open = true })) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s5)) {
                    if (dot != null) Box(Modifier.size(12.dp).background(dot, CircleShape))
                    Text(value, modifier = Modifier.weight(1f), fontSize = FontSize.input, color = if (options.isEmpty()) colors.ink2 else colors.ink)
                    if (options.isNotEmpty()) Icon(AgendaIcons.Next, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
                }
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEachIndexed { i, (text, color) ->
                    DropdownMenuItem(
                        text = { Text(text) },
                        leadingIcon = color?.let { c -> { Box(Modifier.size(12.dp).background(c, CircleShape)) } },
                        onClick = {
                            open = false
                            onPick(i)
                        },
                    )
                }
            }
        }
    }
}

/** The palette colours a calendar offers, by name for TalkBack; any other hex is read as it is. */
@Composable
private fun colorName(hex: String): String = when (hex) {
    "#4b6bff" -> stringResource(R.string.color_blue)
    "#2fd17c" -> stringResource(R.string.color_green)
    "#f2b033" -> stringResource(R.string.color_yellow)
    "#ef5b5b" -> stringResource(R.string.color_red)
    "#a36bff" -> stringResource(R.string.color_purple)
    "#2cc4d6" -> stringResource(R.string.color_cyan)
    "#ff7ab8" -> stringResource(R.string.color_pink)
    "#c9cdd3" -> stringResource(R.string.color_gray)
    else -> hex
}

/**
 * "Couleur": the calendar's colour first (null), then the colours the calendar offers (`eventColors`), as round
 * swatches; the one on has a check. Refreshed with the calendar, since each one offers its own.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColorRow(state: AgendaUiState, editor: EditorState, onPick: (String?) -> Unit) {
    val colors = PlimailTheme.colors
    val calendarColor = parseColor(state.calendar(editor.calendarId)?.color, colors.info)
    val chosen = state.chosenColor(editor)
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        FieldLabel(stringResource(R.string.editor_color))
        FlowRow(Modifier.fillMaxWidth().selectableGroup()) {
            state.colorChoices(editor.calendarId).forEach { hex ->
                val fill = if (hex == null) calendarColor else parseColor(hex, colors.info)
                val label = if (hex == null) stringResource(R.string.editor_calendar_color) else colorName(hex)
                val on = hex == chosen
                Box(
                    modifier = Modifier
                        .size(Size.touch)
                        .selectable(selected = on, role = Role.RadioButton) { onPick(hex) }
                        .semantics { contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .then(if (on) Modifier.border(2.dp, colors.ink, CircleShape) else Modifier)
                            .padding(if (on) 3.dp else 0.dp)
                            .background(fill, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (on) Icon(Symbols.Check, contentDescription = null, tint = if (fill.luminance() > 0.5f) Color.Black else Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }
    }
}

/** Up to five reminders, each its own line with a cross; "Ajouter un rappel" under them. */
@Composable
private fun Reminders(editor: EditorState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    // The reminders ring as notifications: asked for when the first one is added (Android 13 and later).
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        FieldLabel(stringResource(R.string.editor_reminders))
        editor.reminders.forEachIndexed { index, reminder ->
            val label = when (reminder) {
                is EventReminder.Before -> reminderLabel(reminder.minutes)
                is EventReminder.At -> stringResource(R.string.reminder_at, absoluteLabel(reminder.instant))
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
                when (reminder) {
                    is EventReminder.Before -> {
                        val choices = (ReminderChoices + reminder.minutes).distinct().sorted()
                        Chooser(null, label, options = choices.map { reminderLabel(it) to null }, modifier = Modifier.weight(1f)) { i ->
                            actions.setReminder(index, choices[i])
                        }
                    }
                    is EventReminder.At -> FieldBox(Modifier.weight(1f), onClick = null) {
                        Text(label, fontSize = FontSize.input, color = colors.ink2)
                    }
                }
                IconButton(onClick = { actions.removeReminder(index) }, modifier = Modifier.size(Size.touch)) {
                    Icon(AgendaIcons.Close, contentDescription = stringResource(R.string.editor_remove_reminder, label), tint = colors.ink2, modifier = Modifier.size(18.dp))
                }
            }
        }
        if (editor.reminders.size < MaxReminders) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Size.touch)
                    .clickable(role = Role.Button) {
                        if (editor.reminders.isEmpty() && Build.VERSION.SDK_INT >= 33 &&
                            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                        ) {
                            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                        actions.addReminder()
                    },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
            ) {
                Icon(AgendaIcons.Plus, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
                Text(stringResource(R.string.editor_add_reminder), fontSize = FontSize.input, color = colors.ink)
            }
        }
    }
}

private val absoluteFormat = java.time.format.DateTimeFormatter.ofPattern("EEE d MMM yyyy HH:mm", French)

/** A fixed reminder, in the device's zone. */
private fun absoluteLabel(instant: String): String =
    runCatching { absoluteFormat.format(Instant.parse(instant).atZone(java.time.ZoneId.systemDefault())) }.getOrDefault(instant)

@Composable
private fun Attendees(editor: EditorState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        PlimailTextField(
            value = editor.attendeeInput,
            onValueChange = actions::onAttendeeInput,
            label = stringResource(R.string.event_attendees),
            placeholder = stringResource(R.string.editor_attendee_placeholder),
            error = if (editor.attendeeError) stringResource(R.string.agenda_error_attendee) else null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { actions.addAttendee() }),
            trailing = if (editor.attendeeInput.isNotBlank()) {
                { TextButton(onClick = actions::addAttendee) { Text(stringResource(R.string.editor_add_attendee)) } }
            } else {
                null
            },
        )
        editor.attendees.forEach { email ->
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
            ) {
                Icon(AgendaIcons.People, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                Text(email, modifier = Modifier.weight(1f), fontSize = FontSize.base, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconButton(onClick = { actions.removeAttendee(email) }, modifier = Modifier.size(Size.touch)) {
                    Icon(AgendaIcons.Close, contentDescription = stringResource(R.string.editor_remove_attendee, email), tint = colors.ink2, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DateDialog(initial: LocalDate, onDismiss: () -> Unit, onPick: (LocalDate) -> Unit) {
    val picker = rememberDatePickerState(initialSelectedDateMillis = initial.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                picker.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }
                onDismiss()
            }) { Text(stringResource(R.string.editor_ok)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.event_cancel)) } },
    ) { DatePicker(state = picker) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeDialog(initial: LocalTime, onDismiss: () -> Unit, onPick: (LocalTime) -> Unit) {
    val picker = rememberTimePickerState(initialHour = initial.hour, initialMinute = initial.minute, is24Hour = true)
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                onPick(LocalTime.of(picker.hour, picker.minute))
                onDismiss()
            }) { Text(stringResource(R.string.editor_ok)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.event_cancel)) } },
        text = { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { TimePicker(state = picker) } },
        containerColor = PlimailTheme.colors.surfaceRaised,
    )
}
