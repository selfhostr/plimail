package io.selfhostr.plimail.feature.agenda

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** What the agenda screens can ask; empty defaults so previews and screenshots pass `object : AgendaActions {}`. */
interface AgendaActions {
    fun select(day: LocalDate) {}
    fun today() {}
    fun tick() {}
    fun shift(forward: Boolean) {}
    fun setView(view: AgendaView) {}
    fun toggleList() {}
    /** One step of the pinch; false at the end of the chain. */
    fun zoom(out: Boolean, target: LocalDate?): Boolean = false
    fun openDay(day: LocalDate) {}
    fun openMonth(month: LocalDate) {}
    fun showMonth(month: LocalDate) {}
    fun showYear(year: Int) {}
    fun sync() {}
    fun undo() {}
    fun retry() {}
    fun dismissError() {}
    fun showCalendars(show: Boolean) {}
    fun toggleCalendar(id: String) {}
    fun showInvitations(show: Boolean) {}
    fun answerInvitation(invitation: PendingInvitation, answer: Answer) {}
    fun later(invitation: PendingInvitation) {}
    fun open(event: Occurrence) {}
    fun closeDetail() {}
    fun answer(event: Occurrence, answer: Answer) {}
    fun newEvent() {}
    fun newOn(day: LocalDate) {}
    fun newAt(start: LocalDateTime) {}
    fun askEdit() {}
    fun edit(scope: EditScope) {}
    fun askDelete() {}
    fun delete(scope: EditScope) {}
    fun dismissPrompt() {}
    fun closeEditor() {}
    fun updateEditor(change: (EditorState) -> EditorState) {}
    fun setStart(value: LocalDateTime) {}
    fun setAllDay(allDay: Boolean) {}
    fun addReminder() {}
    fun setReminder(index: Int, minutes: Int) {}
    fun removeReminder(index: Int) {}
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
            override fun tick() = viewModel.tick()
            override fun shift(forward: Boolean) = viewModel.shift(forward)
            override fun setView(view: AgendaView) = viewModel.setView(view)
            override fun toggleList() = viewModel.toggleList()
            override fun zoom(out: Boolean, target: LocalDate?): Boolean = viewModel.zoom(out, target)
            override fun openDay(day: LocalDate) = viewModel.openDay(day)
            override fun openMonth(month: LocalDate) = viewModel.openMonth(month)
            override fun showMonth(month: LocalDate) = viewModel.showMonth(month)
            override fun showYear(year: Int) = viewModel.showYear(year)
            override fun sync() = viewModel.sync()
            override fun undo() = viewModel.undo()
            override fun retry() = viewModel.refresh()
            override fun dismissError() = viewModel.dismissError()
            override fun showCalendars(show: Boolean) = viewModel.showCalendars(show)
            override fun toggleCalendar(id: String) = viewModel.toggleCalendar(id)
            override fun showInvitations(show: Boolean) = viewModel.showInvitations(show)
            override fun answerInvitation(invitation: PendingInvitation, answer: Answer) = viewModel.answerInvitation(invitation, answer)
            override fun later(invitation: PendingInvitation) = viewModel.later(invitation)
            override fun open(event: Occurrence) = viewModel.open(event)
            override fun closeDetail() = viewModel.closeDetail()
            override fun answer(event: Occurrence, answer: Answer) = viewModel.answer(event, answer)
            override fun newEvent() = viewModel.newEvent()
            override fun newOn(day: LocalDate) = viewModel.newOn(day)
            override fun newAt(start: LocalDateTime) = viewModel.newAt(start)
            override fun askEdit() = viewModel.askEdit()
            override fun edit(scope: EditScope) = viewModel.edit(scope)
            override fun askDelete() = viewModel.askDelete()
            override fun delete(scope: EditScope) = viewModel.delete(scope)
            override fun dismissPrompt() = viewModel.dismissPrompt()
            override fun closeEditor() = viewModel.closeEditor()
            override fun updateEditor(change: (EditorState) -> EditorState) = viewModel.updateEditor(change)
            override fun setStart(value: LocalDateTime) = viewModel.setStart(value)
            override fun setAllDay(allDay: Boolean) = viewModel.setAllDay(allDay)
            override fun addReminder() = viewModel.addReminder()
            override fun setReminder(index: Int, minutes: Int) = viewModel.setReminder(index, minutes)
            override fun removeReminder(index: Int) = viewModel.removeReminder(index)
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
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { viewModel.tick() }
    // The line across today follows the clock.
    LaunchedEffect(viewModel) {
        while (true) {
            delay(60_000L - System.currentTimeMillis() % 60_000L)
            viewModel.tick()
        }
    }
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
            Column(Modifier.weight(1f).fillMaxWidth()) {
                Column(Modifier.statusBarsPadding().background(colors.canvas)) {
                    Header(state, actions)
                    state.error?.let { ErrorBanner(it, actions) }
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    PullToRefreshBox(isRefreshing = state.syncing, onRefresh = actions::sync, modifier = Modifier.fillMaxSize()) {
                        when {
                            state.calendars.isEmpty() && !state.loading && state.error == null -> Empty(stringResource(R.string.agenda_no_calendar))
                            state.view == AgendaView.List -> UpcomingList(state, actions)
                            else -> AgendaContent(state, actions)
                        }
                    }
                    Fab(actions, state.canCreate, Modifier.align(Alignment.BottomEnd).padding(Space.s8))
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
    if (state.showInvitations) {
        ModalBottomSheet(
            onDismissRequest = { actions.showInvitations(false) },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.surface,
        ) { InvitationsPanel(state, actions) }
    }
}

/**
 * Jour, 3 jours, Mois and Année under the pinch: closing the fingers steps towards the year, opening them towards
 * the day, on the day or the month under them. The view leaving shrinks (or grows) from there while the new one
 * settles from a little closer (or farther), as on the iOS app.
 */
@Composable
private fun AgendaContent(state: AgendaUiState, actions: AgendaActions) {
    val targets = remember { ZoomTargets() }
    val scope = rememberCoroutineScope()
    val feedback = remember { Animatable(1f) }
    var feedbackOrigin by remember { mutableStateOf(TransformOrigin.Center) }
    var zoomOut by remember { mutableStateOf(true) }
    var origin by remember { mutableStateOf(TransformOrigin.Center) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    fun originOf(at: Offset?): TransformOrigin =
        if (at == null || size.width == 0 || size.height == 0) TransformOrigin.Center else TransformOrigin(at.x / size.width, at.y / size.height)
    fun prepare(out: Boolean, at: Offset?) {
        zoomOut = out
        origin = originOf(at)
    }
    fun step(out: Boolean, at: Offset?) {
        val target = at?.let {
            if (out) {
                null
            } else {
                when (state.view) {
                    AgendaView.Year -> targets.month(it)
                    AgendaView.Month -> targets.monthDay(it)
                    AgendaView.ThreeDays -> targets.gridDay(it, state.selected)
                    else -> null
                }
            }
        }
        prepare(out, at)
        actions.zoom(out, target)
        // At either end of the chain the content gives a little and comes back.
        scope.launch { feedback.animateTo(1f, tween(250)) }
    }
    val outLabel = stringResource(R.string.agenda_zoom_out)
    val inLabel = stringResource(R.string.agenda_zoom_in)
    Box(
        Modifier
            .fillMaxSize()
            .clipToBounds()
            .onSizeChanged { size = it }
            .onGloballyPositioned { targets.root = it }
            .agendaPinch(
                enabled = true,
                onScale = { scale, at ->
                    feedbackOrigin = originOf(at)
                    scope.launch { feedback.snapTo((1 + (scale - 1) * 0.25f).coerceIn(0.95f, 1.05f)) }
                },
                onStep = { out, at -> step(out, at) },
                onEnd = { stepped -> if (!stepped) scope.launch { feedback.animateTo(1f, tween(250)) } },
            )
            .semantics {
                customActions = listOf(
                    CustomAccessibilityAction(outLabel) { step(true, null); true },
                    CustomAccessibilityAction(inLabel) { step(false, null); true },
                )
            },
    ) {
        AnimatedContent(
            targetState = state.view,
            modifier = Modifier.fillMaxSize().graphicsLayer {
                scaleX = feedback.value
                scaleY = feedback.value
                transformOrigin = feedbackOrigin
            },
            transitionSpec = {
                val o = origin
                val time = 380
                if (zoomOut) {
                    (scaleIn(tween(time), initialScale = 1.6f, transformOrigin = o) + fadeIn(tween(time))) togetherWith
                        (scaleOut(tween(time), targetScale = 0.5f, transformOrigin = o) + fadeOut(tween(time)))
                } else {
                    (scaleIn(tween(time), initialScale = 0.5f, transformOrigin = o) + fadeIn(tween(time))) togetherWith
                        (scaleOut(tween(time), targetScale = 1.6f, transformOrigin = o) + fadeOut(tween(time)))
                }
            },
            label = "agendaZoom",
        ) { view ->
            when (view) {
                AgendaView.Day -> DayGrid(state, actions, days = 1, targets = targets)
                AgendaView.ThreeDays -> DayGrid(state, actions, days = 3, targets = targets)
                AgendaView.Month -> MonthScroll(state, actions, targets, ::prepare)
                AgendaView.Year -> YearScroll(state, actions, targets, ::prepare)
                AgendaView.List -> Box(Modifier.fillMaxSize())
            }
        }
    }
}

private val yearTitle = DateTimeFormatter.ofPattern("yyyy", French)

@Composable
private fun Header(state: AgendaUiState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val title = when (state.view) {
        AgendaView.Year -> state.visibleYear.toString()
        AgendaView.Month -> monthTitle(state.visibleMonth, state.today)
        else -> monthTitle(state.selected, state.today)
    }
    // The rows over the days run edge to edge, as the views under them do.
    Column(
        modifier = Modifier.padding(top = Space.s2, bottom = Space.s4),
        verticalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Row(Modifier.padding(start = Space.s8, end = Space.s2), verticalAlignment = Alignment.CenterVertically) {
            Text(
                title,
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // 32 high as on the iOS app, inside a 48 high touch target.
            Box(
                modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.Button) { actions.today() }.padding(horizontal = Space.s1),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    modifier = Modifier
                        .height(32.dp)
                        .border(1.dp, colors.lineStrong, RoundedCornerShape(16.dp))
                        .padding(horizontal = Space.s6),
                    contentAlignment = Alignment.Center,
                ) { Text(stringResource(R.string.agenda_today), color = colors.ink, fontSize = FontSize.md, fontWeight = FontWeight.Medium) }
            }
            BellButton(state.bellCount) { actions.showInvitations(true) }
            HeaderToggle(AgendaIcons.List, stringResource(R.string.agenda_list), state.view == AgendaView.List) { actions.toggleList() }
            HeaderIcon(AgendaIcons.Calendars, stringResource(R.string.agenda_calendars)) { actions.showCalendars(true) }
        }
        when (state.view) {
            AgendaView.Day -> WeekStrip(state, actions)
            AgendaView.ThreeDays -> ThreeDayHeads(state)
            AgendaView.Month -> WeekdayLetters()
            AgendaView.Year, AgendaView.List -> Unit
        }
    }
}

@Composable
private fun HeaderIcon(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(Size.touch)) {
        Icon(icon, contentDescription = label, tint = PlimailTheme.colors.ink2, modifier = Modifier.size(20.dp))
    }
}

/** The list button: on (a disc behind it) while the list is shown. */
@Composable
private fun HeaderToggle(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, on: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        Modifier
            .size(Size.touch)
            .toggleable(value = on, role = Role.Switch, onValueChange = { onClick() })
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(34.dp).background(if (on) colors.surface2 else Color.Transparent, CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = if (on) colors.ink else colors.ink2, modifier = Modifier.size(20.dp))
        }
    }
}

