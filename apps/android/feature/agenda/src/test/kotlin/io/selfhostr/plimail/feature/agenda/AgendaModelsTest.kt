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
        assertEquals("9:00 AM – 9:30 AM", hebdo.timeRange(zone, h24 = false))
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

    @Test
    fun `the Agendas sheet groups by account, then the subscriptions, then the shares`() {
        val groups = calendarGroups(Fixtures.calendarsMore, Fixtures.shares)
        assertEquals(listOf("a1", "a2", "subscriptions", "shared"), groups.map { it.id })
        assertEquals(listOf("Travail", "Personnel", null, null), groups.map { it.account })
        // Ignored on the web: left out. A hidden one stays, its switch off.
        assertEquals(listOf("Maison"), groups[1].entries.map { it.name })
        assertFalse(groups[0].entries.first { it.id == "c-team" }.visible)
        assertEquals(listOf("Jours fériés"), groups[2].entries.map { it.name })
        assertTrue(groups[2].entries.single().canToggle)
        // The followed share is listed once, under the shares, with its owner; the pending one waits for an answer.
        val shared = groups[3].entries
        assertEquals(listOf("c-lea", "c-club"), shared.map { it.id })
        assertEquals(listOf("Léa Martin", "club@exemple.ch"), shared.map { it.owner })
        assertEquals(listOf(true, false), shared.map { it.pending })
        assertFalse(shared.any { it.canToggle })
    }

    @Test
    fun `the events by day are those of each day, in the same order`() {
        val base = Fixtures.event("e-sport")
        val odd = listOf(
            // Over a night and the end of a month, no length at all, ending at midnight, over a change of clocks.
            base.copy(id = "night", start = "2026-11-30T21:00:00.000Z", end = "2026-12-02T05:00:00.000Z"),
            base.copy(id = "none", start = "2026-12-05T10:00:00.000Z", end = "2026-12-05T10:00:00.000Z"),
            base.copy(id = "midnight", start = "2026-12-06T20:00:00.000Z", end = "2026-12-06T23:00:00.000Z"),
            base.copy(id = "clocks", start = "2026-10-24T20:00:00.000Z", end = "2026-10-25T23:30:00.000Z"),
            base.copy(id = "long", allDay = true, start = "2026-01-01", end = "2028-01-01"),
        )
        val all = Fixtures.events + odd
        val first = LocalDate.of(2026, 10, 1)
        val last = LocalDate.of(2027, 1, 31)
        val byDay = all.byDay(first, last, zone)
        for (day in generateSequence(first) { it.plusDays(1) }.takeWhile { !it.isAfter(last) }) {
            assertEquals(all.on(day, zone).map { it.id }, byDay[day].orEmpty().map { it.id }, "$day")
        }
        assertTrue(byDay.keys.none { it.isBefore(first) || it.isAfter(last) })
    }
}
