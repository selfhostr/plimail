package io.selfhostr.plimail.feature.maillist

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

/** When a row was received, as the list says it (Inbox.dc.html): `10:42`, `Hier`, `Lun.`, `12 nov.`. */
sealed interface ListTime {
    data class Clock(val text: String) : ListTime
    data object Yesterday : ListTime
    data class Day(val text: String) : ListTime
    data object Unknown : ListTime
}

private val french = Locale.FRENCH
private val clock = DateTimeFormatter.ofPattern("HH:mm", french)
private val dayMonth = DateTimeFormatter.ofPattern("d MMM", french)
private val dayMonthYear = DateTimeFormatter.ofPattern("d MMM yyyy", french)

fun parseDate(iso: String?, zone: ZoneId): ZonedDateTime? =
    iso?.let { runCatching { Instant.parse(it).atZone(zone) }.getOrNull() }

/** Today the hour; yesterday « Hier »; the last week the day; this year day and month; else with the year. */
fun listTime(date: ZonedDateTime?, today: LocalDate): ListTime {
    if (date == null) return ListTime.Unknown
    val day = date.toLocalDate()
    return when {
        day == today || day.isAfter(today) -> ListTime.Clock(date.format(clock))
        day == today.minusDays(1) -> ListTime.Yesterday
        day.isAfter(today.minusDays(7)) ->
            ListTime.Day(day.dayOfWeek.getDisplayName(TextStyle.SHORT, french).replaceFirstChar { it.titlecase(french) })
        day.year == today.year -> ListTime.Day(date.format(dayMonth))
        else -> ListTime.Day(date.format(dayMonthYear))
    }
}
