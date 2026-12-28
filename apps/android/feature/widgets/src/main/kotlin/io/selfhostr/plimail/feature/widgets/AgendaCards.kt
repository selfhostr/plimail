package io.selfhostr.plimail.feature.widgets

import kotlinx.serialization.Serializable
import java.text.Normalizer
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor

// What the "Aujourd'hui" and "Semaine" widgets draw, as on iOS (WidgetAgendaCards.swift): which calendars a
// widget shows (its configuration), one card per event even when two calendars hold the same one, and where each
// event's bar goes in the seven columns of the week.

/** The calendars a widget shows, as its configuration chose them. */
@Serializable
data class AgendaFilter(
    /** Null: every account ("Tous"). Otherwise the accounts chosen ("Certains"). */
    val accountIds: Set<String>? = null,
    /** Null or empty: every calendar of those accounts and every shared one. Otherwise only the ticked ones. */
    val calendarIds: Set<String>? = null,
) {
    val isEverything: Boolean get() = accountIds == null && calendarIds.isNullOrEmpty()

    /** Whether an event of [calendarId] is shown. A shared calendar is outside the accounts: only the ticks choose it. */
    fun includes(calendarId: String?, calendars: List<WidgetCalendar>): Boolean {
        if (isEverything) return true
        val id = calendarId?.lowercase() ?: return false
        val ticked = calendarIds?.map { it.lowercase() }?.toSet()
        if (!ticked.isNullOrEmpty() && id !in ticked) return false
        val accounts = accountIds?.map { it.lowercase() }?.toSet() ?: return true
        val calendar = calendars.firstOrNull { it.id.lowercase() == id } ?: return false
        if (calendar.shared) return true
        return calendar.accountId?.lowercase()?.let { it in accounts } ?: false
    }

    companion object {
        val Everything = AgendaFilter()
    }
}

