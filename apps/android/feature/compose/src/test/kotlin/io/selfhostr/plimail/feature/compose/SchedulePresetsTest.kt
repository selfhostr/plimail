package io.selfhostr.plimail.feature.compose

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class SchedulePresetsTest {
    private val zone = ZoneId.of("Europe/Zurich")
    private fun at(y: Int, m: Int, d: Int, h: Int, min: Int) = ZonedDateTime.of(y, m, d, h, min, 30, 0, zone)

    @Test
    fun `one hour from now, to the minute`() =
        assertEquals(at(2026, 12, 7, 15, 42).withSecond(0), SchedulePresets.inOneHour(at(2026, 12, 7, 14, 42)).withSecond(0))

    @Test
    fun `tomorrow morning is 08 00 the next day`() =
        assertEquals(ZonedDateTime.of(2026, 12, 8, 8, 0, 0, 0, zone), SchedulePresets.tomorrowMorning(at(2026, 12, 7, 23, 50)))

    @Test
    fun `next Monday is never today`() {
        // 2026-12-07 is a Monday: the preset is the Monday after.
        assertEquals(ZonedDateTime.of(2026, 12, 14, 8, 0, 0, 0, zone), SchedulePresets.nextMondayMorning(at(2026, 12, 7, 9, 0)))
        // From a Friday it is the next Monday.
        assertEquals(ZonedDateTime.of(2026, 12, 14, 8, 0, 0, 0, zone), SchedulePresets.nextMondayMorning(at(2026, 12, 11, 20, 0)))
        // From a Sunday it is the next day.
        assertEquals(ZonedDateTime.of(2026, 12, 14, 8, 0, 0, 0, zone), SchedulePresets.nextMondayMorning(at(2026, 12, 13, 20, 0)))
    }
}
