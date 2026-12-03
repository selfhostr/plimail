package io.selfhostr.plimail.feature.agenda

import androidx.compose.ui.graphics.Color
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate

class AgendaModelsTest {
    private val zone = Fixtures.zone

    @Test
    fun `an all-day end is exclusive`() {
        val conge = Fixtures.event("e-conge")
        assertEquals(LocalDate.of(2026, 12, 7), conge.startDate(zone))
        assertEquals(LocalDate.of(2026, 12, 8), conge.endDate(zone))
        assertTrue(conge.covers(LocalDate.of(2026, 12, 8), zone))
        assertFalse(conge.covers(LocalDate.of(2026, 12, 9), zone))
        assertEquals(null, conge.timeRange(zone))
    }

    @Test
    fun `a timed event is read in the device zone`() {
        val hebdo = Fixtures.event("e-hebdo:2026-12-03T09:00:00")
        assertEquals("09:00 – 09:30", hebdo.timeRange(zone))
    }

    @Test
    fun `French titles`() {
        val today = LocalDate.of(2026, 12, 3)
        assertEquals("Décembre", monthTitle(today, today))
        assertEquals("Janvier 2027", monthTitle(LocalDate.of(2027, 1, 4), today))
        // 3 December 2026 is a Thursday (the mockup was drawn on a Wednesday).
        assertEquals("Jeudi 3 décembre", dayTitle(today, today))
        assertEquals(listOf("L", "M", "M", "J", "V", "S", "D"), today.weekDays().map(::dayLetter))
    }

    @Test
    fun `month grid and ranges start on Monday`() {
        val grid = LocalDate.of(2026, 12, 3).monthGrid()
        assertEquals(LocalDate.of(2026, 11, 30), grid.first())
        assertEquals(42, grid.size)
        assertEquals(LocalDate.of(2026, 12, 7), LocalDate.of(2026, 12, 13).weekStart())
    }

    @Test
    fun `calendar colours`() {
        assertEquals(Color(0xFF7DA9FF), parseColor("#7da9ff", Color.Red))
        assertEquals(Color(0xFFFFAA00), parseColor("#fa0", Color.Red))
        assertEquals(Color.Red, parseColor("blue", Color.Red))
    }
}