/** The bell of the invitations, with their number when some wait for an answer. */
@Composable
private fun BellButton(count: Int, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = if (count == 0) stringResource(R.string.invitations_bell) else pluralStringResource(R.plurals.invitations_bell_count, count, count)
    Box(
        Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(AgendaIcons.Bell, contentDescription = null, tint = if (count > 0) colors.ink else colors.ink2, modifier = Modifier.size(20.dp))
        if (count > 0) {
            Box(
                Modifier.align(Alignment.Center).offset(x = 8.dp, y = (-8).dp).sizeIn(minWidth = 16.dp, minHeight = 16.dp).background(colors.warning, CircleShape).padding(horizontal = 3.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(if (count > 9) "9+" else count.toString(), fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
            }
        }
    }
}

/** The week of the chosen day, Monday first: the letter over the number, the chosen day on a disc, weekends greyed. */
@Composable
private fun WeekStrip(state: AgendaUiState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().padding(horizontal = Space.s2)) {
        state.selected.weekDays().forEach { day ->
            val chosen = day == state.selected
            val today = day == state.today
            val description = dayTitle(day, state.today)
            Column(
                modifier = Modifier
                    .weight(1f)
                    .sizeIn(minHeight = Size.touch)
                    .clickable(role = Role.Tab) { actions.select(day) }
                    .semantics(mergeDescendants = true) {
                        contentDescription = description
                        selected = chosen
                    },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(dayLetter(day), fontSize = FontSize.sm, fontWeight = FontWeight.Medium, color = if (day.isWeekend) colors.ink3 else colors.ink2)
                Box(
                    Modifier
                        .size(32.dp)
                        .background(if (chosen) colors.ink else Color.Transparent, CircleShape)
                        .then(if (today && !chosen) Modifier.border(1.dp, colors.lineStrong, CircleShape) else Modifier),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        day.dayOfMonth.toString(),
                        fontSize = 17.sp,
                        fontWeight = if (chosen || today) FontWeight.SemiBold else FontWeight.Normal,
                        color = when {
                            chosen -> colors.canvas
                            day.isWeekend -> colors.ink2
                            else -> colors.ink
                        },
                    )
                }
            }
        }
    }
}

