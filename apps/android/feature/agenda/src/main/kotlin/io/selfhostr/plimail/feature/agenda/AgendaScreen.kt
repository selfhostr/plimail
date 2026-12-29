package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.designsystem.HeaderButton
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.ui.dateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.alpha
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
import androidx.compose.ui.semantics.disabled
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
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.api.models.SharedWithMe
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.FloatingButton
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ProfileButton
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.ThemedConfirmation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.LocalDateTime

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
    fun dismissNotice(notice: AgendaNotice) {}
    fun reopen(notice: AgendaNotice) {}
    fun discard(notice: AgendaNotice) {}
    fun showCalendars(show: Boolean) {}
    fun toggleCalendar(id: String) {}
    fun setWorkingHours(hours: WorkingHours) {}
    fun subscribe(url: String) {}
    fun unsubscribe(id: String) {}
    fun answerShare(share: SharedWithMe, accept: Boolean) {}
    fun leaveShare(share: SharedWithMe) {}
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
            override fun dismissNotice(notice: AgendaNotice) = viewModel.dismissNotice(notice)
            override fun reopen(notice: AgendaNotice) = viewModel.reopen(notice)
            override fun discard(notice: AgendaNotice) = viewModel.discard(notice)
            override fun showCalendars(show: Boolean) = viewModel.showCalendars(show)
            override fun toggleCalendar(id: String) = viewModel.toggleCalendar(id)
            override fun setWorkingHours(hours: WorkingHours) = viewModel.setWorkingHours(hours)
            override fun subscribe(url: String) = viewModel.subscribe(url)
            override fun unsubscribe(id: String) = viewModel.unsubscribe(id)
            override fun answerShare(share: SharedWithMe, accept: Boolean) = viewModel.answerShare(share, accept)
            override fun leaveShare(share: SharedWithMe) = viewModel.leaveShare(share)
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
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { viewModel.leave() }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        viewModel.tick()
        viewModel.shownAgain()
        // Invitations answered or received elsewhere show or hide the bell on the way back.
        viewModel.reloadInvitations()
    }
    // The line across today follows the clock.
    LaunchedEffect(viewModel) {
        while (true) {
            delay(60_000L - System.currentTimeMillis() % 60_000L)
            viewModel.tick()
        }
    }
    AgendaScreen(state, actions, onTab)
}

/** The agenda, with the event in a sheet over it, or the editor in place of both. */
@Composable
fun AgendaScreen(state: AgendaUiState, actions: AgendaActions, onTab: (MainTab) -> Unit = {}) {
    val editor = state.editor
    val detail = state.detail
    when {
        editor != null -> {
            BackHandler { actions.closeEditor() }
            EventEditorScreen(state, editor, actions)
        }
        else -> {
            AgendaHome(state, actions, onTab)
            // iOS `EventDetailSheet`: over the agenda, which stays in sight above it.
            if (detail != null) EventDetailSheet(state, detail, actions)
        }
    }
    PromptDialog(state, actions)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgendaHome(state: AgendaUiState, actions: AgendaActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    // A new view starts at its top: the bar and the button show again (iOS `.onChange(of: mode)`).
    val chrome = LocalShellChrome.current
    LaunchedEffect(state.view) { chrome.scrolledDown = false }
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.weight(1f).fillMaxWidth()) {
                Column(Modifier.statusBarsPadding().background(colors.canvas)) {
                    Header(state, actions)
                    state.notices.forEach { NoticeBanner(it, actions) }
                    state.error?.let { ErrorBanner(it, actions) }
                    if (state.stale && state.error == null) StaleLine()
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    PullToRefreshBox(isRefreshing = state.syncing, onRefresh = actions::sync, modifier = Modifier.fillMaxSize()) {
                        when {
                            state.calendars.isEmpty() && !state.loading && state.error == null -> Empty(stringResource(R.string.agenda_no_calendar))
                            state.view == AgendaView.List -> PlanningList(state, actions)
                            else -> AgendaContent(state, actions)
                        }
                    }
                    NewEventButton(actions, state.canCreate, Modifier.align(Alignment.BottomEnd).padding(Space.s8))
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
            containerColor = colors.surfaceRaised,
        ) { CalendarsPanel(state, actions) }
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

private val yearTitle get() = dateFormat("yyyy")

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
        // The user's own button leads the row of the title, which then starts right after it.
        val hasProfile = LocalProfileEntry.current != null
        Row(Modifier.padding(start = if (hasProfile) Space.s2 else Space.s8, end = Space.s2), verticalAlignment = Alignment.CenterVertically) {
            ProfileButton()
            Text(
                title,
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // iOS 0.1.17: only while today is off screen, its date in a ring.
            AnimatedVisibility(
                visible = !state.todayInView,
                enter = scaleIn(initialScale = 0.5f) + fadeIn(),
                exit = scaleOut(targetScale = 0.5f) + fadeOut(),
            ) { TodayButton(state.today) { actions.today() } }
            HeaderToggle(AgendaIcons.List, stringResource(R.string.agenda_list), state.view == AgendaView.List) { actions.toggleList() }
            // Only while an invitation waits for an answer (the count of iOS's bell badge): nothing to open otherwise.
            AnimatedVisibility(
                visible = state.bellCount > 0,
                enter = scaleIn(initialScale = 0.5f) + fadeIn(),
                exit = scaleOut(targetScale = 0.5f) + fadeOut(),
            ) { BellButton(state.bellCount) { actions.showInvitations(true) } }
            HeaderButton(AgendaIcons.Calendars, stringResource(R.string.agenda_calendars), { actions.showCalendars(true) })
        }
        when (state.view) {
            AgendaView.Day -> WeekStrip(state, actions)
            AgendaView.ThreeDays -> ThreeDayHeads(state)
            AgendaView.Month -> WeekdayLetters()
            AgendaView.Year, AgendaView.List -> Unit
        }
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

/** Back to today: the day of the month in a ring, the size of the header's other round buttons. */
@Composable
private fun TodayButton(today: LocalDate, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.agenda_today)
    Box(
        Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(30.dp).border(1.5.dp, colors.ink, CircleShape), contentAlignment = Alignment.Center) {
            Text(today.dayOfMonth.toString(), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = colors.ink, style = TextStyle(fontFeatureSettings = "tnum"))
        }
    }
}

/** The bell of the invitations, with their number: shown only while some wait for an answer. */
@Composable
private fun BellButton(count: Int, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = if (count == 0) stringResource(R.string.invitations_bell) else pluralStringResource(R.plurals.invitations_bell_count, count, count)
    HeaderButton(label, onClick) {
        Icon(AgendaIcons.Bell, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp))
        // iOS 0.1.17: the count on an info capsule ringed with the canvas, "99+" past 99.
        if (count > 0) {
            Box(
                Modifier
                    .align(Alignment.Center)
                    .offset(x = 9.dp, y = (-8).dp)
                    .sizeIn(minWidth = 18.dp, minHeight = 18.dp)
                    .border(2.dp, colors.canvas, CircleShape)
                    .padding(1.dp)
                    .background(colors.info, CircleShape)
                    .padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(if (count > 99) "99+" else count.toString(), fontSize = 11.sp, lineHeight = 12.sp, fontWeight = FontWeight.Bold, color = Color.White)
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
                DayNumber(day, filled = chosen, size = 17.sp, diameter = 35.dp, color = if (day.isWeekend) colors.ink2 else colors.ink)
            }
        }
    }
}

