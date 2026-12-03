package io.selfhostr.plimail.feature.mailread

import androidx.compose.runtime.staticCompositionLocalOf
import java.time.Clock
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The clock the dates are told against ("aujourd'hui"); fixed in screenshot tests. */
val LocalReadClock = staticCompositionLocalOf<Clock> { Clock.systemDefaultZone() }

internal enum class Day { Today, Yesterday, Other }

/** When a message is dated: the day kind, the time, and the day for older ones. */
internal data class When(val day: Day, val time: String, val date: String)

private val time = DateTimeFormatter.ofPattern("HH:mm", Locale.FRENCH)
private val sameYear = DateTimeFormatter.ofPattern("d MMM", Locale.FRENCH)
private val otherYear = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.FRENCH)
private val full = DateTimeFormatter.ofPattern("EEEE d MMMM yyyy, HH:mm", Locale.FRENCH)

internal fun whenOf(instant: Instant, clock: Clock): When {
    val now = ZonedDateTime.now(clock)
    val at = instant.atZone(clock.zone)
    val day = when (at.toLocalDate()) {
        now.toLocalDate() -> Day.Today
        now.toLocalDate().minusDays(1) -> Day.Yesterday
        else -> Day.Other
    }
    val date = if (at.year == now.year) sameYear.format(at) else otherYear.format(at)
    return When(day, time.format(at), date)
}

internal fun fullDate(instant: Instant, clock: Clock): String = full.format(instant.atZone(clock.zone))

internal enum class SizeUnit { Bytes, Kilo, Mega }

/** The size of an attachment, French style: `184` ko, `1,2` Mo (the unit word is a string resource). */
internal fun sizeParts(bytes: Long): Pair<String, SizeUnit> = when {
    bytes < 1024 -> "$bytes" to SizeUnit.Bytes
    bytes < 1024 * 1024 -> "${(bytes + 512) / 1024}" to SizeUnit.Kilo
    else -> String.format(Locale.FRENCH, "%.1f", bytes / (1024.0 * 1024.0)) to SizeUnit.Mega
}
