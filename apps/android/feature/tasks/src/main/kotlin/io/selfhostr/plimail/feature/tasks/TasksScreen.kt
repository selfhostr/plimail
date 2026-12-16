package io.selfhostr.plimail.feature.tasks

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.FootNote
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** What the screen asks of its model; tests and previews pass their own. */
interface TasksActions {
    fun load() {}
    fun filter(listId: String?) {}
    fun toggleShowDone() {}
    fun toggle(task: TaskEntry) {}
    fun newTask() {}
    fun edit(task: TaskEntry) {}
    fun delete(task: TaskEntry) {}
    fun updateEditor(change: (TaskEditor) -> TaskEditor) {}
    fun closeEditor() {}
    fun save() {}
}

@Composable
fun TasksRoute(onBack: () -> Unit = {}, viewModel: TasksViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = remember(viewModel) {
        object : TasksActions {
            override fun load() = viewModel.load()
            override fun filter(listId: String?) = viewModel.filter(listId)
            override fun toggleShowDone() = viewModel.toggleShowDone()
            override fun toggle(task: TaskEntry) = viewModel.toggle(task)
            override fun newTask() = viewModel.newTask()
            override fun edit(task: TaskEntry) = viewModel.edit(task)
            override fun delete(task: TaskEntry) = viewModel.delete(task)
            override fun updateEditor(change: (TaskEditor) -> TaskEditor) = viewModel.updateEditor(change)
            override fun closeEditor() = viewModel.closeEditor()
            override fun save() = viewModel.save()
        }
    }
    TasksScreen(state, actions, onBack)
}

/** The tasks, or the editor over them. Opened from Réglages (iOS TasksView): a back arrow, no tab bar. */
@Composable
fun TasksScreen(state: TasksUiState, actions: TasksActions, onBack: () -> Unit = {}) {
    val editor = state.editor
    if (editor != null) {
        BackHandler { actions.closeEditor() }
        TaskEditorScreen(state, editor, actions)
    } else {
        TasksHome(state, actions, onBack)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TasksHome(state: TasksUiState, actions: TasksActions, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.statusBarsPadding()) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
                    Box(
                        Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onBack),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Symbols.ChevronLeft, contentDescription = stringResource(R.string.tasks_back), modifier = Modifier.size(26.dp), tint = colors.ink)
                    }
                }
                Header(state, actions)
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                PullToRefreshBox(isRefreshing = state.refreshing && state.loaded, onRefresh = actions::load, modifier = Modifier.fillMaxSize()) {
                    val rows = state.rows
                    when {
                        !state.loaded -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                        }
                        state.error != null -> Message(stringResource(errorText(state.error)), stringResource(R.string.tasks_retry), actions::load)
                        rows.isEmpty() -> Message(stringResource(R.string.tasks_empty))
                        else -> TaskList(state, rows, actions)
                    }
                }
            }
        }
    }
}

@Composable
private fun Header(state: TasksUiState, actions: TasksActions) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s4, bottom = Space.s4),
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.tasks_title),
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = FontSize.display, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (state.writableLists.isNotEmpty()) {
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::newTask),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Symbols.Add, contentDescription = stringResource(R.string.tasks_new), modifier = Modifier.size(22.dp), tint = colors.ink)
                }
            }
        }
        LazyRow(horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
            item { Chip(stringResource(R.string.tasks_filter_all), state.filter == null) { actions.filter(null) } }
            items(state.lists, key = { it.id }) { list -> Chip(list.name, state.filter == list.id) { actions.filter(list.id) } }
            item { Chip(stringResource(R.string.tasks_filter_done), state.showDone, actions::toggleShowDone) }
        }
        if (state.failedLists.isNotEmpty()) {
            Text(stringResource(R.string.tasks_unreadable, state.failedLists.joinToString(", ")), fontSize = FontSize.md, color = colors.warningInk)
        }
    }
}

