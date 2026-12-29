package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.core.ui.keepFairly
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

// Where the agenda's views put things, as on the iOS app (PlimailKit AgendaLayout): the events of a day on the
// hour grid, the weeks of the month scroll, and the steps of the pinch. Pure, so the tests pin them down.

/** Saturday and Sunday: drawn on a grey wash in every view. */
val LocalDate.isWeekend: Boolean get() = dayOfWeek == DayOfWeek.SATURDAY || dayOfWeek == DayOfWeek.SUNDAY

/** A timed event on the hour grid. Minutes count from midnight on the clock. */
data class Block(
    val event: Occurrence,
    /** 0 until 1440: where it starts on this day (0 when it began the day before). */
    val startMinute: Int,
    /** Where it ends on this day (1440 when it runs into the next day). */
    val endMinute: Int,
    /** Its column among the events it overlaps, from 0. */
    val column: Int = 0,
    /** How many columns its group of overlapping events needs. */
    val columns: Int = 1,
)

/** The all-day events of [day], and the timed ones that cover all of it, by start then title. */
fun List<Occurrence>.allDayOn(day: LocalDate, zone: ZoneId): List<Occurrence> {
    val dayStart = day.atStartOfDay(zone).toInstant()
    val dayEnd = day.plusDays(1).atStartOfDay(zone).toInstant()
    return filter { o ->
        o.covers(day, zone) && (o.allDay || (!Instant.parse(o.start).isAfter(dayStart) && !Instant.parse(o.end).isBefore(dayEnd)))
    }.sortedWith(compareBy({ it.start }, { it.summary }))
}

/** The most events of one day, and of all the days loaded, that the views draw: more is unreadable, and stops the phone. */
internal const val MaxDayEvents = 200
internal const val MaxEvents = 3_000

/**
 * The events the views can draw: all of them, but for a calendar with an event every minute. Then the first ones of every
 * event on each day, so the ordinary ones stay.
 */
fun List<Occurrence>.drawable(range: DayRange, zone: ZoneId, most: Int = MaxEvents): List<Occurrence> {
    if (size <= MaxDayEvents) return this
    val perDay = HashMap<LocalDate, Int>()
    val placed = map { o ->
        val first = maxOf(o.startDate(zone), range.start)
        o to DayRange(first, minOf(o.endDate(zone), range.end).coerceAtLeast(first))
    }
    return placed.keepFairly(most, series = { (o, days) -> o.eventId to days.start }) { (_, days) ->
        val covered = generateSequence(days.start) { it.plusDays(1) }.takeWhile { !it.isAfter(days.end) }.toList()
        val fits = covered.all { (perDay[it] ?: 0) < MaxDayEvents }
        if (fits) covered.forEach { perDay[it] = (perDay[it] ?: 0) + 1 }
        fits
    }.map { it.first }
}

/**
 * The timed events of [day] placed on the grid, side by side where they overlap. An event shorter than
 * [minimumMinutes] is laid out as if it lasted that long, so its block never covers another one.
 */
fun List<Occurrence>.blocksOn(day: LocalDate, zone: ZoneId, minimumMinutes: Int = 0): List<Block> {
    val dayStart = day.atStartOfDay(zone).toInstant()
    val dayEnd = day.plusDays(1).atStartOfDay(zone).toInstant()
    val whole = allDayOn(day, zone).map { it.id }.toSet()
    fun clock(i: Instant): Int = i.atZone(zone).let { it.hour * 60 + it.minute }
    data class Placed(val block: Block, val layoutEnd: Int)
    val placed = mapNotNull { o ->
        if (o.allDay || o.id in whole || !o.covers(day, zone)) return@mapNotNull null
        val s = Instant.parse(o.start)
        val e = Instant.parse(o.end)
        val start = if (!s.isAfter(dayStart)) 0 else minOf(clock(s), 1439)
        val end = if (!e.isBefore(dayEnd)) 1440 else maxOf(clock(e), start)
        Placed(Block(o, start, end), minOf(maxOf(end, start + minimumMinutes), 1440))
    }.sortedWith(compareBy<Placed>({ it.block.startMinute }, { -it.layoutEnd }, { it.block.event.id }))
    // Groups of events that overlap one another; in each, an event takes the first column free at its start, and
    // every event of the group shares the group's number of columns.
    val result = mutableListOf<Block>()
    val group = mutableListOf<Block>()
    val columnEnds = mutableListOf<Int>()
    var groupEnd = 0
    fun close() {
        group.forEach { result += it.copy(columns = maxOf(columnEnds.size, 1)) }
        group.clear()
        columnEnds.clear()
    }
    for (item in placed) {
        if (group.isNotEmpty() && item.block.startMinute >= groupEnd) close()
        // A zero-length event holds its minute, so another one at the same time goes beside it.
        val end = maxOf(item.layoutEnd, item.block.startMinute + 1)
        val free = columnEnds.indexOfFirst { it <= item.block.startMinute }
        val column = if (free >= 0) {
            columnEnds[free] = end
            free
        } else {
            columnEnds += end
            columnEnds.size - 1
        }
        groupEnd = if (group.isEmpty()) end else maxOf(groupEnd, end)
        group += item.block.copy(column = column)
    }
    close()
    return result
}

