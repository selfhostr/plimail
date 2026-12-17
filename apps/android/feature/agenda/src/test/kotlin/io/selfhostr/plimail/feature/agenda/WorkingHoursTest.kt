package io.selfhostr.plimail.feature.agenda

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.DayOfWeek
import java.time.LocalTime

class WorkingHoursTest {
    private val default = WorkingHours.Default

    @Test
    fun `the default is 08 00 to 18 00, Monday to Friday`() {
        assertEquals(LocalTime.of(8, 0), default.start)
        assertEquals(LocalTime.of(18, 0), default.end)
        assertTrue(default.works(DayOfWeek.MONDAY))
        assertTrue(default.works(DayOfWeek.FRIDAY))
        assertFalse(default.works(DayOfWeek.SATURDAY))
        assertFalse(default.works(DayOfWeek.SUNDAY))
    }

    @Test
    fun `a day worked is shaded before the start and after the end, with a line at each`() {
        assertEquals(listOf(0 until 480, 1080 until 1440), default.offMinutes(DayOfWeek.WEDNESDAY))
        assertEquals(listOf(480, 1080), default.edgeMinutes(DayOfWeek.WEDNESDAY))
    }

    @Test
    fun `a weekend day is shaded whole, without lines`() {
        assertEquals(listOf(0 until 1440), default.offMinutes(DayOfWeek.SUNDAY))
        assertEquals(emptyList<Int>(), default.edgeMinutes(DayOfWeek.SATURDAY))
    }

    @Test
    fun `hours starting at midnight leave no empty range`() {
        val early = WorkingHours(LocalTime.MIDNIGHT, LocalTime.of(12, 30))
        assertEquals(listOf(750 until 1440), early.offMinutes(DayOfWeek.MONDAY))
    }

    @Test
    fun `a start after the end pushes the end an hour later, past 23 00 it is refused`() {
        assertEquals(WorkingHours(LocalTime.of(19, 0), LocalTime.of(20, 0)), default.withStart(LocalTime.of(19, 0)))
        assertEquals(LocalTime.of(9, 15), default.withStart(LocalTime.of(9, 15)).start)
        assertEquals(default, default.withStart(LocalTime.of(23, 30)))
    }

    @Test
    fun `an end before the start pulls the start an hour earlier, before 01 00 it is refused`() {
        assertEquals(WorkingHours(LocalTime.of(6, 0), LocalTime.of(7, 0)), default.withEnd(LocalTime.of(7, 0)))
        assertEquals(LocalTime.of(17, 0), default.withEnd(LocalTime.of(17, 0)).end)
        assertEquals(default, default.withEnd(LocalTime.of(0, 30)))
    }

    @Test
    fun `toggling a day adds or removes it`() {
        val withSaturday = default.toggle(DayOfWeek.SATURDAY)
        assertTrue(withSaturday.works(DayOfWeek.SATURDAY))
        assertEquals(default, withSaturday.toggle(DayOfWeek.SATURDAY))
    }

    @Test
    fun `the wire shape is HH mm and the days 0 Sunday to 6, and reads back`() {
        val hours = WorkingHours(LocalTime.of(7, 30), LocalTime.of(16, 45), setOf(DayOfWeek.SUNDAY, DayOfWeek.MONDAY, DayOfWeek.SATURDAY))
        val wire = hours.toWire()
        assertEquals(WorkingHoursWire("07:30", "16:45", listOf(0, 1, 6)), wire)
        assertEquals(hours, WorkingHours.fromWire(wire))
        assertEquals(WorkingHoursWire("08:00", "18:00", listOf(1, 2, 3, 4, 5)), default.toWire())
    }

    @Test
    fun `an unreadable or inverted value gives the default`() {
        assertEquals(default, WorkingHours.fromWire(null))
        assertEquals(default, WorkingHours.fromWire(WorkingHoursWire("8h", "18:00", listOf(1))))
        assertEquals(default, WorkingHours.fromWire(WorkingHoursWire("18:00", "08:00", listOf(1))))
        assertEquals(setOf(DayOfWeek.MONDAY), WorkingHours.fromWire(WorkingHoursWire("08:00", "18:00", listOf(1, 9, -1))).days)
    }
}