/** A filter: the current one in `ink`, the others outlined. 44 dp to touch, 30 dp drawn. */
@Composable
private fun Chip(label: String, selected: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier
            .heightIn(min = Size.touch)
            .semantics { this.contentDescription = label }
            .clickable(role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .heightIn(min = 30.dp)
                .background(if (selected) colors.primary else colors.canvas, RoundedCornerShape(15.dp))
                .border(BorderStroke(1.dp, if (selected) colors.primary else colors.lineStrong), RoundedCornerShape(15.dp))
                .padding(horizontal = Space.s7),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label,
                fontSize = FontSize.base,
                fontWeight = FontWeight.Medium,
                color = if (selected) colors.onPrimary else colors.ink,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun Message(text: String, action: String? = null, onAction: () -> Unit = {}) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Space.s12),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        FootNote(text, center = true)
        if (action != null) TextButton(onClick = onAction) { Text(action) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TaskList(state: TasksUiState, rows: List<TaskRow>, actions: TasksActions) {
    LazyColumn(Modifier.fillMaxSize()) {
        items(rows, key = { it.task.id }) { row ->
            val task = row.task
            val readOnly = state.isReadOnly(task)
            val list = state.list(task.listId)
            val rowView: @Composable () -> Unit = {
                TaskRowView(
                    task = task,
                    indented = row.indented,
                    listName = if (state.filter == null && state.lists.size > 1) list?.name else null,
                    tint = list?.color,
                    readOnly = readOnly,
                    state = state,
                    onToggle = { actions.toggle(task) },
                    onOpen = { actions.edit(task) },
                )
            }
            if (readOnly) {
                rowView()
            } else {
                // Swipe to delete: the row is hidden at once, « Annuler » brings it back.
                val dismiss = rememberSwipeToDismissBoxState(confirmValueChange = {
                    if (it == SwipeToDismissBoxValue.EndToStart) actions.delete(task)
                    false
                })
                SwipeToDismissBox(
                    state = dismiss,
                    enableDismissFromStartToEnd = false,
                    backgroundContent = {
                        Box(Modifier.fillMaxSize().background(PlimailTheme.colors.warning), contentAlignment = Alignment.CenterEnd) {
                            Icon(
                                Symbols.Delete,
                                contentDescription = stringResource(R.string.tasks_delete),
                                tint = PlimailTheme.colors.onPrimary,
                                modifier = Modifier.padding(end = Space.s8),
                            )
                        }
                    },
                ) { Box(Modifier.background(PlimailTheme.colors.canvas)) { rowView() } }
            }
        }
    }
}

@Composable
private fun TaskRowView(
    task: TaskEntry,
    indented: Boolean,
    listName: String?,
    tint: String?,
    readOnly: Boolean,
    state: TasksUiState,
    onToggle: () -> Unit,
    onOpen: () -> Unit,
) {
    val colors = PlimailTheme.colors
    val detail = detailText(task, listName, state)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(start = if (indented) Space.s8 + Size.touch else Space.s4, end = Space.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val label = stringResource(if (task.done) R.string.tasks_reopen else R.string.tasks_complete)
        IconButton(onClick = onToggle, enabled = !readOnly, modifier = Modifier.size(Size.touch).semantics { contentDescription = label }) {
            val ring = parseTint(tint, colors.ink)
            Box(
                Modifier.size(24.dp).then(
                    if (task.done) Modifier.background(colors.ink3, CircleShape) else Modifier.border(1.5.dp, ring, CircleShape),
                ),
                contentAlignment = Alignment.Center,
            ) {
                if (task.done) Icon(Symbols.Check, contentDescription = null, tint = colors.canvas, modifier = Modifier.size(16.dp))
            }
        }
        Column(Modifier.weight(1f).padding(vertical = Space.s3), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                task.title,
                fontSize = FontSize.input,
                color = if (task.done) colors.ink3 else colors.ink,
                textDecoration = if (task.done) TextDecoration.LineThrough else null,
            )
            if (detail != null) {
                Text(detail.first, fontSize = FontSize.md, color = if (detail.second && !task.done) colors.warningInk else colors.ink2)
            }
        }
    }
}

private fun parseTint(hex: String?, fallback: Color): Color {
    val h = hex?.trim()?.removePrefix("#") ?: return fallback
    if (h.length != 6 && h.length != 8) return fallback
    return h.take(6).toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: fallback
}

/** The due date (and the list when every list is shown), in one line, and whether it is late. */
@Composable
private fun detailText(task: TaskEntry, listName: String?, state: TasksUiState): Pair<String, Boolean>? {
    val parts = mutableListOf<String>()
    var late = false
    val due = task.due
    val moment = due?.moment(state.zone)
    if (due != null && moment != null) {
        val day = when (dueDay(moment.toLocalDate(), state.today)) {
            DueDay.Today -> stringResource(R.string.tasks_today)
            DueDay.Tomorrow -> stringResource(R.string.tasks_tomorrow)
            DueDay.Other -> moment.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        }
        parts += if (due.dateOnly) day else day + " " + moment.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
        late = dueLate(due, state.today, ZonedDateTime.now(state.zone))
    }
    if (listName != null) parts += listName
    return if (parts.isEmpty()) null else parts.joinToString(" · ") to late
}

// ---- The editor ---------------------------------------------------------------------------------------

@Composable
private fun TaskEditorScreen(state: TasksUiState, editor: TaskEditor, actions: TasksActions) {
    val colors = PlimailTheme.colors
    var picking by remember { mutableStateOf(false) }
    val readOnly = editor.task?.let(state::isReadOnly) ?: false
    val canSave = editor.title.isNotBlank() && editor.listId.isNotEmpty() && !readOnly && !editor.saving
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            // iOS TaskEditSheet's bar: « Annuler » on the left, the title in the middle, « Ajouter » or « Enregistrer ».
            Box(Modifier.fillMaxWidth().heightIn(min = Size.touch).padding(horizontal = 4.dp)) {
                BarText(stringResource(R.string.tasks_cancel), enabled = true, bold = false, modifier = Modifier.align(Alignment.CenterStart), onClick = actions::closeEditor)
                Text(
                    stringResource(if (editor.isNew) R.string.tasks_new else R.string.tasks_edit),
                    modifier = Modifier.align(Alignment.Center).padding(horizontal = 110.dp).semantics { heading() },
                    fontSize = 17.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Box(Modifier.align(Alignment.CenterEnd)) {
                    if (editor.saving) {
                        CircularProgressIndicator(Modifier.padding(horizontal = 16.dp).size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
                    } else {
                        BarText(
                            stringResource(if (editor.isNew) R.string.tasks_add else R.string.tasks_save),
                            enabled = canSave,
                            bold = true,
                            onClick = actions::save,
                        )
                    }
                }
            }
            Column(
                modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = Space.s8, vertical = Space.s6),
                verticalArrangement = Arrangement.spacedBy(Space.s8),
            ) {
                editor.error?.let { Text(stringResource(errorText(it)), fontSize = FontSize.md, color = colors.warningInk) }
                if (readOnly) FootNote(stringResource(R.string.tasks_read_only))
                PlimailTextField(
                    value = editor.title,
                    onValueChange = { v -> actions.updateEditor { it.copy(title = v) } },
                    label = stringResource(R.string.tasks_field_title),
                    placeholder = stringResource(R.string.tasks_field_title_placeholder),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                )
                PlimailTextField(
                    value = editor.notes,
                    onValueChange = { v -> actions.updateEditor { it.copy(notes = v) } },
                    label = stringResource(R.string.tasks_field_notes),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                )
                Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                    Text(stringResource(R.string.tasks_field_due), fontSize = FontSize.md, color = colors.ink2)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
                        FieldBox(Modifier.weight(1f), onClick = if (readOnly) null else ({ picking = true })) {
                            Text(
                                editor.due?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) ?: stringResource(R.string.tasks_field_due_none),
                                fontSize = FontSize.input,
                                color = if (editor.due == null) colors.ink3 else colors.ink,
                            )
                        }
                        if (editor.due != null && !readOnly) {
                            RoundIconButton(Symbols.Close, stringResource(R.string.tasks_field_due_clear), onClick = { actions.updateEditor { it.copy(due = null) } })
                        }
                    }
                }
                val writable = state.writableLists
                // The list of a task is fixed once it exists; a new task picks one when there are several.
                if (editor.isNew && writable.size > 1) {
                    ListChooser(writable, editor.listId) { id -> actions.updateEditor { it.copy(listId = id) } }
                }
                if (editor.task != null && !readOnly) {
                    TextButton(onClick = { actions.delete(editor.task) }, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(R.string.tasks_delete_task), color = colors.warningInk, fontSize = FontSize.input)
                    }
                }
            }
        }
    }
    if (picking) {
        DateDialog(editor.due ?: state.today, onDismiss = { picking = false }) { day -> actions.updateEditor { it.copy(due = day) } }
    }
}

