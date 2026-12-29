package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.hourText
import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.reportsScroll
import java.time.LocalDate
import java.time.temporal.ChronoUnit

// The "Jour" and "3 jours" views of the iOS app (AgendaDayView, AgendaDayGrid): the hours down the left, the
// all-day events in a row at the top, the timed ones as cards washed with their calendar's colour at their hour
// (side by side where they overlap), a line at the current time across today. A swipe moves by one day or three;
// a tap on a card opens it, a long press on an empty slot starts an event at that half hour.

private const val PagerPages = 20_001
private const val PagerCenter = 10_000

/** The geometry of each view: hour height, the gutter of the hours, the shortest card drawn. */
private class GridMetrics(val days: Int) {
    val hour: Dp = if (days == 1) 60.dp else 48.dp
    val timeWidth: Dp = if (days == 1) 56.dp else 52.dp
    val minimumMinutes = if (days == 1) 30 else 22
    val allDayShown = if (days == 1) 3 else 2
}

/** The wash of a Saturday or a Sunday column (and of today in the 3-day view). */
@Composable
internal fun weekendWash(): Color = PlimailTheme.colors.ink.copy(alpha = 0.045f)

/** An event's colours: a wash of its calendar's colour behind the text, the colour itself for the bar. */
internal data class EventTint(val fill: Color, val solid: Color)

@Composable
internal fun tintOf(state: AgendaUiState, event: Occurrence): EventTint {
    val solid = state.colorOf(event, PlimailTheme.colors.info)
    return EventTint(solid.copy(alpha = 0.22f), solid)
}

/** A dashed edge in the calendar's colour: an invitation not answered yet, as in every view. */
internal fun Modifier.awaitingEdge(awaits: Boolean, color: Color, radius: Dp): Modifier = if (!awaits) {
    this
} else {
    drawWithContent {
        drawContent()
        val w = 1.dp.toPx()
        drawRoundRect(
            color = color,
            topLeft = Offset(w / 2, w / 2),
            size = androidx.compose.ui.geometry.Size(size.width - w, size.height - w),
            cornerRadius = CornerRadius(radius.toPx()),
            style = Stroke(width = w, pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 2.dp.toPx()))),
        )
    }
}