/** The month a week of the month scroll belongs to: the one that holds its Thursday, as ISO weeks do. */
fun monthOfWeek(monday: LocalDate): LocalDate = monday.plusDays(3).withDayOfMonth(1)

/** The Monday of the first week of [month]'s month: the first one whose Thursday is in it. */
fun firstWeekOf(month: LocalDate): LocalDate {
    val start = month.withDayOfMonth(1)
    val monday = start.weekStart()
    return if (monday.plusDays(3).month != start.month) monday.plusWeeks(1) else monday
}

/** What a step of the pinch changes. */
data class ZoomStep(val view: AgendaView, val selected: LocalDate, val visibleMonth: LocalDate, val visibleYear: Int)

/**
 * One step along Année, Mois, 3 jours, Jour: [out] towards the year, else towards the day, on [target] (the day or
 * the month under the fingers) when there is one. Null at either end of the chain, and in the list.
 */
fun AgendaUiState.zoomStep(out: Boolean, target: LocalDate? = null): ZoomStep? {
    val keep = ZoomStep(view, selected, visibleMonth, visibleYear)
    return if (out) {
        when (view) {
            AgendaView.Day -> keep.copy(view = AgendaView.ThreeDays)
            AgendaView.ThreeDays -> keep.copy(view = AgendaView.Month, visibleMonth = selected.withDayOfMonth(1))
            AgendaView.Month -> keep.copy(view = AgendaView.Year, visibleYear = visibleMonth.year)
            AgendaView.Year, AgendaView.List -> null
        }
    } else {
        when (view) {
            AgendaView.Year -> monthStep(target?.withDayOfMonth(1) ?: defaultMonth(visibleYear))
            AgendaView.Month -> keep.copy(view = AgendaView.ThreeDays, selected = target ?: defaultDay(visibleMonth))
            AgendaView.ThreeDays -> keep.copy(view = AgendaView.Day, selected = target ?: selected)
            AgendaView.Day, AgendaView.List -> null
        }
    }
}

/** The month view on [month]: today when it is this month, its first day otherwise. */
fun AgendaUiState.monthStep(month: LocalDate): ZoomStep {
    val first = month.withDayOfMonth(1)
    val day = if (first.year == today.year && first.month == today.month) today else first
    return ZoomStep(AgendaView.Month, day, first, first.year)
}

/** The month a pinch between the months of [year] opens: this one in this year, January otherwise. */
private fun AgendaUiState.defaultMonth(year: Int): LocalDate = if (year == today.year) today.withDayOfMonth(1) else LocalDate.of(year, 1, 1)

/** The chosen day when it is in [month], else today when it is, else the month's first day. */
private fun AgendaUiState.defaultDay(month: LocalDate): LocalDate = when {
    selected.year == month.year && selected.month == month.month -> selected
    today.year == month.year && today.month == month.month -> today
    else -> month
}

private val invitationDay get() = dateFormat("EEEE d MMMM")

/** "Jeudi 10 décembre · 14:00 – 15:00", or "· Toute la journée" ([allDay]) for an invitation. */
fun PendingInvitation.whenLabel(zone: ZoneId, allDayLabel: String, h24: Boolean = true): String {
    if (allDay) return "${invitationDay.format(LocalDate.parse(start.take(10))).capitalized()} · $allDayLabel"
    val s: ZonedDateTime = Instant.parse(start).atZone(zone)
    val e: ZonedDateTime = Instant.parse(end).atZone(zone)
    val day = invitationDay.format(s.toLocalDate()).capitalized()
    return if (s.toLocalDate() == e.toLocalDate()) {
        "$day · ${formatTime(s.toLocalTime(), h24)} – ${formatTime(e.toLocalTime(), h24)}"
    } else {
        "$day ${formatTime(s.toLocalTime(), h24)} – ${shortDate(e.toLocalDate())} ${formatTime(e.toLocalTime(), h24)}"
    }
}

/** How long "Plus tard" puts an invitation off the bell. */
const val LaterMillis = 24L * 60 * 60 * 1000
