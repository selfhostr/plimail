package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.Occurrence
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

// The events of the agenda the phone holds, day by day, as on the iOS app (PlimailKit AgendaMemory): what was read once
// stays, and each answer is merged into the rest instead of taking its place.

/** What [AgendaMemory] holds at one moment, for the views. */
data class AgendaPicture(
    val events: List<Occurrence> = emptyList(),
    /** The same, filed by day in the order a day shows them. */
    val days: Map<LocalDate, List<Occurrence>> = emptyMap(),
    /** The days read, in runs that do not touch. */
    val known: List<DayRange> = emptyList(),
    /** When each day was read; absent: not read, or something changed since. */
    val readAt: Map<LocalDate, Long> = emptyMap(),
) {
    /** The days read around [day] without a gap. */
    fun around(day: LocalDate): DayRange? = known.firstOrNull { DayRange(day, day) in it }

    /** Every day of [range] was read at [since] or later, and nothing changed since. */
    fun isFresh(range: DayRange, since: Long): Boolean = range.days().all { (readAt[it] ?: Long.MIN_VALUE) >= since }

    /** With a change shown before the server has it. */
    fun map(change: (List<Occurrence>) -> List<Occurrence>): AgendaPicture = copy(events = change(events), days = days.mapValues { change(it.value) })
}

internal fun DayRange.days(): Sequence<LocalDate> = generateSequence(start) { it.plusDays(1) }.takeWhile { !it.isAfter(end) }

private fun DayRange.touches(other: DayRange) = !start.isAfter(other.end) && !end.isBefore(other.start)

/**
 * Requests are numbered as they leave: an answer never undoes what a later one, or a change made on the phone meanwhile,
 * already said. Not safe across threads: its owner takes turns.
 */
