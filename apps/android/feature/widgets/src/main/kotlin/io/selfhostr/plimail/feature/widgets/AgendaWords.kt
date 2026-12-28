package io.selfhostr.plimail.feature.widgets

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.appLocale
import android.content.res.Resources
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.TextStyle

/** The widgets' words, as on iOS (WidgetViews.swift, `Words`), in the app's language. */
class AgendaWords(private val res: Resources) {
    private val locale = appLocale()
    private val time = dateFormat("HH:mm", locale)
    private val shortWeekday = dateFormat("EEE", locale)
    private val fullDate = dateFormat("EEEE d MMMM", locale)

    fun String.capitalizedFirst(): String = replaceFirstChar { it.titlecase(locale) }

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
        if (event.allDay) return res.getString(R.string.widget_all_day)
        val end = endLabel(event, now, zone)
        if (isUnderWay(event, now)) return res.getString(R.string.widget_under_way, end)
        return "${time.format(at(event.start, zone))} – $end"
    }

    /** Under a card's title: its span, after its day when that is not today ("Demain · 09:00 – 10:00", "Lun. · Toute la journée"). */
    fun cardLine(event: WidgetEvent, now: Long, zone: ZoneId): String {
        val day = shownDay(event, now, zone).toLocalDate()
        val today = at(now, zone).toLocalDate()
        val text = span(event, now, zone)
        return when (day) {
            today -> text
            today.plusDays(1) -> res.getString(R.string.widget_tomorrow, text)
            else -> "${shortWeekday.format(day).capitalizedFirst()} · $text"
        }
    }

    fun title(event: WidgetEvent): String = event.title.ifBlank { res.getString(R.string.widget_untitled) }

    /** "Mercredi". */
    fun weekday(day: ZonedDateTime): String = day.dayOfWeek.getDisplayName(TextStyle.FULL_STANDALONE, locale).capitalizedFirst()

    /** "décembre". */
    fun month(day: ZonedDateTime): String = day.month.getDisplayName(TextStyle.FULL_STANDALONE, locale)

    /** "Mercredi 16 décembre", for TalkBack. */
    fun date(day: ZonedDateTime): String = fullDate.format(day).capitalizedFirst()

    /** "L M M J V S D": a weekday's letter over its column. */
    fun letter(day: ZonedDateTime): String = day.dayOfWeek.getDisplayName(TextStyle.NARROW_STANDALONE, locale).uppercase(locale)

    /** For TalkBack, a week's column: "Lundi 14 décembre, 3 événements". */
    fun column(day: WeekDay): String {
        val count = day.allDay.size + day.bars.size + day.hidden
        return if (count == 0) res.getString(R.string.widget_column_none, date(day.day))
        else res.getQuantityString(R.plurals.widget_column_events, count, date(day.day), count)
    }

    /** For TalkBack, a card: its title and its time. */
    fun card(item: AgendaItem, now: Long, zone: ZoneId): String = "${title(item.event)}, ${cardLine(item.event, now, zone)}"
}
