package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.reportsScroll
import kotlinx.coroutines.launch
import kotlin.math.pow

/** Figures of one width, for the times. */
private val Tnum = TextStyle(fontFeatureSettings = "tnum")

private val barNameFormat get() = dateFormat("EEEE d MMMM")

/**
 * The "Planning" view (mockup D, ported from the iOS AgendaListView): from the selected day's week on, a card per week
 * with its days as bars of their load (a tap scrolls to the day), then the days that have something as solid cards in
 * their calendar's colour, the all-day ones first, the empty days gathered in one line, and the time now across today.
 */
@Composable
internal fun PlanningList(state: AgendaUiState, actions: AgendaActions) {
    val first = state.selected
    val horizon = first.plusDays(ListDays.toLong()).let { end ->
        state.loaded?.end?.plusDays(1)?.let { minOf(it, end) } ?: end
    }
    val plan = remember(state.days, first, horizon, state.today, state.zone) {
        val events = DayRange(first, horizon).days().flatMap { state.days[it].orEmpty() }.distinctBy { it.id }.toList()
        planning(events, first, horizon, state.today, state.zone)
    }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val request = remember { intArrayOf(state.scrollRequest) }
    LaunchedEffect(state.scrollRequest) {
        if (request[0] != state.scrollRequest) list.animateScrollToItem(0)
        request[0] = state.scrollRequest
    }
    val empty = !plan.hasEvents && !state.loading
    val indexOf = remember(plan) { plan.blocks.withIndex().associate { (i, b) -> b.key to i } }
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize().reportsScroll(list).testTag("agendaPlanning"),
        contentPadding = PaddingValues(start = Space.s8, end = Space.s8, top = Space.s2, bottom = 88.dp),
    ) {
        plan.blocks.forEachIndexed { index, block ->
            item(key = block.key) {
                when (block) {
                    is PlanningBlock.Week -> WeekCard(state, block, first) { day ->
                        val target = plan.anchors[day]?.let { indexOf[it] } ?: return@WeekCard
                        scope.launch { list.animateScrollToItem(target + if (target > 0 && empty) 1 else 0) }
                    }
                    is PlanningBlock.Day -> DayBlock(state, block, actions)
                    is PlanningBlock.Free -> FreeRun(block)
                }
            }
            // Nothing in the coming days: said under the first week, where it is seen.
            if (index == 0 && empty) {
                item(key = "empty") { FootNote(stringResource(R.string.agenda_no_upcoming), modifier = Modifier.padding(top = Space.s8)) }
            }
        }
    }
}

@Composable
private fun freeDays(count: Int): String =
    if (count == 0) stringResource(R.string.planning_no_free_day) else pluralStringResource(R.plurals.planning_free_days, count, count)

// ---- Week ------------------------------------------------------------------------------------------------

@Composable
private fun WeekCard(state: AgendaUiState, week: PlanningBlock.Week, first: java.time.LocalDate, select: (java.time.LocalDate) -> Unit) {
    val colors = PlimailTheme.colors
    Column(
        Modifier
            .padding(top = Space.s6, bottom = Space.s2)
            .fillMaxWidth()
            .background(colors.surface, RoundedCornerShape(16.dp))
            .border(1.dp, colors.line, RoundedCornerShape(16.dp))
            // The bars take the whole width between 6 dp edges, each with its own 4 dp margins: 48 dp to tap.
            .padding(start = 6.dp, end = 6.dp, top = 12.dp, bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(Space.s3),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = Space.s4).semantics(mergeDescendants = true) { heading() },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(planningWeekTitle(week.start, state.today), fontSize = FontSize.md, fontWeight = FontWeight.SemiBold, color = colors.ink)
            Spacer(Modifier.weight(1f).padding(horizontal = Space.s4))
            Text(freeDays(week.free(first)), fontSize = FontSize.md, fontWeight = FontWeight.Medium, color = colors.ink2)
        }
        Row(Modifier.fillMaxWidth().height(48.dp)) {
            week.days.forEach { day -> Bar(day, state.today, Modifier.weight(1f)) { select(day.date) } }
        }
    }
}

