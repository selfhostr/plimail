package io.selfhostr.plimail.feature.agenda

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.math.abs

/** What the agenda screens can ask; empty defaults so previews and screenshots pass `object : AgendaActions {}`. */
interface AgendaActions {
    fun select(day: LocalDate) {}
    fun today() {}
    fun shift(forward: Boolean) {}
    fun setView(view: AgendaView) {}
    fun sync() {}
    fun undo() {}
    fun retry() {}
    fun dismissError() {}
    fun showCalendars(show: Boolean) {}
    fun toggleCalendar(id: String) {}
    fun open(event: Occurrence) {}
    fun closeDetail() {}
    fun answer(event: Occurrence, answer: Answer) {}
    fun newEvent() {}
    fun askEdit() {}
    fun edit(scope: EditScope) {}
    fun askDelete() {}
    fun delete(scope: EditScope) {}
    fun dismissPrompt() {}
    fun closeEditor() {}
    fun updateEditor(change: (EditorState) -> EditorState) {}
    fun setStart(value: LocalDateTime) {}
    fun setAllDay(allDay: Boolean) {}
    fun onAttendeeInput(value: String) {}
    fun addAttendee() {}
    fun removeAttendee(email: String) {}
    fun save() {}
}

@Composable
fun AgendaRoute(onTab: (MainTab) -> Unit = {}, viewModel: AgendaViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = remember(viewModel) {
        object : AgendaActions {
            override fun select(day: LocalDate) = viewModel.select(day)
            override fun today() = viewModel.today()
            override fun shift(forward: Boolean) = viewModel.shift(forward)
            override fun setView(view: AgendaView) = viewModel.setView(view)
            override fun sync() = viewModel.sync()
            override fun undo() = viewModel.undo()
            override fun retry() = viewModel.refresh()
            override fun dismissError() = viewModel.dismissError()
            override fun showCalendars(show: Boolean) = viewModel.showCalendars(show)
            override fun toggleCalendar(id: String) = viewModel.toggleCalendar(id)
            override fun open(event: Occurrence) = viewModel.open(event)
            override fun closeDetail() = viewModel.closeDetail()
            override fun answer(event: Occurrence, answer: Answer) = viewModel.answer(event, answer)
            override fun newEvent() = viewModel.newEvent()
            override fun askEdit() = viewModel.askEdit()
            override fun edit(scope: EditScope) = viewModel.edit(scope)
            override fun askDelete() = viewModel.askDelete()
            override fun delete(scope: EditScope) = viewModel.delete(scope)
            override fun dismissPrompt() = viewModel.dismissPrompt()
            override fun closeEditor() = viewModel.closeEditor()
            override fun updateEditor(change: (EditorState) -> EditorState) = viewModel.updateEditor(change)
            override fun setStart(value: LocalDateTime) = viewModel.setStart(value)
            override fun setAllDay(allDay: Boolean) = viewModel.setAllDay(allDay)
            override fun onAttendeeInput(value: String) = viewModel.onAttendeeInput(value)
            override fun addAttendee() {
                viewModel.addAttendee()
            }
            override fun removeAttendee(email: String) = viewModel.removeAttendee(email)
            override fun save() = viewModel.save()
        }
    }
    // Leaving the screen sends what the snackbar was still holding back.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { viewModel.commitPending() }
    AgendaScreen(state, actions, onTab)
}

/** The agenda, or the event over it, or the editor over both. */
@Composable
fun AgendaScreen(state: AgendaUiState, actions: AgendaActions, onTab: (MainTab) -> Unit = {}) {
    val editor = state.editor
    val detail = state.detail
    when {
        editor != null -> {
            BackHandler { actions.closeEditor() }
            EventEditorScreen(state, editor, actions)
        }
        detail != null -> {
            BackHandler { actions.closeDetail() }
            Box(Modifier.fillMaxSize()) {
                EventDetailScreen(state, detail, actions)
                UndoBar(state, actions, Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(Space.s8))
            }
        }
        else -> AgendaHome(state, actions, onTab)
    }
    PromptDialog(state, actions)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgendaHome(state: AgendaUiState, actions: AgendaActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize()) {
            // One swipe zone for the days and the list: left and right change the period in the three views.
            Column(Modifier.weight(1f).fillMaxWidth().swipeToShift(actions)) {
            Column(Modifier.statusBarsPadding()) {
                Header(state, actions)
                state.error?.let { ErrorBanner(it, actions) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                PullToRefreshBox(isRefreshing = state.syncing, onRefresh = actions::sync, modifier = Modifier.fillMaxSize()) {
                    when {
                        state.calendars.isEmpty() && !state.loading && state.error == null -> Empty(stringResource(R.string.agenda_no_calendar))
                        state.view == AgendaView.List -> UpcomingList(state, actions)
                        else -> DayList(state, actions)
                    }
                }
                Fab(actions, Modifier.align(Alignment.BottomEnd).padding(Space.s8))
                UndoBar(state, actions, Modifier.align(Alignment.BottomCenter).padding(start = Space.s8, end = Space.s8, bottom = 96.dp))
            }
            }
            MainTabBar(selected = MainTab.Agenda, onSelect = onTab)
        }
    }
    if (state.showCalendars) {
        ModalBottomSheet(
            onDismissRequest = { actions.showCalendars(false) },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.surface,
        ) { CalendarsPanel(state.calendars, actions) }
    }
}