class AgendaMemory(
    private val zone: ZoneId,
    /** Days kept: the farthest from the one on screen go first. */
    private val mostDays: Int = 6 * 366,
    /** Occurrences kept. Past it only what is around the screen stays, and nothing is read ahead any more. */
    private val mostEvents: Int = 12_000,
) {
    private class Reading(val request: Int, val at: Long, val outdated: Boolean = false)

    private class Known(val event: Occurrence, val days: DayRange, val request: Int)

    private val readings = HashMap<LocalDate, Reading>()
    private val known = LinkedHashMap<String, Known>()
    private var requests = 0

    /** The answers of requests up to this one are of no use: the server changed after they left. */
    private var oldest = 0

    /** Too many events to hold months of them: only what is on screen is read. */
    var crowded = false
        private set

    fun readNoMoreAhead() {
        crowded = true
    }

    /** The number of a request about to leave. */
    fun ask(): Int = ++requests

    /** Merges the answer of [request] for [range], seen from [focus]. False when it came too late to be of use. */
    fun merge(events: List<Occurrence>, range: DayRange, request: Int, focus: LocalDate, at: Long): Boolean {
        if (request <= oldest) return false
        val later = readings.filterValues { it.request > request }.keys
        // A later answer covers one of its days: it said whether the event is still there.
        fun DayRange.saidLater() = later.isNotEmpty() && later.any { !it.isBefore(start) && !it.isAfter(end) }
        val answered = LinkedHashMap<String, Known>()
        for (event in events) {
            if ((known[event.id]?.request ?: 0) > request) continue
            val days = DayRange(event.startDate(zone), event.endDate(zone))
            if (days.touches(range) && !days.saidLater()) answered[event.id] = Known(event, days, request)
        }
        known.values.removeAll { it.request < request && it.event.id !in answered && it.days.touches(range) && !it.days.saidLater() }
        known += answered
        range.days().filter { it !in later }.forEach { readings[it] = Reading(request, at) }
        forget(focus)
        return true
    }

    /** What the phone kept of [range], before anything was read: older than any answer, and all of it to be read again. */
    fun restore(events: List<Occurrence>, range: DayRange) {
        if (readings.isNotEmpty()) return
        for (event in events) known[event.id] = Known(event, DayRange(event.startDate(zone), event.endDate(zone)), request = 0)
        range.days().forEach { readings[it] = Reading(request = 0, at = 0, outdated = true) }
    }

    /** A change the server took: the events as [change] leaves them, until they are read again. */
    fun change(change: (List<Occurrence>) -> List<Occurrence>) {
        val request = ask()
        val after = change(known.values.map { it.event }).associateBy { it.id }
        known.keys.retainAll(after.keys)
        for ((id, event) in after) {
            if (known[id]?.event == event) continue
            known[id] = Known(event, DayRange(event.startDate(zone), event.endDate(zone)), request)
        }
    }

    /** What is known stays, and is to be read again: something changed on the server. */
    fun expire() {
        oldest = requests
        readings.replaceAll { _, r -> Reading(r.request, r.at, outdated = true) }
    }

    /**
     * What to read ahead of the scroll: the days past the edge of what is known around [focus], a year of them, once that
     * edge is within [MarginMonths]; the nearest first. Then the nearest ones out of date. Nothing where [focus] is not known
     * itself, which another request is bringing, unless [evenAlone].
     */
    fun ahead(focus: LocalDate, evenAlone: Boolean = false): DayRange? {
        if (crowded) return null
        val run = runs().firstOrNull { DayRange(focus, focus) in it }
            ?: return if (evenAlone) reach(focus, -1) { it !in readings } else null
        val before = ChronoUnit.DAYS.between(run.start, focus)
        val after = ChronoUnit.DAYS.between(focus, run.end)
        val nearBefore = run.start.isAfter(focus.minusMonths(MarginMonths))
        val nearAfter = run.end.isBefore(focus.plusMonths(MarginMonths))
        if (nearBefore && (before <= after || !nearAfter)) return reach(run.start.minusDays(1), -1) { it !in readings }
        if (nearAfter) return reach(run.end.plusDays(1), 1) { it !in readings }
        val nearest = readings.filterValues { it.outdated }.keys.minByOrNull { Math.abs(ChronoUnit.DAYS.between(focus, it)) } ?: return null
        return reach(nearest, if (nearest.isAfter(focus)) 1 else -1) { readings[it]?.outdated == true }
    }

    fun picture(): AgendaPicture {
        val runs = runs()
        val events = known.values.map { it.event }
        val filed = if (runs.isEmpty()) emptyMap() else events.byDay(runs.first().start, runs.last().end, zone)
        return AgendaPicture(events, filed, runs, readings.filterValues { !it.outdated }.mapValues { it.value.at })
    }

    /** From [first] on, away from the screen, a year at most (the server takes 400 days). */
    private fun reach(first: LocalDate, way: Long, wanted: (LocalDate) -> Boolean): DayRange {
        var last = first
        while (ChronoUnit.DAYS.between(first, last).let(Math::abs) < 365 && wanted(last.plusDays(way))) last = last.plusDays(way)
        return if (way < 0) DayRange(last, first) else DayRange(first, last)
    }

    private fun runs(): List<DayRange> {
        val runs = mutableListOf<DayRange>()
        for (day in readings.keys.sorted()) {
            val open = runs.lastOrNull()
            if (open != null && open.end.plusDays(1) == day) runs[runs.size - 1] = open.copy(end = day) else runs += DayRange(day, day)
        }
        return runs
    }

    private fun forget(focus: LocalDate) {
        if (readings.size > mostDays) keep(mostDays, focus)
        while (known.size > mostEvents && readings.size > ScreenDays) {
            crowded = true
            keep(maxOf(readings.size / 2, ScreenDays), focus)
        }
    }

    private fun keep(count: Int, focus: LocalDate) {
        readings.keys.retainAll(readings.keys.sortedBy { Math.abs(ChronoUnit.DAYS.between(focus, it)) }.take(count).toSet())
        val runs = runs()
        known.values.removeAll { k -> runs.none { k.days.touches(it) } }
    }

    companion object {
        /** How near the edge of what is known may come to the screen before more is asked for. */
        const val MarginMonths = 9L

        /** Around the screen, what always stays: more than the six weeks of a month before and after the first of it. */
        private const val ScreenDays = 100
    }
}
