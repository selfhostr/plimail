package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.Occurrence
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** One bar of a week card: how many events the day has; [loaded] false past the loaded range (neither busy nor free). */
data class PlanningWeekDay(val date: LocalDate, val count: Int, val loaded: Boolean)

/** The rows of the planning view, in order. */
sealed interface PlanningBlock {
    val key: String

    /** A week's card: its seven days as bars of their load. */
    data class Week(val start: LocalDate, val days: List<PlanningWeekDay>) : PlanningBlock {
        override val key: String get() = "week-$start"

        /** The days from [first] on with nothing, among the loaded ones. */
        fun free(first: LocalDate): Int = days.count { it.loaded && !it.date.isBefore(first) && it.count == 0 }
    }

    /** A day with something (or today), its events as cards. */
    data class Day(val date: LocalDate, val events: List<Occurrence>) : PlanningBlock {
        override val key: String get() = "day-$date"
    }

    /** Empty days in a row, gathered in one line. */
    data class Free(val from: LocalDate, val to: LocalDate, val count: Int) : PlanningBlock {
        override val key: String get() = "day-$from"
    }
}

/** The blocks, the block each day of the weeks shown leads to (a tap on its bar scrolls there), and whether any event shows. */
data class Planning(val blocks: List<PlanningBlock>, val anchors: Map<LocalDate, String>, val hasEvents: Boolean)

/**
 * The planning view as on iOS (AgendaListView): from the week of [first] on, a card per week, then its days that have
 * something (and [today]), the empty ones gathered in one line. The days before [first] only show as bars; [horizon]
 * (exclusive) is where the loaded range stops.
 */
fun planning(events: List<Occurrence>, first: LocalDate, horizon: LocalDate, today: LocalDate, zone: ZoneId): Planning {
    val blocks = mutableListOf<PlanningBlock>()
    val anchors = mutableMapOf<LocalDate, String>()
    var any = false
    var weekStart = first.weekStart()
    while (weekStart.isBefore(horizon)) {
        val week = (0L until 7L).map { weekStart.plusDays(it) }
        val perDay = week.map { day ->
            day to if (day.isBefore(first) || !day.isBefore(horizon)) emptyList() else events.on(day, zone)
        }
        val card = PlanningBlock.Week(weekStart, perDay.map { (day, items) -> PlanningWeekDay(day, items.size, day.isBefore(horizon)) })
        blocks += card
        val run = mutableListOf<LocalDate>()
        fun flush() {
            if (run.isEmpty()) return
            val free = PlanningBlock.Free(run.first(), run.last(), run.size)
            blocks += free
            run.forEach { anchors[it] = free.key }
            run.clear()
        }
        for ((day, items) in perDay) {
            when {
                day.isBefore(first) -> anchors[day] = card.key
                !day.isBefore(horizon) -> Unit
                items.isEmpty() && day != today -> run += day
                else -> {
                    flush()
                    any = any || items.isNotEmpty()
                    val block = PlanningBlock.Day(day, items)
                    blocks += block
                    anchors[day] = block.key
                }
            }
        }
        flush()
        weekStart = weekStart.plusWeeks(1)
    }
    return Planning(blocks, anchors, any)
}

/** Where the "now" line goes among today's events: before the first timed one that starts later. */
fun nowSlot(events: List<Occurrence>, now: LocalDateTime, zone: ZoneId): Int =
    events.indexOfFirst { e -> e.startTime(zone)?.toLocalDateTime()?.isAfter(now) == true }.let { if (it < 0) events.size else it }

private val dayFormat = DateTimeFormatter.ofPattern("d", French)
private val dayMonthShortFormat = DateTimeFormatter.ofPattern("d MMM", French)
private val weekdayDayFormat = DateTimeFormatter.ofPattern("EEE d", French)
private val weekdayDayLongFormat = DateTimeFormatter.ofPattern("EEEE d", French)

/** "14 – 20 déc.", "28 déc. – 3 janv.", with the year when it is not the one of [today]. */
fun planningWeekTitle(start: LocalDate, today: LocalDate): String {
    val end = start.plusDays(6)
    val first = if (start.month == end.month && start.year == end.year) dayFormat.format(start) else dayMonthShortFormat.format(start)
    var last = dayMonthShortFormat.format(end)
    if (end.year != today.year) last += " ${end.year}"
    return "$first – $last"
}

/** "Mercredi 16". */
fun planningDayTitle(day: LocalDate): String = weekdayDayLongFormat.format(day).capitalized()

/** "sam. 19", or "sam. 19 – lun. 21". */
fun planningFreeRange(from: LocalDate, to: LocalDate): String =
    if (from == to) weekdayDayFormat.format(from) else "${weekdayDayFormat.format(from)} – ${weekdayDayFormat.format(to)}"

/** The start of the part of [this] on [day] ("09:00", or "00:00" for the days after the first), null when all day. */
fun Occurrence.planningStart(day: LocalDate, zone: ZoneId): String? {
    val s = startTime(zone) ?: return null
    val dayStart = day.atStartOfDay(zone)
    return formatTime((if (s.isBefore(dayStart)) dayStart else s).toLocalTime())
}

/** The end of the part of [this] on [day], when it ends after it starts ("24:00" is shown as "00:00"). */
fun Occurrence.planningEnd(day: LocalDate, zone: ZoneId): String? {
    val s = startTime(zone) ?: return null
    val e = endTime(zone) ?: return null
    val dayStart = day.atStartOfDay(zone)
    val dayEnd = day.plusDays(1).atStartOfDay(zone)
    if (!e.isAfter(if (s.isAfter(dayStart)) s else dayStart)) return null
    return formatTime((if (e.isBefore(dayEnd)) e else dayEnd).toLocalTime())
}

/** Covers the whole of [day] (an all-day event, or a timed one running from before to after it). */
fun Occurrence.wholeDay(day: LocalDate, zone: ZoneId): Boolean {
    if (allDay) return true
    val s = startTime(zone) ?: return true
    val e = endTime(zone) ?: return true
    return !s.isAfter(day.atStartOfDay(zone)) && !e.isBefore(day.plusDays(1).atStartOfDay(zone))
}
