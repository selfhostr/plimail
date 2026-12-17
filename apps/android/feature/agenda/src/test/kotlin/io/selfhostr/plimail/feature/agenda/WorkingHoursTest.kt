package io.selfhostr.plimail.feature.agenda

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.DayOfWeek

class WorkingHoursTest {
    private val default = WorkingHours.Default

    @Test
    fun `the default is 8 to 18, Monday to Friday`() {
        assertEquals(WorkingHours(8, 18), default)
        assertTrue(default.works(DayOfWeek.MONDAY))
        assertTrue(default.works(DayOfWeek.FRIDAY))
        assertFalse(default.works(DayOfWeek.SATURDAY))
        assertFalse(default.works(DayOfWeek.SUNDAY))
    }

    @Test
    fun `the bounds are 0 lte start lt end lte 24`() {
        assertTrue(WorkingHours(0, 24).valid)
        assertTrue(WorkingHours(23, 24).valid)
        assertTrue(WorkingHours(0, 1).valid)
        assertFalse(WorkingHours(8, 8).valid)
        assertFalse(WorkingHours(18, 8).valid)
        assertFalse(WorkingHours(-1, 8).valid)
        assertFalse(WorkingHours(8, 25).valid)
        assertFalse(WorkingHours(24, 24).valid)
    }

    @Test
    fun `the steppers stop at the bounds`() {
        assertFalse(WorkingHours(0, 18).canMoveStart(-1))
        assertFalse(WorkingHours(17, 18).canMoveStart(1))
        assertTrue(WorkingHours(16, 18).canMoveStart(1))
        assertFalse(WorkingHours(8, 24).canMoveEnd(1))
        assertFalse(WorkingHours(8, 9).canMoveEnd(-1))
        assertTrue(WorkingHours(8, 10).canMoveEnd(-1))
    }

    @Test
    fun `the wire value is start and end in whole hours`() {
        assertEquals("""{"start":8,"end":18}""", default.toJson().toString())
        assertEquals("""{"start":0,"end":24}""", WorkingHours(0, 24).toJson().toString())
    }

    @Test
    fun `missing or out of bounds values read as the default`() {
        assertEquals(WorkingHours(7, 16), WorkingHours.of(7, 16))
        assertEquals(default, WorkingHours.of(null, 16))
        assertEquals(default, WorkingHours.of(18, 8))
        assertEquals(default, WorkingHours.of(0, 25))
    }

    @Test
    fun `a day worked is tinted before the start and after the end, with a line at each`() {
        assertEquals(listOf(0 until 480, 1080 until 1440), default.offMinutes(DayOfWeek.WEDNESDAY))
        assertEquals(listOf(480, 1080), default.edgeMinutes(DayOfWeek.WEDNESDAY))
    }

    @Test
    fun `Saturday and Sunday are tinted whole, without lines`() {
        assertEquals(listOf(0 until 1440), default.offMinutes(DayOfWeek.SATURDAY))
        assertEquals(listOf(0 until 1440), default.offMinutes(DayOfWeek.SUNDAY))
        assertEquals(emptyList<Int>(), default.edgeMinutes(DayOfWeek.SUNDAY))
    }

    @Test
    fun `no empty range and no line at midnight`() {
        val all = WorkingHours(0, 24)
        assertEquals(emptyList<IntRange>(), all.offMinutes(DayOfWeek.MONDAY))
        assertEquals(emptyList<Int>(), all.edgeMinutes(DayOfWeek.MONDAY))
        assertEquals(listOf(1200 until 1440), WorkingHours(0, 20).offMinutes(DayOfWeek.MONDAY))
        assertEquals(listOf(1200), WorkingHours(0, 20).edgeMinutes(DayOfWeek.MONDAY))
    }

    @Test
    fun `the weekend tint is clearly stronger than the off-hours one`() {
        assertTrue(WeekendTint >= OffHoursTint * 1.5f)
        assertTrue(WeekendTint <= 0.2f)
    }

    @Test
    fun `the hours read in the user's clock`() {
        assertEquals("08:00", hourLabel(8, h24 = true))
        assertEquals("24:00", hourLabel(24, h24 = true))
        assertEquals("6:00 PM", hourLabel(18, h24 = false).replace(' ', ' '))
    }
}