@Composable
private fun FieldBox(modifier: Modifier = Modifier, onClick: (() -> Unit)?, content: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(12.dp)
    Box(
        modifier = modifier
            .heightIn(min = Size.field)
            .background(colors.surface2, shape)
            .border(1.dp, colors.lineStrong, shape)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = Space.s7),
        contentAlignment = Alignment.CenterStart,
    ) { content() }
}

@Composable
private fun ListChooser(lists: List<TaskList>, selected: String, onPick: (String) -> Unit) {
    val colors = PlimailTheme.colors
    var open by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(stringResource(R.string.tasks_field_list), fontSize = FontSize.md, color = colors.ink2)
        Box {
            FieldBox(Modifier.fillMaxWidth(), onClick = { open = true }) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s5)) {
                    Text(lists.firstOrNull { it.id == selected }?.name.orEmpty(), modifier = Modifier.weight(1f), fontSize = FontSize.input, color = colors.ink)
                    Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
                }
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                lists.forEach { list ->
                    DropdownMenuItem(text = { Text(list.name) }, onClick = {
                        open = false
                        onPick(list.id)
                    })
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
            }) { Text(stringResource(R.string.tasks_date_ok)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.tasks_cancel)) } },
    ) { DatePicker(state = picker) }
}

/** A word of the editor's bar, as iOS toolbar buttons: 17 in ink, the confirming one semibold, ink3 while it cannot. */
@Composable
private fun BarText(text: String, enabled: Boolean, bold: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier.heightIn(min = Size.touch).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, fontSize = 17.sp, fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Normal, color = if (enabled) colors.ink else colors.ink3)
    }
}