/** [days] 1: the "Jour" view; 3: the "3 jours" view. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun DayGrid(state: AgendaUiState, actions: AgendaActions, days: Int, targets: ZoomTargets) {
    val colors = PlimailTheme.colors
    val metrics = remember(days) { GridMetrics(days) }
    val density = LocalDensity.current
    val hourPx = with(density) { metrics.hour.toPx() }
    // The pager's pages are steps of [days] from the day the view opened on.
    var origin by remember(days) { mutableStateOf(state.selected) }
    val pager = rememberPagerState(initialPage = PagerCenter) { PagerPages }
    fun firstDay(page: Int): LocalDate = origin.plusDays((page - PagerCenter).toLong() * days)
    val selected by rememberUpdatedState(state.selected)
    LaunchedEffect(pager, days) {
        snapshotFlow { pager.settledPage }.collect { page ->
            val day = firstDay(page)
            if (day != selected) actions.select(day)
        }
    }
    LaunchedEffect(state.selected, days) {
        val diff = ChronoUnit.DAYS.between(origin, state.selected)
        if (diff % days != 0L) {
            origin = state.selected
            pager.scrollToPage(PagerCenter)
        } else {
            val target = PagerCenter + (diff / days).toInt()
            if (pager.currentPage != target && !pager.isScrollInProgress) pager.animateScrollToPage(target)
        }
    }
    val scroll = rememberScrollState()
    LaunchedEffect(state.scrollRequest, days) {
        val visible = (0 until days).map { state.selected.plusDays(it.toLong()) }
        val hour = if (state.today in visible) (state.now.hour - 1).coerceAtLeast(0) else 7
        scroll.scrollTo((hourPx * hour.coerceAtMost(16)).toInt())
    }
    val shown = (0 until days).map { firstDay(pager.currentPage).plusDays(it.toLong()) }
    val todayShown = state.today in shown
    val next = stringResource(if (days == 1) R.string.agenda_next_day else R.string.agenda_next_days)
    val previous = stringResource(if (days == 1) R.string.agenda_previous_day else R.string.agenda_previous_days)
    Column(
        Modifier.fillMaxSize().semantics {
            customActions = listOf(
                CustomAccessibilityAction(next) { actions.select(state.selected.plusDays(days.toLong())); true },
                CustomAccessibilityAction(previous) { actions.select(state.selected.minusDays(days.toLong())); true },
            )
        },
    ) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        AllDayRow(state, actions, shown, metrics)
        Box(Modifier.weight(1f).fillMaxWidth().reportsScroll(scroll).verticalScroll(scroll)) {
            // The day ends at 24:00: the bar sits under the grid, not over it, so only a hair of room under it.
            Row(Modifier.padding(top = 8.dp, bottom = 4.dp)) {
                HourLabels(state, metrics, todayShown)
                HorizontalPager(
                    state = pager,
                    modifier = Modifier
                        .weight(1f)
                        .height(metrics.hour * 24)
                        .onGloballyPositioned { c ->
                            targets.bounds(c)?.let {
                                targets.gridLeft = it.left
                                targets.columnWidth = it.width / days
                            }
                        },
                    beyondViewportPageCount = 1,
                ) { page ->
                    val first = firstDay(page)
                    Row(Modifier.fillMaxSize().padding(end = if (days == 1) 16.dp else 0.dp)) {
                        (0 until days).forEach { i ->
                            DayColumn(state, actions, first.plusDays(i.toLong()), metrics, hourPx, Modifier.weight(1f).fillMaxHeight())
                        }
                    }
                }
            }
        }
    }
}

/** The all-day events of the days on screen as pills, then "+n"; no row when none of them has one. */
@Composable
private fun AllDayRow(state: AgendaUiState, actions: AgendaActions, days: List<LocalDate>, metrics: GridMetrics) {
    val perDay = days.map { state.days[it].orEmpty().allDayOn(it, state.zone) }
    val most = perDay.maxOfOrNull { it.size } ?: 0
    if (most == 0) return
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(
            stringResource(if (metrics.days == 1) R.string.agenda_all_day_row else R.string.agenda_all_day_short),
            modifier = Modifier.width(metrics.timeWidth).padding(end = 6.dp, top = 4.dp),
            fontSize = 10.sp,
            color = colors.ink2,
            maxLines = 1,
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
        )
        Row(Modifier.weight(1f).padding(end = if (metrics.days == 1) 16.dp else 0.dp)) {
            perDay.forEachIndexed { i, items ->
                Column(
                    Modifier.weight(1f).padding(horizontal = 1.dp).then(
                        if (!state.workingHours.works(days[i].dayOfWeek)) Modifier.background(offHoursShade(weekend = true)) else Modifier,
                    ),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    items.take(metrics.allDayShown).forEach { AllDayPill(state, it, actions) }
                    if (items.size > metrics.allDayShown) {
                        Text("+${items.size - metrics.allDayShown}", fontSize = 11.sp, fontWeight = FontWeight.Medium, color = colors.ink2, modifier = Modifier.padding(start = 4.dp))
                    }
                }
            }
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
}

/** An all-day event in one line: a wash of its colour with a 3 dp bar of it on the left. */
@Composable
private fun AllDayPill(state: AgendaUiState, event: Occurrence, actions: AgendaActions) {
    val tint = tintOf(state, event)
    val allDay = stringResource(R.string.agenda_all_day)
    val title = event.summary.ifBlank { stringResource(R.string.event_untitled) }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 22.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(tint.fill)
            .awaitingEdge(event.awaitsAnswer, tint.solid, 6.dp)
            .clickable { actions.open(event) }
            .semantics(mergeDescendants = true) { contentDescription = "$title, $allDay" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(3.dp).height(22.dp).background(tint.solid))
        Text(
            title,
            modifier = Modifier.padding(start = 6.dp, end = 4.dp),
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = PlimailTheme.colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** "08:00" on the lines; the time now in bold when today is on screen, and the hour it would overlap left out. */
@Composable
private fun HourLabels(state: AgendaUiState, metrics: GridMetrics, todayShown: Boolean) {
    val colors = PlimailTheme.colors
    val nowMinute = state.now.hour * 60 + state.now.minute
    val h24 = uses24Hour()
    Box(Modifier.width(metrics.timeWidth).height(metrics.hour * 24)) {
        (0 until 24).forEach { hour ->
            val near = todayShown && kotlin.math.abs(nowMinute - hour * 60) * metrics.hour.value / 60 < 14
            if (!near) {
                Text(
                    hourText(hour, h24),
                    modifier = Modifier.align(Alignment.TopEnd).offset(y = metrics.hour * hour - 7.dp).padding(end = 6.dp),
                    fontSize = 11.sp,
                    color = colors.ink2,
                    maxLines = 1,
                )
            }
        }
        if (todayShown) {
            Text(
                formatTime(state.now.toLocalTime(), h24),
                modifier = Modifier.align(Alignment.TopEnd).offset(y = metrics.hour * (nowMinute / 60f) - 7.dp).padding(end = 6.dp),
                // "10:45 PM" is wider than "22:45": a point smaller so it stays in the gutter.
                fontSize = if (h24) 11.sp else 10.sp,
                softWrap = false,
                fontWeight = FontWeight.SemiBold,
                color = colors.ink,
                maxLines = 1,
            )
        }
    }
}

/**
 * One day: the hours not worked tinted lightly (all of Saturday and Sunday, more strongly) with a thin line where the working hours begin
 * and end, as on the web, its hour lines, then its cards above them, the line of the time now on today.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DayColumn(state: AgendaUiState, actions: AgendaActions, day: LocalDate, metrics: GridMetrics, hourPx: Float, modifier: Modifier) {
    val colors = PlimailTheme.colors
    val blocks = state.days[day].orEmpty().blocksOn(day, state.zone, metrics.minimumMinutes)
    val today = day == state.today
    val wash = if (today && metrics.days > 1) colors.ink.copy(alpha = 0.03f) else Color.Transparent
    val line = colors.line
    val shade = offHoursShade(weekend = !state.workingHours.works(day.dayOfWeek))
    val edge = colors.ink3
    val off = state.workingHours.offMinutes(day.dayOfWeek)
    val edges = state.workingHours.edgeMinutes(day.dayOfWeek)
    val canCreate = state.canCreate
    BoxWithConstraints(
        modifier
            .background(wash)
            .drawBehind {
                val stroke = 0.5.dp.toPx().coerceAtLeast(1f)
                val minutePx = hourPx / 60f
                off.forEach { r ->
                    drawRect(shade, topLeft = Offset(0f, r.first * minutePx), size = androidx.compose.ui.geometry.Size(size.width, (r.last + 1 - r.first) * minutePx))
                }
                for (h in 0 until 24) drawRect(line, topLeft = Offset(0f, h * hourPx), size = androidx.compose.ui.geometry.Size(size.width, stroke))
                val hair = 1.dp.toPx()
                edges.forEach { m -> drawRect(edge, topLeft = Offset(0f, m * minutePx - hair / 2), size = androidx.compose.ui.geometry.Size(size.width, hair)) }
                if (metrics.days > 1) drawRect(line, topLeft = Offset.Zero, size = androidx.compose.ui.geometry.Size(1.dp.toPx(), size.height))
            }
            .pointerInput(day, canCreate) {
                detectTapGestures(
                    onLongPress = { at ->
                        if (canCreate) {
                            val minute = ((at.y / hourPx * 60).toInt() / 30 * 30).coerceIn(0, 23 * 60 + 30)
                            actions.newAt(day.atTime(minute / 60, minute % 60))
                        }
                    },
                )
            },
    ) {
        val width = maxWidth
        blocks.forEach { EventBlock(state, actions, it, width, metrics) }
        if (today) {
            val y = metrics.hour * ((state.now.hour * 60 + state.now.minute) / 60f)
            Row(Modifier.fillMaxWidth().offset(y = y - 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(colors.ink, CircleShape))
                Box(Modifier.weight(1f).height(2.dp).background(colors.ink))
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun EventBlock(state: AgendaUiState, actions: AgendaActions, block: Block, width: Dp, metrics: GridMetrics) {
    val colors = PlimailTheme.colors
    val event = block.event
    val tint = tintOf(state, event)
    val slot = width / maxOf(block.columns, 1)
    val minutes = maxOf(block.endMinute - block.startMinute, metrics.minimumMinutes)
    val height = metrics.hour * (minutes / 60f)
    val title = event.summary.ifBlank { stringResource(R.string.event_untitled) }
    val h24 = uses24Hour()
    val time = event.timeRange(state.zone, h24).orEmpty()
    val start = event.startTime(state.zone)?.toLocalTime()?.let { formatTime(it, h24) }.orEmpty()
    Row(
        Modifier
            .offset(x = slot * block.column + 1.dp, y = metrics.hour * (block.startMinute / 60f))
            .width(maxOf(slot - 2.dp, 1.dp))
            .height(maxOf(height - 1.dp, 1.dp))
            .clip(RoundedCornerShape(6.dp))
            .background(tint.fill)
            .awaitingEdge(event.awaitsAnswer, tint.solid, 6.dp)
            .combinedClickable(onClick = { actions.open(event) }, onLongClick = { actions.open(event) })
            .semantics(mergeDescendants = true) { contentDescription = "$title, $time" },
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(tint.solid))
        Column(Modifier.padding(start = if (metrics.days == 1) 6.dp else 4.dp, end = 2.dp, top = 3.dp, bottom = 3.dp)) {
            val lines = when {
                slot < 64.dp -> 1
                metrics.days == 1 -> if (height < 56.dp) 1 else 3
                else -> maxOf(((height.value - 6) / 15).toInt() - (if (height >= 44.dp) 1 else 0), 1)
            }
            Text(title, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = colors.ink, maxLines = lines, overflow = TextOverflow.Ellipsis, lineHeight = 15.sp)
            if (height >= (if (metrics.days == 1) 40.dp else 44.dp)) {
                Text(if (metrics.days == 1) time else start, fontSize = 11.sp, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