private val headDay get() = dateFormat("EEE")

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
                DayNumber(day, filled = today, size = 17.sp, diameter = 34.dp, weight = FontWeight.SemiBold)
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

/** iOS « Nouvel événement »: the shared floating button, folded to its « + » while a list is read downward. */
@Composable
private fun NewEventButton(actions: AgendaActions, enabled: Boolean, modifier: Modifier) {
    val label = stringResource(R.string.agenda_new_event)
    FloatingButton(
        AgendaIcons.Plus,
        label = label,
        onClick = { if (enabled) actions.newEvent() },
        modifier = modifier.alpha(if (enabled) 1f else 0.4f).semantics { if (!enabled) disabled() },
    )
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
        AgendaError.ColorUnavailable -> R.string.agenda_error_color_unavailable
        AgendaError.WorkingHours -> R.string.agenda_error_working_hours
        AgendaError.TooMany -> R.string.agenda_error_too_many
        AgendaError.EventUnchecked -> R.string.agenda_error_event_unchecked
        AgendaError.EventCannotTell -> R.string.agenda_error_event_cannot_tell
        AgendaError.EventNoAnswer -> R.string.agenda_error_event_no_answer
        AgendaError.EventDeleted -> R.string.agenda_error_event_deleted
        AgendaError.AnswerUnchecked -> R.string.agenda_error_answer_unchecked
        AgendaError.AnswerBusy -> R.string.agenda_error_answer_busy
    },
)

/** Why the save failed, then what became of the event when it is no longer where it was. */
@Composable
internal fun editorErrorText(editor: EditorState): String? {
    val removed = when (editor.removed) {
        Removed.NotMade -> stringResource(R.string.agenda_error_event_removed)
        Removed.Unsure -> stringResource(R.string.agenda_error_event_removed_unsure)
        null -> null
    }
    // It says there was no answer by itself, and what to do then.
    val reason = editor.error?.takeUnless { removed != null && it == AgendaError.EventNoAnswer }?.let { errorText(it) }
    return listOfNotNull(reason, removed).joinToString(" ").ifEmpty { null }
}