@Composable
private fun Header(state: AgendaUiState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s4, bottom = Space.s4),
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                monthTitle(state.selected, state.today),
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(Space.s2), verticalAlignment = Alignment.CenterVertically) {
                // 36 high as in the mockup, inside a 44 high touch target.
                Box(
                    modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.Button) { actions.today() },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .height(36.dp)
                            .border(1.dp, colors.lineStrong, RoundedCornerShape(10.dp))
                            .padding(horizontal = Space.s6),
                        contentAlignment = Alignment.Center,
                    ) { Text(stringResource(R.string.agenda_today), color = colors.ink, fontSize = FontSize.base, fontWeight = FontWeight.Medium) }
                }
                HeaderIcon(AgendaIcons.Calendars, stringResource(R.string.agenda_calendars)) { actions.showCalendars(true) }
            }
        }
        ViewSwitch(state.view, actions::setView)
        when (state.view) {
            AgendaView.Week -> WeekStrip(state, actions)
            AgendaView.Month -> MonthGrid(state, actions)
            AgendaView.List -> Unit
        }
    }
}

/** "Mois | Semaine | Liste", always visible under the title. */
@Composable
private fun ViewSwitch(view: AgendaView, onSelect: (AgendaView) -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().background(colors.surface2, RoundedCornerShape(12.dp)).padding(3.dp).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        listOf(
            AgendaView.Month to R.string.agenda_view_month,
            AgendaView.Week to R.string.agenda_view_week,
            AgendaView.List to R.string.agenda_view_list,
        ).forEach { (v, text) ->
            val on = v == view
            Box(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = Size.touch)
                    .background(if (on) colors.surfaceRaised else Color.Transparent, RoundedCornerShape(9.dp))
                    .then(if (on) Modifier.border(1.dp, colors.line, RoundedCornerShape(9.dp)) else Modifier)
                    .selectable(selected = on, role = Role.Tab, onClick = { onSelect(v) }),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    stringResource(text),
                    fontSize = FontSize.base,
                    fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (on) colors.ink else colors.ink2,
                )
            }
        }
    }
}

@Composable
private fun HeaderIcon(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(Size.touch)) {
        Icon(icon, contentDescription = label, tint = PlimailTheme.colors.ink2, modifier = Modifier.size(20.dp))
    }
}

/** Swipe left or right to move by a week (or a month). */
private fun Modifier.swipeToShift(actions: AgendaActions): Modifier = pointerInput(actions) {
    var total = 0f
    detectHorizontalDragGestures(
        onDragStart = { total = 0f },
        onDragEnd = {
            if (abs(total) > 80f) actions.shift(forward = total < 0)
        },
    ) { _, amount -> total += amount }
}