@Composable
private fun Bar(day: PlanningWeekDay, today: java.time.LocalDate, modifier: Modifier, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val isToday = day.date == today
    val empty = day.count == 0
    val height: Dp = if (empty) 10.dp else minOf(29, 8 + day.count * 4).dp
    val name = barNameFormat.format(day.date)
    val value = when {
        !day.loaded -> ""
        empty -> stringResource(R.string.planning_free)
        else -> pluralStringResource(R.plurals.planning_events, day.count, day.count)
    }
    Column(
        modifier
            .fillMaxSize()
            .clickable(enabled = day.loaded, role = Role.Button, onClick = onClick)
            .testTag("planningBar")
            .clearAndSetSemantics {
                contentDescription = name
                stateDescription = value
                role = Role.Button
                if (!day.loaded) disabled()
            }
            .padding(horizontal = Space.s2),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s2, Alignment.Bottom),
    ) {
        val shape = RoundedCornerShape(5.dp)
        Box(
            Modifier.fillMaxWidth().height(height).then(
                if (empty || !day.loaded) {
                    Modifier.dashedEdge(colors.lineStrong, 5.dp, 1.5.dp, 3.dp, 2.5.dp)
                } else {
                    Modifier.background(if (isToday) colors.ink else colors.lineStrong, shape)
                },
            ),
        )
        Text(
            dayLetter(day.date),
            fontSize = FontSize.xs,
            fontWeight = if (isToday) FontWeight.Bold else FontWeight.Medium,
            color = if (isToday) colors.ink else colors.ink3,
        )
    }
}

// ---- Days ------------------------------------------------------------------------------------------------

@Composable
private fun DayBlock(state: AgendaUiState, block: PlanningBlock.Day, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val isToday = block.date == state.today
    val nowAt = if (isToday) nowSlot(block.events, state.now, state.zone) else -1
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.padding(top = Space.s6, bottom = Space.s3).semantics(mergeDescendants = true) { heading() },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s4),
        ) {
            Text(planningDayTitle(block.date), fontSize = FontSize.lg, fontWeight = FontWeight.Bold, color = colors.ink)
            if (isToday) {
                Text(
                    stringResource(R.string.agenda_today),
                    modifier = Modifier.background(colors.ink, CircleShape).padding(horizontal = Space.s4, vertical = Space.s1),
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.canvas,
                )
            } else if (block.date == state.today.plusDays(1)) {
                Text(stringResource(R.string.planning_tomorrow), fontSize = FontSize.md, fontWeight = FontWeight.Medium, color = colors.ink2)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
            block.events.forEachIndexed { index, event ->
                if (nowAt == index) NowLine(state)
                PlanningCard(state, event, block.date, actions)
            }
            if (nowAt == block.events.size) NowLine(state)
        }
    }
}

@Composable
private fun NowLine(state: AgendaUiState) {
    val colors = PlimailTheme.colors
    val time = formatTime(state.now.toLocalTime())
    val label = stringResource(R.string.planning_now)
    Row(
        Modifier.fillMaxWidth().height(20.dp).clearAndSetSemantics { contentDescription = label; stateDescription = time },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            time,
            modifier = Modifier.background(colors.warning, CircleShape).padding(horizontal = 7.dp, vertical = Space.s1),
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Bold,
            style = Tnum,
            color = colors.canvas,
        )
        Box(Modifier.weight(1f).height(2.dp).background(colors.warning))
        Box(Modifier.size(8.dp).background(colors.warning, CircleShape))
    }
}

@Composable
private fun FreeRun(block: PlanningBlock.Free) {
    val colors = PlimailTheme.colors
    Row(
        Modifier
            .padding(top = Space.s5, bottom = Space.s1)
            .fillMaxWidth()
            .dashedEdge(colors.lineStrong, 12.dp, 1.dp, 4.dp, 3.dp)
            .padding(horizontal = Space.s6, vertical = 9.dp)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(freeDays(block.count), fontSize = FontSize.md, fontWeight = FontWeight.SemiBold, color = colors.ink)
        Spacer(Modifier.weight(1f).padding(horizontal = Space.s4))
        Text(planningFreeRange(block.from, block.to), fontSize = FontSize.md, color = colors.ink2)
    }
}

// ---- Cards -----------------------------------------------------------------------------------------------

