package io.selfhostr.plimail.feature.compose

import java.time.DayOfWeek
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters

/** The times offered by "Envoyer plus tard", the same as the web composer (`screens/compose/Schedule.tsx`). */
object SchedulePresets {
    /** One hour from now, to the minute. */
    fun inOneHour(now: ZonedDateTime): ZonedDateTime = now.plusHours(1).truncatedTo(ChronoUnit.MINUTES)

    /** Tomorrow at 08:00 local time. */
    fun tomorrowMorning(now: ZonedDateTime): ZonedDateTime = now.plusDays(1).withHour(8).truncatedTo(ChronoUnit.HOURS)

    /** The next Monday (never today) at 08:00 local time. */
    fun nextMondayMorning(now: ZonedDateTime): ZonedDateTime =
        now.with(TemporalAdjusters.next(DayOfWeek.MONDAY)).withHour(8).truncatedTo(ChronoUnit.HOURS)
}