private val headDay = DateTimeFormatter.ofPattern("EEE", French)

/** "jeu. 3" over each of the three columns, today on a disc. */
@Composable
private fun ThreeDayHeads(state: AgendaUiState) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().height(36.dp).padding(start = 52.dp)) {
        (0L until 3L).map { state.selected.plusDays(it) }.forEach { day ->
            val today = day == state.today
            val description = dayTitle(day, state.today)
            Row(
                Modifier.weight(1f).fillMaxHeight().semantics(mergeDescendants = true) { contentDescription = description },
                horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(headDay.format(day), fontSize = FontSize.md, color = if (day.isWeekend) colors.ink3 else colors.ink2)
                Box(Modifier.sizeIn(minWidth = 30.dp, minHeight = 30.dp).background(if (today) colors.ink else Color.Transparent, CircleShape), contentAlignment = Alignment.Center) {
                    Text(
                        day.dayOfMonth.toString(),
                        fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = when {
                            today -> colors.canvas
                            day.isWeekend -> colors.ink2
                            else -> colors.ink
                        },
                    )
                }
            }
        }
    }
}

/** L M M J V S D over the columns of the month view; Saturday and Sunday greyed. */
@Composable
private fun WeekdayLetters() {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth()) {
        LocalDate.of(2026, 11, 30).weekDays().forEach { day ->
            Text(
                dayLetter(day),
                modifier = Modifier.weight(1f),
                textAlign = TextAlign.Center,
                fontSize = FontSize.sm,
                fontWeight = FontWeight.Medium,
                color = if (day.isWeekend) colors.ink3 else colors.ink2,
            )
        }
    }
}

/** Every event of the next 30 days, by day, from the chosen day. */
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
private fun Fab(actions: AgendaActions, enabled: Boolean, modifier: Modifier) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.agenda_new_event)
    Box(
        modifier = modifier
            .size(56.dp)
            .background(colors.primary, CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label) { actions.newEvent() }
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