/** One card: an event, once, with the colours of every calendar that holds it. */
data class AgendaItem(
    /** The first copy met, by start. */
    val event: WidgetEvent,
    /** The calendars' `#rrggbb`, distinct, two at most: two split the card diagonally. */
    val colors: List<String>,
    /** The calendars that hold it, in the order met. */
    val calendarIds: List<String>,
) {
    val id: String get() = event.id

    companion object {
        /**
         * The same event in two calendars (one copied or invited into both): the same title, start, end and all-day
         * flag. The API gives no iCalendar UID. Two events of the same calendar are two events, however alike.
         */
        fun isSameEvent(a: WidgetEvent, b: WidgetEvent): Boolean {
            val x = a.calendarId?.lowercase()
            val y = b.calendarId?.lowercase()
            if (x != null && x == y) return false
            return a.start == b.start && a.end == b.end && a.allDay == b.allDay && normalizedTitle(a.title) == normalizedTitle(b.title)
        }

        /** Case, accents and spaces aside: "Point  hébdo " is "point hebdo". */
        fun normalizedTitle(title: String): String =
            Normalizer.normalize(title, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase(Locale.ROOT)
                .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")

        /** The events as cards, in their order: a duplicate of an earlier event joins its card. */
        fun merging(events: List<WidgetEvent>): List<AgendaItem> {
            val items = mutableListOf<AgendaItem>()
            for (event in events) {
                val calendar = event.calendarId?.lowercase()
                // A card that already has this event's calendar is another event of it.
                val index = items.indexOfFirst { item ->
                    !(calendar != null && item.calendarIds.any { it.lowercase() == calendar }) && isSameEvent(item.event, event)
                }
                if (index >= 0) {
                    val item = items[index]
                    val color = event.color
                    items[index] = item.copy(
                        calendarIds = item.calendarIds + listOfNotNull(event.calendarId),
                        colors = if (color != null && item.colors.size < 2 && item.colors.none { it.equals(color, ignoreCase = true) }) {
                            item.colors + color
                        } else {
                            item.colors
                        },
                    )
                } else {
                    items += AgendaItem(event, listOfNotNull(event.color), listOfNotNull(event.calendarId))
                }
            }
            return items
        }
    }
}

/** The coming events of the calendars [filter] shows, one card per event, by start. */
fun AgendaSnapshot.agendaItems(now: Long, filter: AgendaFilter = AgendaFilter.Everything, limit: Int): List<AgendaItem> {
    val known = calendars ?: emptyList()
    val shown = upcoming(now, AgendaSnapshot.EVENT_LIMIT).filter { filter.includes(it.calendarId, known) }
    return AgendaItem.merging(shown).take(limit.coerceAtLeast(0))
}

// ---- Week -------------------------------------------------------------------------------------------------

/** An event's bar in a day's column. */
data class WeekBar(
    val item: AgendaItem,
    /** From the top of the column, as a fraction of its height: 0 is the first hour shown. */
    val top: Double,
    /** A fraction of the column's height, never under the minimum, so that a short event still shows. */
    val height: Double,
    /** Events at the same time share the column's width: this one's place, from the left, among [lanes]. */
    val lane: Int,
    val lanes: Int,
)

/** A day's column. */
data class WeekDay(
    /** Its midnight. */
    val day: ZonedDateTime,
    /** Its all-day events, over the column. */
    val allDay: List<AgendaItem>,
    /** Its timed events, by top. */
    val bars: List<WeekBar>,
    /** The timed events left out: more at the same time than the column has lanes. */
    val hidden: Int,
)

/** The seven columns of the "Semaine" widget, all over the same hours. */
data class WeekLayout(val firstHour: Int, val lastHour: Int, val days: List<WeekDay>) {
    companion object {
        /**
         * The days from [now]'s on, each a column. The hours are [hours], widened to the earliest start and the
         * latest end of the week. An event over midnight has a bar in each day; one that ends at midnight ends that
         * day. A bar is [minimumHeight] at least, pulled up when that would pass the bottom; bars that overlap share
         * the width, [maxLanes] of them at most, and the others are counted in `hidden`.
         */
        fun layout(
            items: List<AgendaItem>,
            now: Long,
            zone: ZoneId,
            days: Int = 7,
            hours: IntRange = 8..20,
            minimumHeight: Double = 0.08,
            maxLanes: Int = 3,
        ): WeekLayout {
            val first = Instant.ofEpochMilli(now).atZone(zone).toLocalDate().atStartOfDay(zone)
            val starts = (0 until days.coerceAtLeast(0)).map { first.plusDays(it.toLong()) }

            class Piece(val item: AgendaItem, val from: Double, val to: Double)

            val allDay = mutableListOf<List<AgendaItem>>()
            val pieces = mutableListOf<List<Piece>>()
            var earliest = hours.first.toDouble()
            var latest = hours.last.toDouble()
            for (dayStart in starts) {
                val dayStartMs = dayStart.toInstant().toEpochMilli()
                val dayEnd = dayStart.plusDays(1)
                val dayEndMs = dayEnd.toInstant().toEpochMilli()
                val whole = mutableListOf<AgendaItem>()
                val timed = mutableListOf<Piece>()
                for (item in items) {
                    val event = item.event
                    val instant = event.end <= event.start
                    if (event.start >= dayEndMs) continue
                    if (!(event.end > dayStartMs || (instant && event.start >= dayStartMs))) continue
                    if (event.allDay) {
                        whole += item
                        continue
                    }
                    val from = hourOf(maxOf(event.start, dayStartMs), dayStart, dayEndMs, zone)
                    val to = if (instant) from else hourOf(minOf(event.end, dayEndMs), dayStart, dayEndMs, zone)
                    timed += Piece(item, from, to)
                    earliest = minOf(earliest, floor(from))
                    latest = maxOf(latest, ceil(to))
                }
                allDay += whole
                pieces += timed
            }
            val top = earliest.coerceIn(0.0, 23.0).toInt()
            val bottom = minOf(24.0, maxOf(latest, (top + 1).toDouble())).toInt()
            val span = (bottom - top).toDouble()
            val lanesAllowed = maxLanes.coerceAtLeast(1)
            val shortest = minimumHeight.coerceIn(0.0, 1.0)

            val columns = starts.mapIndexed { index, dayStart ->
                val placed = pieces[index].map { piece ->
                    val height = maxOf((piece.to - piece.from) / span, shortest)
                    val start = ((piece.from - top) / span).coerceAtMost(1 - height).coerceAtLeast(0.0)
                    Triple(piece, start, height)
                }.sortedWith(compareBy<Triple<Piece, Double, Double>> { it.second }.thenByDescending { it.third })

                val bars = mutableListOf<WeekBar>()
                var hidden = 0
                // Overlapping bars make a cluster; each takes the first lane free at its top.
                val cluster = mutableListOf<WeekBar>()
                val laneEnds = mutableListOf<Double>()
                var clusterEnd = -1.0
                fun close() {
                    val count = minOf(laneEnds.size, lanesAllowed)
                    bars += cluster.map { it.copy(lanes = count) }
                    cluster.clear()
                    laneEnds.clear()
                }
                for ((piece, start, height) in placed) {
                    if (start >= clusterEnd - 1e-9) close()
                    val free = laneEnds.indexOfFirst { it <= start + 1e-9 }
                    val lane = if (free >= 0) free else laneEnds.size
                    if (lane == laneEnds.size) laneEnds += start + height else laneEnds[lane] = start + height
                    clusterEnd = maxOf(clusterEnd, start + height)
                    if (lane >= lanesAllowed) {
                        hidden += 1
                    } else {
                        cluster += WeekBar(piece.item, start, height, lane, 1)
                    }
                }
                close()
                WeekDay(dayStart, allDay[index], bars, hidden)
            }
            return WeekLayout(top, bottom, columns)
        }

        /** The hour of [ms] in its day, with its minutes: 24 at the day's end. */
        private fun hourOf(ms: Long, dayStart: ZonedDateTime, dayEndMs: Long, zone: ZoneId): Double {
            if (ms >= dayEndMs) return 24.0
            val t = Instant.ofEpochMilli(ms).atZone(zone)
            // A day of a clock change: counted from midnight, as the wall clock reads it.
            if (t.toLocalDate() != dayStart.toLocalDate()) return 0.0
            return t.hour + t.minute / 60.0 + t.second / 3600.0
        }
    }
}
