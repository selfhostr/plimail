package io.selfhostr.plimail.feature.widgets

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.SharedWithMe
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.keepFairly
import kotlinx.coroutines.CancellationException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Reads the agenda of the next seven days from the server for the widgets, as the iOS app's `widgetSnapshot`:
 * the events, and the calendars for the configuration (the accounts' own and the subscriptions, then the accepted
 * shares in their own section). What cannot be read keeps what [previous] had.
 */
class AgendaSnapshotReader(private val api: CalendarApi) {
    suspend fun read(now: Long, zone: ZoneId, previous: AgendaSnapshot?): AgendaSnapshot {
        val known = attempt { calendars() } ?: previous?.calendars
        val from = Instant.ofEpochMilli(now)
        val to = from.plusSeconds(AgendaSnapshot.DAYS * 86_400L)
        val events = attempt { api.calendarListEvents(from.toString(), to.toString(), zone.id).bodyOrThrow().events }
            ?.let { snapshotEvents(it, known.orEmpty(), now, zone) }
            ?: previous?.events
        return AgendaSnapshot(updatedAt = now, events = events, calendars = known)
    }

    /** The calendars for the configuration; throws when the server cannot be read. */
    suspend fun calendars(): List<WidgetCalendar> {
        val all = api.calendarListCalendars(all = "1").bodyOrThrow()
        val shared = attempt { api.calendarListSharedWithMe().bodyOrThrow().calendars }
        return widgetCalendars(all, shared)
    }

    private suspend fun <T> attempt(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    companion object {
        /**
         * The calendars the agenda shows: the visible ones of the accounts (not ignored), then the accepted shares.
         * The list of calendars also holds the accepted shares (under the owner); those come from the shares, which
         * know the owner. [shared] null (not readable): every calendar is taken as the user's own.
         */
        fun widgetCalendars(calendars: List<Calendar>, shared: List<SharedWithMe>?): List<WidgetCalendar> {
            val accepted = shared.orEmpty().filter { it.status == SharedWithMe.Status.ACTIVE }
            val sharedIds = shared.orEmpty().map { it.calendarId }.toSet()
            val mine = calendars.filter { !it.ignored && it.visible && it.id !in sharedIds }.map {
                WidgetCalendar(
                    id = it.id,
                    name = it.displayName?.takeIf(String::isNotBlank) ?: it.serverName.takeIf(String::isNotBlank) ?: it.name,
                    color = it.color,
                    accountId = it.accountId,
                    accountName = it.accountName,
                )
            }
            val others = accepted.map {
                WidgetCalendar(
                    id = it.calendarId,
                    name = it.name,
                    color = it.color,
                    shared = true,
                    owner = it.ownerName?.takeIf(String::isNotBlank) ?: it.ownerEmail,
                )
            }
            return mine + others
        }

        /**
         * The occurrences not over at [now], by start, [AgendaSnapshot.EVENT_LIMIT] at most, with their own colour
         * when they have one (`#rrggbb`), else their calendar's.
         */
        fun snapshotEvents(occurrences: List<Occurrence>, calendars: List<WidgetCalendar>, now: Long, zone: ZoneId): List<WidgetEvent> {
            val colors = calendars.associate { it.id to it.color }
            // Of thousands of events, the first of each one: an event every minute does not hide the others.
            val coming = occurrences.filter { it.status != "CANCELLED" }
                .mapNotNull { o -> o.span(zone)?.let { o to it } }
                .filter { (_, span) -> span.second > now || (span.second <= span.first && span.first >= now) }
                .sortedBy { (_, span) -> span.first }
                .keepFairly(AgendaSnapshot.EVENT_LIMIT, series = { (o, _) -> o.eventId })
            return coming.map { (o, span) ->
                val (start, end) = span
                WidgetEvent(
                    id = o.id,
                    title = o.summary,
                    location = o.location,
                    start = start,
                    end = end,
                    allDay = o.allDay,
                    color = o.color?.trim()?.takeIf { OwnColor.matches(it) } ?: colors[o.calendarId],
                    calendarId = o.calendarId,
                )
            }
                .let { AgendaSnapshot(now, it, null).upcoming(now, AgendaSnapshot.EVENT_LIMIT) }
        }

        private val OwnColor = Regex("#[0-9a-fA-F]{6}")

        /** Start and end in epoch milliseconds: an all-day event from its first midnight in [zone]. */
        private fun Occurrence.span(zone: ZoneId): Pair<Long, Long>? = runCatching {
            if (allDay) {
                val first = LocalDate.parse(start.take(10))
                val last = LocalDate.parse(end.take(10)).coerceAtLeast(first.plusDays(1))
                first.atStartOfDay(zone).toInstant().toEpochMilli() to last.atStartOfDay(zone).toInstant().toEpochMilli()
            } else {
                Instant.parse(start).toEpochMilli() to Instant.parse(end).toEpochMilli()
            }
        }.getOrNull()
    }
}
