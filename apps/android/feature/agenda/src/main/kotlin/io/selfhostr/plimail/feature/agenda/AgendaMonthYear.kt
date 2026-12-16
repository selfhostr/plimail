package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

// The "Mois" and "Année" views of the iOS app (AgendaMonthScroll, AgendaYearView): the weeks one under the other
// in one scroll, each day with up to three events as chips; the years with their twelve months in three columns.

private const val MonthsAround = 60L
private const val YearsAround = 40
private val RowHeight = 112.dp
private const val MaxChips = 3

/** [prepare]: the way and the centre of the zoom that a tap starts, before the view changes. */
@Composable
internal fun MonthScroll(state: AgendaUiState, actions: AgendaActions, targets: ZoomTargets, prepare: (out: Boolean, at: Offset?) -> Unit) {
    val anchor = remember { state.visibleMonth }
    val first = remember(anchor) { firstWeekOf(anchor.minusMonths(MonthsAround)) }
    val weeks = remember(anchor) {
        val last = firstWeekOf(anchor.plusMonths(MonthsAround + 1))
        generateSequence(first) { it.plusWeeks(1) }.takeWhile { it.isBefore(last) }.toList()
    }
    fun indexOf(month: LocalDate) = ChronoUnit.WEEKS.between(first, firstWeekOf(month)).toInt().coerceIn(0, weeks.size - 1)
    val list = rememberLazyListState(initialFirstVisibleItemIndex = indexOf(state.visibleMonth))
    val rowPx = with(LocalDensity.current) { RowHeight.toPx() }
    LaunchedEffect(list) {
        snapshotFlow { list.firstVisibleItemIndex + if (list.firstVisibleItemScrollOffset > rowPx / 2) 1 else 0 }
            .collect { i -> weeks.getOrNull(i)?.let { actions.showMonth(monthOfWeek(it)) } }
    }
    val request = remember { state.scrollRequest }
    LaunchedEffect(state.scrollRequest) {
        if (state.scrollRequest != request) list.animateScrollToItem(indexOf(state.today))
    }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 120.dp)) {
        items(weeks, key = { it.toEpochDay() }) { monday -> WeekRow(state, actions, targets, monday, prepare) }
    }
}

