package io.selfhostr.plimail.feature.maillist

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

/** When a row was received, as the list says it (iOS `Date.listLabel`): `10:42`, `Hier`, `Lun.`, `12 nov.`. */
sealed interface ListTime {
    /** "10:42": the 24-hour clock; the row writes it in the user's clock. */
    data class Clock(val text: String) : ListTime
    data object Yesterday : ListTime
    data class Day(val text: String) : ListTime
    data object Unknown : ListTime
}

private val french = Locale.FRENCH
private val clock = DateTimeFormatter.ofPattern("HH:mm", french)
private val dayMonth = DateTimeFormatter.ofPattern("d MMM", french)

fun parseDate(iso: String?, zone: ZoneId): ZonedDateTime? =
    iso?.let { runCatching { Instant.parse(it).atZone(zone) }.getOrNull() }

/** Today the hour; yesterday « Hier »; the last week the day; before that the day and month, as on iOS. */
fun listTime(date: ZonedDateTime?, today: LocalDate): ListTime {
    if (date == null) return ListTime.Unknown
    val day = date.toLocalDate()
    return when {
        day == today || day.isAfter(today) -> ListTime.Clock(date.format(clock))
        day == today.minusDays(1) -> ListTime.Yesterday
        day.isAfter(today.minusDays(7)) ->
            ListTime.Day(day.dayOfWeek.getDisplayName(TextStyle.SHORT, french).replaceFirstChar { it.titlecase(french) })
        else -> ListTime.Day(date.format(dayMonth))
    }
}
