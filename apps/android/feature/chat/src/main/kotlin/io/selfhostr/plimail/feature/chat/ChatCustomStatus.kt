package io.selfhostr.plimail.feature.chat

import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

/** Longest status text and job title the server takes (graphemes, after trimming). */
internal const val STATUS_TEXT_MAX = 100
internal const val JOB_TITLE_MAX = 60

/**
 * The status once its end is past: the server stops sending an expired one but no event says when, so a screen that
 * stays open hides it itself. An end that cannot be read keeps the status shown.
 */
internal fun ChatCustomStatus?.activeAt(now: Instant): ChatCustomStatus? {
    if (this == null) return null
    val end = expiresAt?.let(::parseInstant)
    return if (end != null && !end.isAfter(now)) null else this
}

/** « 🌴 En vacances »: the emoji and the text on one line (either may be missing). */
internal fun ChatCustomStatus.line(): String = listOfNotNull(emoji?.takeIf { it.isNotBlank() }, text.takeIf { it.isNotBlank() }).joinToString(" ")

/** The job title as shown, null when blank. */
internal fun String?.cleanJob(): String? = this?.trim()?.takeIf { it.isNotEmpty() }

/** What a person's line under their name says: the job title, then the status that has not ended. */
internal fun ChatMember.subtitle(now: Instant): String? =
    listOfNotNull(jobTitle.cleanJob(), customStatus.activeAt(now)?.line()?.takeIf { it.isNotEmpty() }).joinToString(" · ").ifEmpty { null }

/** When a status ends: the choices of the editor. */
enum class StatusExpiry { Never, OneHour, Today, ThisWeek, Date }

/**
 * The instant a [choice] ends the status, as the ISO 8601 the server takes. « Aujourd’hui » ends at the next midnight and
 * « Cette semaine » at the end of Sunday (the week starts on Monday), both in the user's own [zone]; « Date… » ends at
 * the end of [date]. Null for « Ne pas effacer ».
 */
internal fun expiryAt(choice: StatusExpiry, now: Instant, zone: ZoneId, date: LocalDate? = null): Instant? {
    val today = now.atZone(zone).toLocalDate()
    return when (choice) {
        StatusExpiry.Never -> null
        StatusExpiry.OneHour -> now.plus(Duration.ofHours(1))
        StatusExpiry.Today -> today.plusDays(1).atStartOfDay(zone).toInstant()
        StatusExpiry.ThisWeek -> today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SUNDAY)).plusDays(1).atStartOfDay(zone).toInstant()
        StatusExpiry.Date -> date?.plusDays(1)?.atStartOfDay(zone)?.toInstant()
    }
}

/** The server takes an end at most 365 days ahead: the last day the editor offers. */
internal fun lastExpiryDay(now: Instant, zone: ZoneId): LocalDate = now.atZone(zone).toLocalDate().plusDays(364)