@Composable
private fun PlanningCard(state: AgendaUiState, event: Occurrence, day: java.time.LocalDate, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val dark = colors.canvas.luminance() < 0.5f
    val tint = state.colorOf(event, colors.info)
    val pending = event.awaitsAnswer
    val wholeDay = event.wholeDay(day, state.zone)
    val ink = if (pending) colors.ink else planningText(dark)
    val ground = remember(tint, dark) { planningFill(tint, dark) }
    val start = event.startTime(state.zone)
    val end = event.endTime(state.zone)
    val past = !wholeDay && day == state.today && start != null && end != null && end.isAfter(start) && !end.toLocalDateTime().isAfter(state.now)
    val place = event.location?.trim().orEmpty()
    val title = event.summary.ifBlank { stringResource(R.string.event_untitled) }
    val toAnswer = stringResource(R.string.planning_to_answer)
    val time = if (wholeDay) stringResource(R.string.agenda_all_day) else event.timeRange(state.zone, uses24Hour()).orEmpty()
    val cal = state.calendar(event.calendarId)?.let { it.displayName ?: it.name }.orEmpty()
    val description = listOf(time, place, if (pending) stringResource(R.string.planning_pending) else "", cal).filter { it.isNotEmpty() }.joinToString(", ")
    val shape = RoundedCornerShape(12.dp)
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(min = if (wholeDay) 48.dp else 54.dp)
            .alpha(if (past) 0.85f else 1f)
            .clip(shape)
            .then(if (pending) Modifier.hatch(tint) else Modifier.background(ground))
            .then(if (pending) Modifier.dashedEdge(tint, 12.dp, 1.5.dp, 5.dp, 3.dp) else Modifier)
            .clickable(role = Role.Button) { actions.open(event) }
            .testTag("event-${event.id}")
            .clearAndSetSemantics {
                contentDescription = title
                stateDescription = description
                role = Role.Button
            }
            .padding(horizontal = Space.s6, vertical = if (wholeDay) Space.s5 else 9.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (wholeDay) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.size(Space.s4))
                Text(
                    if (pending) toAnswer else stringResource(R.string.planning_whole_day),
                    Modifier.alpha(0.9f),
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = ink,
                )
            }
        } else {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s5)) {
                Column(Modifier.weight(1f)) {
                    Text(title, fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    val sub = listOf(place, if (pending) toAnswer else "").filter { it.isNotEmpty() }
                    if (sub.isNotEmpty()) {
                        Text(sub.joinToString(" · "), Modifier.alpha(0.88f), fontSize = 12.5.sp, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        event.planningStart(day, state.zone).orEmpty(),
                        fontSize = FontSize.md,
                        fontWeight = FontWeight.SemiBold,
                        style = Tnum,
                        color = ink,
                    )
                    event.planningEnd(day, state.zone)?.let {
                        Text(it, Modifier.alpha(0.8f), fontSize = FontSize.sm, style = Tnum, color = ink)
                    }
                }
            }
        }
    }
}

/** A dashed rounded edge drawn over the content. */
private fun Modifier.dashedEdge(color: Color, radius: Dp, width: Dp, dash: Dp, gap: Dp): Modifier = drawWithContent {
    drawContent()
    val w = width.toPx()
    drawRoundRect(
        color = color,
        topLeft = Offset(w / 2, w / 2),
        size = androidx.compose.ui.geometry.Size(size.width - w, size.height - w),
        cornerRadius = CornerRadius(radius.toPx()),
        style = Stroke(width = w, pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash.toPx(), gap.toPx()))),
    )
}

/** An invitation not answered yet: diagonal stripes of the calendar's colour over nothing. */
private fun Modifier.hatch(color: Color): Modifier = drawWithContent {
    val step = 12.dp.toPx()
    val stripe = color.copy(alpha = 0.16f)
    var x = -size.height
    while (x < size.width) {
        drawLine(stripe, Offset(x, size.height), Offset(x + size.height, 0f), strokeWidth = step / 2)
        x += step * 1.414f
    }
    drawContent()
}

/** The text on a planning card: white, a little softer in the dark theme. */
internal fun planningText(dark: Boolean): Color = if (dark) Color(0xFFF4F6F8) else Color.White

/**
 * The ground of a planning card: the calendar's colour darkened until the white text reads on it (contrast 4.8 at
 * least), from deeper already in the dark theme, where a bright block would glare. As PlanningTint on iOS.
 */
internal fun planningFill(base: Color, dark: Boolean): Color {
    val text = if (dark) 0.965f else 1f
    var t = if (dark) 0.42f else 0.88f
    while (true) {
        val c = Color(base.red * t, base.green * t, base.blue * t)
        if (contrast(text, c) >= 4.8f || t <= 0.15f) return c
        t -= 0.04f
    }
}

private fun linear(c: Float): Float = if (c <= 0.03928f) c / 12.92f else ((c + 0.055f) / 1.055f).toDouble().pow(2.4).toFloat()

private fun contrast(text: Float, c: Color): Float {
    val l = 0.2126f * linear(c.red) + 0.7152f * linear(c.green) + 0.0722f * linear(c.blue)
    return (linear(text) + 0.05f) / (l + 0.05f)
}