/** Up to three dots under a day, one per calendar that has an event, in the calendar's colour. */
@Composable
private fun DayDots(state: AgendaUiState, day: LocalDate) {
    val colors = PlimailTheme.colors
    val dots = state.events.on(day, state.zone).map { it.calendarId }.distinct().take(3)
        .map { parseColor(state.calendar(it)?.color, colors.info) }
    Row(Modifier.height(5.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        dots.forEach { Box(Modifier.size(5.dp).background(it, CircleShape)) }
    }
}

@Composable
private fun DayCell(state: AgendaUiState, day: LocalDate, actions: AgendaActions, dimmed: Boolean = false, letter: String? = null) {
    val colors = PlimailTheme.colors
    val selected = day == state.selected
    val today = day == state.today
    val description = dayTitle(day, state.today)
    // A touch target of at least 44 by 44, with or without the day letter (week strip or month grid).
    Column(
        modifier = Modifier
            .sizeIn(minWidth = Size.touch, minHeight = Size.touch)
            .clickable(role = Role.Tab) { actions.select(day) }
            .semantics(mergeDescendants = true) {
                contentDescription = description
                this.selected = selected
            }
            .padding(vertical = Space.s1),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s3),
    ) {
        if (letter != null) Text(letter, fontSize = FontSize.sm, color = colors.ink2)
        Box(
            modifier = Modifier
                .size(36.dp)
                .background(if (selected) colors.primary else Color.Transparent, CircleShape)
                .then(if (today && !selected) Modifier.border(1.dp, colors.lineStrong, CircleShape) else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                day.dayOfMonth.toString(),
                fontSize = 16.sp,
                fontWeight = FontWeight.Medium,
                color = when {
                    selected -> colors.onPrimary
                    dimmed -> colors.ink3
                    else -> colors.ink
                },
            )
        }
        DayDots(state, day)
    }
}

@Composable
private fun WeekStrip(state: AgendaUiState, actions: AgendaActions) {
    Row(Modifier.fillMaxWidth()) {
        state.selected.weekDays().forEach { day ->
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { DayCell(state, day, actions, letter = dayLetter(day)) }
        }
    }
}

@Composable
private fun MonthGrid(state: AgendaUiState, actions: AgendaActions) {
    val days = state.selected.monthGrid()
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
        Row(Modifier.fillMaxWidth()) {
            days.take(7).forEach { day ->
                Text(
                    dayLetter(day),
                    modifier = Modifier.weight(1f),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    fontSize = FontSize.sm,
                    color = PlimailTheme.colors.ink2,
                )
            }
        }
        days.chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth()) {
                week.forEach { day ->
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        DayCell(state, day, actions, dimmed = day.month != state.selected.month)
                    }
                }
            }
        }
    }
}

@Composable
private fun DayList(state: AgendaUiState, actions: AgendaActions) {
    val events = state.events.on(state.selected, state.zone)
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(start = Space.s8, end = Space.s8, top = Space.s4, bottom = 88.dp),
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        item { DayHeader(dayTitle(state.selected, state.today)) }
        if (events.isEmpty() && !state.loading) {
            item { FootNote(stringResource(R.string.agenda_no_events), modifier = Modifier.padding(top = Space.s4)) }
        }
        items(events, key = { it.id }) { EventCard(state, it, actions) }
    }
}

@Composable
private fun UpcomingList(state: AgendaUiState, actions: AgendaActions) {
    val days = (0L until ListDays).map { state.selected.plusDays(it) }
        .map { it to state.events.on(it, state.zone) }
        .filter { it.second.isNotEmpty() }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(start = Space.s8, end = Space.s8, top = Space.s4, bottom = 88.dp),
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        if (days.isEmpty() && !state.loading) {
            item { FootNote(stringResource(R.string.agenda_no_upcoming), modifier = Modifier.padding(top = Space.s4)) }
        }
        days.forEach { (day, events) ->
            item(key = "day-$day") { DayHeader(dayTitle(day, state.today), Modifier.padding(top = Space.s4)) }
            items(events, key = { "$day-${it.id}" }) { EventCard(state, it, actions) }
        }
    }
}

@Composable
private fun DayHeader(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier = modifier.semantics { heading() },
        fontSize = FontSize.md,
        fontWeight = FontWeight.Medium,
        color = PlimailTheme.colors.ink2,
    )
}

/** "09:00 – 09:30 · Salle 2". */
@Composable
internal fun eventSubtitle(event: Occurrence, state: AgendaUiState): String {
    val time = event.timeRange(state.zone) ?: stringResource(R.string.agenda_all_day)
    val location = event.location?.takeIf { it.isNotBlank() }
    return if (location != null) "$time · $location" else time
}

@Composable
private fun EventCard(state: AgendaUiState, event: Occurrence, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val color = parseColor(state.calendar(event.calendarId)?.color, colors.info)
    val cancelled = event.status == "CANCELLED"
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .background(colors.surfaceRaised, RoundedCornerShape(14.dp))
            .border(1.dp, colors.line, RoundedCornerShape(14.dp))
            .clickable { actions.open(event) }
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(color, RoundedCornerShape(2.dp)))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                event.summary.ifBlank { stringResource(R.string.event_untitled) },
                fontSize = FontSize.lg,
                fontWeight = FontWeight.Medium,
                color = if (cancelled) colors.ink2 else colors.ink,
                textDecoration = if (cancelled) androidx.compose.ui.text.style.TextDecoration.LineThrough else null,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(eventSubtitle(event, state), fontSize = FontSize.md, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (event.awaitsAnswer) {
                AnswerButtons(selected = null, enabled = !state.busy, modifier = Modifier.padding(top = Space.s4)) { actions.answer(event, it) }
            }
        }
    }
}