@Composable
private fun WeekRow(state: AgendaUiState, actions: AgendaActions, targets: ZoomTargets, monday: LocalDate, prepare: (Boolean, Offset?) -> Unit) {
    val colors = PlimailTheme.colors
    val month = monthOfWeek(monday)
    Column(Modifier.fillMaxWidth().height(RowHeight).zoomTarget(targets, targets.weeks, monday)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        Row(Modifier.fillMaxSize()) {
            (0L until 7L).forEach { offset ->
                val day = monday.plusDays(offset)
                DayCell(state, actions, day, outside = day.month != month.month, Modifier.weight(1f).fillMaxHeight()) {
                    prepare(false, targets.center(day))
                    actions.openDay(day)
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DayCell(state: AgendaUiState, actions: AgendaActions, day: LocalDate, outside: Boolean, modifier: Modifier, open: () -> Unit) {
    val colors = PlimailTheme.colors
    val today = day == state.today
    val items = state.events.on(day, state.zone)
    val shown = items.take(MaxChips)
    val label = dayTitle(day, state.today)
    val description = if (items.isEmpty()) label else "$label, ${items.joinToString(", ") { it.summary }}"
    Column(
        modifier
            .then(if (day.isWeekend) Modifier.background(weekendWash()) else Modifier)
            .combinedClickable(role = Role.Button, onClick = open, onLongClick = { if (state.canCreate) actions.newOn(day) })
            .semantics(mergeDescendants = true) { contentDescription = description }
            .padding(start = 2.dp, end = 2.dp, top = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Box(
            Modifier.size(24.dp).background(if (today) colors.ink else androidx.compose.ui.graphics.Color.Transparent, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                day.dayOfMonth.toString(),
                fontSize = 13.sp,
                fontWeight = if (today) FontWeight.SemiBold else FontWeight.Normal,
                color = when {
                    today -> colors.canvas
                    outside || day.isWeekend -> colors.ink2
                    else -> colors.ink
                },
            )
        }
        shown.forEach { Chip(state, it) }
        if (items.size > shown.size) Text("+${items.size - shown.size}", fontSize = 10.sp, color = colors.ink2)
    }
}

/** One event: its title on a wash of its calendar's colour, on one line. */
@Composable
private fun Chip(state: AgendaUiState, event: Occurrence) {
    val tint = tintOf(state, event)
    Box(
        Modifier
            .fillMaxWidth()
            .height(16.dp)
            .background(tint.fill, RoundedCornerShape(4.dp))
            .awaitingEdge(event.awaitsAnswer, tint.solid, 4.dp)
            .padding(horizontal = 4.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(
            event.summary.ifBlank { "-" },
            fontSize = 10.sp,
            lineHeight = 12.sp,
            fontWeight = FontWeight.Medium,
            color = PlimailTheme.colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Clip,
        )
    }
}

private val miniMonthName = DateTimeFormatter.ofPattern("LLLL", French)

@Composable
internal fun YearScroll(state: AgendaUiState, actions: AgendaActions, targets: ZoomTargets, prepare: (out: Boolean, at: Offset?) -> Unit) {
    val anchor = remember { state.visibleYear }
    val years = remember(anchor) { ((anchor - YearsAround)..(anchor + YearsAround)).toList() }
    val list = rememberLazyListState(initialFirstVisibleItemIndex = YearsAround)
    LaunchedEffect(list) {
        snapshotFlow { list.firstVisibleItemIndex }.collect { i -> years.getOrNull(i)?.let(actions::showYear) }
    }
    val request = remember { state.scrollRequest }
    LaunchedEffect(state.scrollRequest) {
        if (state.scrollRequest != request) list.animateScrollToItem((state.today.year - years.first()).coerceIn(0, years.size - 1))
    }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 120.dp)) {
        items(years, key = { it }) { year -> YearBlock(state, actions, targets, year, prepare) }
    }
}

@Composable
private fun YearBlock(state: AgendaUiState, actions: AgendaActions, targets: ZoomTargets, year: Int, prepare: (Boolean, Offset?) -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
            year.toString(),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .clickable(role = Role.Button) {
                    prepare(false, null)
                    actions.openMonth(if (year == state.today.year) state.today.withDayOfMonth(1) else LocalDate.of(year, 1, 1))
                }
                .padding(horizontal = 16.dp, vertical = 8.dp)
                .semantics { heading() },
            fontSize = 22.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (year == state.today.year) colors.ink else colors.ink,
        )
        (0 until 4).forEach { row ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                (1..3).forEach { col ->
                    val month = LocalDate.of(year, row * 3 + col, 1)
                    MiniMonth(
                        state,
                        month,
                        Modifier
                            .weight(1f)
                            .zoomTarget(targets, targets.months, month)
                            .clickable(role = Role.Button) {
                                prepare(false, targets.months[month]?.center)
                                actions.openMonth(month)
                            },
                    )
                }
            }
        }
    }
}

/** One month of the year view: its name, then the days in rows of seven, Monday first; weekends greyed. */
@Composable
private fun MiniMonth(state: AgendaUiState, month: LocalDate, modifier: Modifier) {
    val colors = PlimailTheme.colors
    val current = month.year == state.today.year && month.month == state.today.month
    val lead = month.dayOfWeek.value - 1
    val days = month.lengthOfMonth()
    val rows = (lead + days + 6) / 7
    val name = miniMonthName.format(month).capitalized()
    Column(modifier.semantics(mergeDescendants = true) { contentDescription = "$name ${month.year}" }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = if (current) colors.ink else colors.ink, maxLines = 1, modifier = Modifier.padding(bottom = 2.dp))
        (0 until rows).forEach { row ->
            Row(Modifier.fillMaxWidth()) {
                (0 until 7).forEach { col ->
                    val day = row * 7 + col - lead + 1
                    val valid = day in 1..days
                    val today = valid && current && day == state.today.dayOfMonth
                    Box(Modifier.weight(1f).height(15.dp), contentAlignment = Alignment.Center) {
                        if (today) Box(Modifier.size(15.dp).background(colors.ink, CircleShape))
                        if (valid) {
                            Text(
                                "$day",
                                fontSize = 9.sp,
                                lineHeight = 10.sp,
                                fontWeight = if (today) FontWeight.Bold else FontWeight.Medium,
                                color = when {
                                    today -> colors.canvas
                                    col >= 5 -> colors.ink2
                                    else -> colors.ink
                                },
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}
