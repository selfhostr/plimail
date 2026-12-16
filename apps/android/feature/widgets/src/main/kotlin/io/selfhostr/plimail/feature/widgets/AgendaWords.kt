package io.selfhostr.plimail.feature.widgets

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

/** The widgets' French words, as on iOS (WidgetViews.swift, `Words`). */
object AgendaWords {
    private val French: Locale = Locale.FRENCH
    private val time = DateTimeFormatter.ofPattern("HH:mm", French)
    private val shortWeekday = DateTimeFormatter.ofPattern("EEE", French)
    private val fullDate = DateTimeFormatter.ofPattern("EEEE d MMMM", French)

    fun String.capitalizedFirst(): String = replaceFirstChar { it.titlecase(French) }

    private fun at(ms: Long, zone: ZoneId): ZonedDateTime = Instant.ofEpochMilli(ms).atZone(zone)

    /** The day an event is listed under: today while it is under way. */
    fun shownDay(event: WidgetEvent, now: Long, zone: ZoneId): ZonedDateTime = at(maxOf(event.start, now), zone)

    fun isUnderWay(event: WidgetEvent, now: Long): Boolean = !event.allDay && event.start <= now

    /** An event's end, with its weekday when it ends another day than the one it is listed under ("sam. 18:00"). */
    private fun endLabel(event: WidgetEvent, now: Long, zone: ZoneId): String {
        val end = at(event.end, zone)
        val text = time.format(end)
        // An event that ends at midnight ends that day.
        val lastInstant = at(event.end - 1, zone)
        if (lastInstant.toLocalDate() == shownDay(event, now, zone).toLocalDate()) return text
        return "${shortWeekday.format(end)} $text"
    }

    /** "Toute la journée", "En cours · jusqu'à 10:30", "13:30 – 15:00". */
    fun span(event: WidgetEvent, now: Long, zone: ZoneId): String {
        if (event.allDay) return "Toute la journée"
        val end = endLabel(event, now, zone)
        if (isUnderWay(event, now)) return "En cours · jusqu'à $end"
        return "${time.format(at(event.start, zone))} – $end"
    }

    /** Under a card's title: its span, after its day when that is not today ("Demain · 09:00 – 10:00", "Lun. · Toute la journée"). */
    fun cardLine(event: WidgetEvent, now: Long, zone: ZoneId): String {
        val day = shownDay(event, now, zone).toLocalDate()
        val today = at(now, zone).toLocalDate()
        val text = span(event, now, zone)
        return when (day) {
            today -> text
            today.plusDays(1) -> "Demain · $text"
            else -> "${shortWeekday.format(day).capitalizedFirst()} · $text"
        }
    }

    fun title(event: WidgetEvent): String = event.title.ifBlank { "(sans titre)" }

    /** "Mercredi". */
    fun weekday(day: ZonedDateTime): String = day.dayOfWeek.getDisplayName(TextStyle.FULL_STANDALONE, French).capitalizedFirst()

    /** "décembre". */
    fun month(day: ZonedDateTime): String = day.month.getDisplayName(TextStyle.FULL_STANDALONE, French)

    /** "Mercredi 16 décembre", for TalkBack. */
    fun date(day: ZonedDateTime): String = fullDate.format(day).capitalizedFirst()

    /** "L M M J V S D": a weekday's letter over its column. */
    fun letter(day: ZonedDateTime): String = day.dayOfWeek.getDisplayName(TextStyle.NARROW_STANDALONE, French).uppercase(French)

    /** For TalkBack, a week's column: "Lundi 14 décembre, 3 événements". */
    fun column(day: WeekDay): String {
        val count = day.allDay.size + day.bars.size + day.hidden
        val events = when (count) {
            0 -> "aucun événement"
            1 -> "1 événement"
            else -> "$count événements"
        }
        return "${date(day.day)}, $events"
    }

    /** For TalkBack, a card: its title and its time. */
    fun card(item: AgendaItem, now: Long, zone: ZoneId): String = "${title(item.event)}, ${cardLine(item.event, now, zone)}"
}