/** Accepter (filled), Peut-être, Refuser (red): the invitation buttons of the mockup. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AnswerButtons(selected: Answer?, enabled: Boolean, modifier: Modifier = Modifier, onAnswer: (Answer) -> Unit) {
    val colors = PlimailTheme.colors
    // Wraps at a large system font instead of squeezing the last button to a sliver.
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(Space.s4), verticalArrangement = Arrangement.spacedBy(Space.s2)) {
        listOf(
            Answer.Accepted to R.string.agenda_accept,
            Answer.Tentative to R.string.agenda_maybe,
            Answer.Declined to R.string.agenda_decline,
        ).forEach { (answer, text) ->
            val filled = if (selected == null) answer == Answer.Accepted else answer == selected
            val fg = when {
                filled -> colors.onPrimary
                answer == Answer.Declined -> colors.warningInk
                else -> colors.ink
            }
            Box(
                modifier = Modifier
                    .heightIn(min = Size.touch)
                    .background(if (filled) colors.primary else Color.Transparent, RoundedCornerShape(8.dp))
                    .then(if (filled) Modifier else Modifier.border(1.dp, colors.lineStrong, RoundedCornerShape(8.dp)))
                    .clickable(enabled = enabled, role = Role.Button) { onAnswer(answer) }
                    .padding(horizontal = 14.dp),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(text), fontSize = FontSize.md, fontWeight = FontWeight.Medium, color = fg) }
        }
    }
}

@Composable
private fun Fab(actions: AgendaActions, modifier: Modifier) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.agenda_new_event)
    Box(
        modifier = modifier
            .size(56.dp)
            .background(colors.primary, CircleShape)
            .clickable(role = Role.Button, onClickLabel = label) { actions.newEvent() }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(AgendaIcons.Plus, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(24.dp)) }
}

@Composable
private fun Empty(text: String) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Space.s12), contentAlignment = Alignment.TopCenter) { FootNote(text, center = true) }
}

@Composable
internal fun errorText(error: AgendaError): String = stringResource(
    when (error) {
        AgendaError.Load -> R.string.agenda_error_load
        AgendaError.Network -> R.string.agenda_error_network
        AgendaError.Save -> R.string.agenda_error_save
        AgendaError.ReadOnly -> R.string.agenda_error_read_only
        AgendaError.Conflict -> R.string.agenda_error_conflict
        AgendaError.WritesOff -> R.string.agenda_error_writes_off
        AgendaError.Dates -> R.string.agenda_error_dates
    },
)

@Composable
private fun ErrorBanner(error: AgendaError, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier
            .padding(horizontal = Space.s8, vertical = Space.s2)
            .fillMaxWidth()
            .background(colors.surface2, RoundedCornerShape(12.dp))
            .padding(start = Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(errorText(error), modifier = Modifier.weight(1f).padding(vertical = Space.s5), fontSize = FontSize.md, color = colors.warningInk)
        if (error == AgendaError.Load || error == AgendaError.Network) {
            TextButton(onClick = actions::retry) { Text(stringResource(R.string.agenda_retry)) }
        } else {
            IconButton(onClick = actions::dismissError, modifier = Modifier.size(Size.touch)) {
                Icon(AgendaIcons.Close, contentDescription = stringResource(R.string.agenda_close), tint = colors.ink2, modifier = Modifier.size(18.dp))
            }
        }
    }
}

/** The calendars by account, with their colour and a box to show or hide each one. */
@Composable
fun CalendarsPanel(calendars: List<Calendar>, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = Space.s8).padding(bottom = Space.s12), verticalArrangement = Arrangement.spacedBy(Space.s2)) {
        Text(
            stringResource(R.string.agenda_calendars),
            modifier = Modifier.semantics { heading() }.padding(bottom = Space.s4),
            fontSize = FontSize.navTitle,
            fontWeight = FontWeight.SemiBold,
            color = colors.ink,
        )
        calendars.filterNot { it.ignored }.groupBy { it.accountName }.forEach { (account, list) ->
            Text(account, fontSize = FontSize.md, fontWeight = FontWeight.Medium, color = colors.ink2, modifier = Modifier.padding(top = Space.s6, bottom = Space.s2))
            list.forEach { calendar ->
                val name = calendar.label
                val color = parseColor(calendar.color, colors.info)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .toggleable(value = calendar.visible, role = Role.Checkbox) { actions.toggleCalendar(calendar.id) },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Space.s6),
                ) {
                    Box(Modifier.size(12.dp).background(color, CircleShape))
                    Column(Modifier.weight(1f)) {
                        Text(name, fontSize = FontSize.lg, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (calendar.readOnly) Text(stringResource(R.string.agenda_read_only), fontSize = FontSize.sm, color = colors.ink2)
                    }
                    val description = stringResource(R.string.agenda_show_calendar, name)
                    Checkbox(
                        checked = calendar.visible,
                        onCheckedChange = null,
                        modifier = Modifier.semantics { contentDescription = description },
                        colors = CheckboxDefaults.colors(checkedColor = color, checkmarkColor = colors.canvas, uncheckedColor = colors.lineStrong),
                    )
                }
            }
        }
        Spacer(Modifier.height(Space.s4))
        FootNote(stringResource(R.string.agenda_calendars_hint))
    }
}