@Composable
internal fun noticeText(notice: AgendaNotice): String = stringResource(
    when (notice.kind) {
        AgendaNotice.Kind.Untouched -> R.string.agenda_notice_move_untouched
        AgendaNotice.Kind.UnderWay -> io.selfhostr.plimail.core.ui.R.string.move_under_way
        AgendaNotice.Kind.GuestsUntold -> R.string.agenda_notice_guests_untold
        AgendaNotice.Kind.GuestsUnsure -> R.string.agenda_notice_guests_unsure
        AgendaNotice.Kind.SaveFailed -> R.string.agenda_notice_save_failed
        AgendaNotice.Kind.SaveUnsure -> R.string.agenda_notice_save_unsure
        // It can be opened: never asked to be typed again.
        AgendaNotice.Kind.Removed -> if (notice.lost) R.string.agenda_notice_move_removed else R.string.agenda_notice_removed
        AgendaNotice.Kind.RemovedUnsure -> if (notice.lost) R.string.agenda_notice_move_unsure else R.string.agenda_notice_removed_unsure
    },
    notice.event.ifEmpty { stringResource(R.string.event_untitled) },
)

/** What was moved and did not get there can be opened again; it is only thrown away once that is confirmed. */
@Composable
private fun NoticeBanner(notice: AgendaNotice, actions: AgendaActions) {
    var discard by remember(notice) { mutableStateOf(false) }
    val untouched = notice.kind == AgendaNotice.Kind.Untouched
    Banner(
        noticeText(notice),
        under = if (!notice.lost && !untouched) null else {
            {
                if (notice.lost) TextButton(onClick = { discard = true }) { Text(stringResource(R.string.agenda_move_discard)) }
                TextButton(onClick = { actions.reopen(notice) }) { Text(stringResource(R.string.agenda_move_reopen)) }
            }
        },
    ) {
        if (!notice.lost) CloseButton { if (untouched) actions.discard(notice) else actions.dismissNotice(notice) }
    }
    if (discard) {
        ThemedConfirmation(
            title = stringResource(R.string.agenda_move_discard_title, notice.event.ifEmpty { stringResource(R.string.event_untitled) }),
            message = stringResource(R.string.agenda_move_discard_body),
            actions = listOf(MenuAction(stringResource(R.string.agenda_move_discard), destructive = true) { actions.discard(notice) }),
            cancel = stringResource(R.string.event_cancel),
            onDismiss = { discard = false },
        )
    }
}

@Composable
private fun ErrorBanner(error: AgendaError, actions: AgendaActions) = Banner(errorText(error)) {
    if (error == AgendaError.Load || error == AgendaError.Network) {
        TextButton(onClick = actions::retry) { Text(stringResource(R.string.agenda_retry)) }
    } else {
        CloseButton(actions::dismissError)
    }
}

/** As over the mail list (`ListBanner`): the days are those the phone has, the server did not give them again. */
@Composable
private fun StaleLine() {
    val colors = PlimailTheme.colors
    Text(
        stringResource(R.string.agenda_stale),
        modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().background(colors.surface2, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        fontSize = 13.sp,
        color = colors.ink2,
    )
}

@Composable
private fun Banner(text: String, under: (@Composable () -> Unit)? = null, button: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    Column(
        Modifier
            .padding(horizontal = Space.s8, vertical = Space.s2)
            .fillMaxWidth()
            .background(colors.surface2, RoundedCornerShape(12.dp))
            .padding(start = Space.s6),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(text, modifier = Modifier.weight(1f).padding(vertical = Space.s5), fontSize = FontSize.md, color = colors.warningInk)
            button()
        }
        if (under != null) FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) { under() }
    }
}

@Composable
private fun CloseButton(onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(Size.touch)) {
        Icon(AgendaIcons.Close, contentDescription = stringResource(R.string.agenda_close), tint = PlimailTheme.colors.ink2, modifier = Modifier.size(18.dp))
    }
}

/** The scope of an edit or a delete of a repeated event, or the confirmation of a delete. */
@Composable
private fun PromptDialog(state: AgendaUiState, actions: AgendaActions) {
    val prompt = state.prompt ?: return
    val cancel = stringResource(R.string.event_cancel)
    // iOS 0.1.17 `themedConfirmation`: from the bottom, in the app's theme.
    when (prompt) {
        Prompt.ConfirmDelete -> ThemedConfirmation(
            title = stringResource(R.string.event_delete_title),
            message = when {
                // Guests that came with an imported file get no cancellation: never say they are told.
                state.detail?.guestsImported == true -> stringResource(R.string.event_delete_body_imported)
                state.detail?.organizerIsMe == true && state.detail.attendees.isNotEmpty() -> stringResource(R.string.event_delete_body)
                else -> null
            },
            actions = listOf(MenuAction(stringResource(R.string.event_delete), destructive = true) { actions.delete(EditScope.All) }),
            cancel = cancel,
            onDismiss = actions::dismissPrompt,
        )
        Prompt.EditScope, Prompt.DeleteScope -> {
            val delete = prompt == Prompt.DeleteScope
            val run = { scope: EditScope -> if (delete) actions.delete(scope) else actions.edit(scope) }
            ThemedConfirmation(
                title = stringResource(if (delete) R.string.event_scope_delete_title else R.string.event_scope_edit_title),
                actions = listOf(
                    MenuAction(stringResource(R.string.event_scope_this), destructive = delete) { run(EditScope.This) },
                    MenuAction(stringResource(R.string.event_scope_all), destructive = delete) { run(EditScope.All) },
                ),
                cancel = cancel,
                onDismiss = actions::dismissPrompt,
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
