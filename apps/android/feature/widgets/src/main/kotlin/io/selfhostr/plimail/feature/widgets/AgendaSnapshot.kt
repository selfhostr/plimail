package io.selfhostr.plimail.feature.widgets

import kotlinx.serialization.Serializable

/**
 * What the agenda widgets draw, written by [AgendaWidgetWorker] from the server and read by the widgets: no
 * network and no credential in a widget. The same data as the iOS `WidgetSnapshot`'s agenda part.
 */
@Serializable
data class AgendaSnapshot(
    /** When the server was read, in epoch milliseconds. */
    val updatedAt: Long,
    /** The coming events, by start; null while the agenda could not be read. */
    val events: List<WidgetEvent>?,
    /** The calendars the agenda shows, which the configuration offers; null while they could not be read. */
    val calendars: List<WidgetCalendar>?,
) {
    /** The events not over at [now], by start (an all-day one before a timed one at the same instant), [limit] at most. */
    fun upcoming(now: Long, limit: Int): List<WidgetEvent> = (events ?: emptyList())
        .filter { it.end > now || (it.end <= it.start && it.start >= now) }
        .sortedWith(compareBy<WidgetEvent> { it.start }.thenBy { if (it.allDay) 0 else 1 })
        .take(limit.coerceAtLeast(0))

    companion object {
        /** The events kept, by start: enough for the "Semaine" widget's seven days. */
        const val EVENT_LIMIT = 60

        /** The days read ahead. */
        const val DAYS = 7
    }
}

/** An event, in epoch milliseconds; an all-day one from its first midnight to the midnight after its last day. */
@Serializable
data class WidgetEvent(
    val id: String,
    val title: String,
    val location: String? = null,
    val start: Long,
    val end: Long,
    val allDay: Boolean,
    /** The event's own `#rrggbb`, else its calendar's. */
    val color: String? = null,
    /** The calendar it is in. */
    val calendarId: String? = null,
)

/** A calendar the agenda widgets can show, for their configuration. */
@Serializable
data class WidgetCalendar(
    val id: String,
    val name: String,
    /** `#rrggbb`. */
    val color: String? = null,
    /** The CalDAV account it belongs to; null for a calendar someone shares with the user. */
    val accountId: String? = null,
    val accountName: String? = null,
    /** Someone else's calendar, shared with the user: its own section, outside the accounts. */
    val shared: Boolean = false,
    /** Who shares it. */
    val owner: String? = null,
)