/** The scope of an edit or a delete of a repeated event, or the confirmation of a delete. */
@Composable
private fun PromptDialog(state: AgendaUiState, actions: AgendaActions) {
    val prompt = state.prompt ?: return
    val colors = PlimailTheme.colors
    when (prompt) {
        Prompt.ConfirmDelete -> AlertDialog(
            onDismissRequest = actions::dismissPrompt,
            title = { Text(stringResource(R.string.event_delete_title)) },
            text = if (state.detail?.organizerIsMe == true && state.detail.attendees.isNotEmpty()) {
                { Text(stringResource(R.string.event_delete_body)) }
            } else {
                null
            },
            confirmButton = {
                TextButton(onClick = { actions.delete(EditScope.All) }) { Text(stringResource(R.string.event_delete), color = colors.warningInk) }
            },
            dismissButton = { TextButton(onClick = actions::dismissPrompt) { Text(stringResource(R.string.event_cancel)) } },
            containerColor = colors.surfaceRaised,
        )
        Prompt.EditScope, Prompt.DeleteScope -> {
            val delete = prompt == Prompt.DeleteScope
            val run = { scope: EditScope -> if (delete) actions.delete(scope) else actions.edit(scope) }
            AlertDialog(
                onDismissRequest = actions::dismissPrompt,
                title = { Text(stringResource(if (delete) R.string.event_scope_delete_title else R.string.event_scope_edit_title)) },
                text = {
                    Column {
                        TextButton(onClick = { run(EditScope.This) }, modifier = Modifier.fillMaxWidth()) {
                            Text(stringResource(R.string.event_scope_this), modifier = Modifier.fillMaxWidth())
                        }
                        TextButton(onClick = { run(EditScope.All) }, modifier = Modifier.fillMaxWidth()) {
                            Text(stringResource(R.string.event_scope_all), modifier = Modifier.fillMaxWidth())
                        }
                    }
                },
                confirmButton = {},
                dismissButton = { TextButton(onClick = actions::dismissPrompt) { Text(stringResource(R.string.event_cancel)) } },
                containerColor = colors.surfaceRaised,
            )
        }
    }
}

/** "Événement supprimé · Annuler": the change is shown, and only sent when this goes away. */
@Composable
private fun UndoBar(state: AgendaUiState, actions: AgendaActions, modifier: Modifier) {
    val change = state.pending ?: return
    val colors = PlimailTheme.colors
    val text = when (change) {
        is PendingChange.Delete -> stringResource(if (change.scope == EditScope.This) R.string.undo_deleted_one else R.string.undo_deleted)
        is PendingChange.Reply -> stringResource(R.string.undo_answered, stringResource(answerLabel(change.answer)))
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.ink, RoundedCornerShape(12.dp))
            .padding(start = Space.s8, end = Space.s2)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, modifier = Modifier.weight(1f).padding(vertical = Space.s5), fontSize = FontSize.md, color = colors.canvas)
        TextButton(onClick = actions::undo, modifier = Modifier.heightIn(min = Size.touch)) {
            Text(stringResource(R.string.undo_action), color = colors.canvas, fontWeight = FontWeight.SemiBold)
        }
    }
}

private fun answerLabel(answer: Answer): Int = when (answer) {
    Answer.Accepted -> R.string.event_status_accepted
    Answer.Tentative -> R.string.event_status_tentative
    Answer.Declined -> R.string.event_status_declined
}
