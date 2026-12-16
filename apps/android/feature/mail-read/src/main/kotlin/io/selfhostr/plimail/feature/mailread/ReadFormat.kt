package io.selfhostr.plimail.feature.mailread

import androidx.compose.runtime.staticCompositionLocalOf
import io.selfhostr.plimail.core.ui.clockText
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

/** [h24]: the user's clock (Réglages > Apparence > Format de l'heure), "10:42" or "10:42 AM". */
internal fun whenOf(instant: Instant, clock: Clock, h24: Boolean = true): When {
    val now = ZonedDateTime.now(clock)
    val at = instant.atZone(clock.zone)
    val day = when (at.toLocalDate()) {
        now.toLocalDate() -> Day.Today
        now.toLocalDate().minusDays(1) -> Day.Yesterday
        else -> Day.Other
    }
    val date = if (at.year == now.year) sameYear.format(at) else otherYear.format(at)
    return When(day, if (h24) time.format(at) else clockText(at.toLocalTime(), false), date)
}

/** The day of the reader's line (iOS `readLabel`): an older day always carries its year ("3 déc. 2026"). */
internal fun readWhen(instant: Instant, clock: Clock, h24: Boolean = true): When {
    val w = whenOf(instant, clock, h24)
    return if (w.day == Day.Other) w.copy(date = otherYear.format(instant.atZone(clock.zone))) else w
}

/**
 * "À Perso, Luc Favre" of the reader's top line: the recipients and copies by name, the user's own address said as
 * the mailbox that received the mail (never "moi"), each name once. Null when there is no recipient.
 */
internal fun recipientNames(message: ReaderMessage): List<String> {
    val names = mutableListOf<String>()
    for (recipient in message.to + message.cc) {
        val own = recipient.email.equals(message.accountEmail, ignoreCase = true)
        val name = if (own) message.accountName.ifBlank { recipient.label } else recipient.label
        if (name !in names) names += name
    }
    return names
}

internal enum class SizeUnit { Bytes, Kilo, Mega }

/** The size of an attachment, French style: `184` ko, `1,2` Mo (the unit word is a string resource). */
internal fun sizeParts(bytes: Long): Pair<String, SizeUnit> = when {
    bytes < 1024 -> "$bytes" to SizeUnit.Bytes
    bytes < 1024 * 1024 -> "${(bytes + 512) / 1024}" to SizeUnit.Kilo
    else -> String.format(Locale.FRENCH, "%.1f", bytes / (1024.0 * 1024.0)) to SizeUnit.Mega
}
