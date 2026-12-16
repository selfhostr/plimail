package io.selfhostr.plimail.feature.agenda

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate

class PlanningLayoutTest {
    private val zone = Fixtures.zone
    private val today = LocalDate.of(2026, 12, 3)
    private val plan = planning(Fixtures.events, today, today.plusDays(30), today, zone)

    private fun keys() = plan.blocks.map { it.key }

    @Test
    fun `a card per week, then its busy days, the empty ones in one line`() {
        assertEquals(
            listOf("week-2026-11-30", "day-2026-12-03", "day-2026-12-04", "week-2026-12-07", "day-2026-12-07", "day-2026-12-08", "day-2026-12-09", "day-2026-12-10", "day-2026-12-11"),
            keys().take(9),
        )
        val free = plan.blocks.filterIsInstance<PlanningBlock.Free>().first()
        assertEquals(PlanningBlock.Free(LocalDate.of(2026, 12, 4), LocalDate.of(2026, 12, 6), 3), free)
        assertTrue(plan.hasEvents)
    }

    @Test
    fun `the days before the first one show as bars without their events and lead to the week`() {
        val week = plan.blocks.first() as PlanningBlock.Week
        assertEquals((0L until 7L).map { LocalDate.of(2026, 11, 30).plusDays(it) }, week.days.map { it.date })
        assertEquals(listOf(0, 0, 0, 3, 0, 0, 0), week.days.map { it.count })
        assertEquals(3, week.free(today))
        assertEquals("week-2026-11-30", plan.anchors[LocalDate.of(2026, 12, 1)])
        assertEquals("day-2026-12-04", plan.anchors[LocalDate.of(2026, 12, 6)])
    }

    @Test
    fun `today stays even when empty, and the days past the horizon are not known`() {
        val empty = planning(emptyList(), today, today.plusDays(30), today, zone)
        assertTrue("day-2026-12-03" in empty.blocks.map { it.key })
        assertFalse(empty.hasEvents)
        val last = empty.blocks.filterIsInstance<PlanningBlock.Week>().last()
        assertEquals(LocalDate.of(2026, 12, 28), last.start)
        assertEquals(listOf(true, true, true, true, true, false, false), last.days.map { it.loaded })
        assertEquals(5, last.free(today))
        assertNull(empty.anchors[LocalDate.of(2027, 1, 2)])
    }

    @Test
    fun `the now line goes before the first timed event still to come`() {
        val events = Fixtures.events.on(today, zone)
        assertEquals(1, nowSlot(events, Fixtures.now.toLocalDateTime(), zone))
        assertEquals(events.size, nowSlot(events, today.atTime(23, 0), zone))
    }

    @Test
    fun `titles in French`() {
        assertEquals("30 nov. – 6 déc.", planningWeekTitle(LocalDate.of(2026, 11, 30), today))
        assertEquals("14 – 20 déc.", planningWeekTitle(LocalDate.of(2026, 12, 14), today))
        assertEquals("28 déc. – 3 janv. 2027", planningWeekTitle(LocalDate.of(2026, 12, 28), today))
        assertEquals("Jeudi 3", planningDayTitle(today))
        assertEquals("ven. 4 – dim. 6", planningFreeRange(LocalDate.of(2026, 12, 4), LocalDate.of(2026, 12, 6)))
    }

    @Test
    fun `a card's times are those of the part on that day`() {
        val sport = Fixtures.event("e-sport")
        assertEquals("18:30", sport.planningStart(today, zone))
        assertEquals("19:30", sport.planningEnd(today, zone))
        assertFalse(sport.wholeDay(today, zone))
        assertTrue(Fixtures.event("e-conge").wholeDay(LocalDate.of(2026, 12, 7), zone))
        val night = sport.copy(start = "2026-12-03T21:00:00.000Z", end = "2026-12-04T23:30:00.000Z")
        assertEquals("00:00", night.planningEnd(today, zone))
        assertTrue(night.wholeDay(LocalDate.of(2026, 12, 4), zone))
    }

    @Test
    fun `the card's ground is dark enough for white text`() {
        listOf(Color(0xFFF2B033), Color(0xFF2FD17C), Color(0xFF7DA9FF), Color.White).forEach { base ->
            listOf(false, true).forEach { dark ->
                val fill = planningFill(base, dark)
                val text = if (dark) 0.92f else 1f
                assertTrue((text + 0.05f) / (fill.luminance() + 0.05f) >= 4.5f, "$base dark=$dark")
            }
        }
    }
}
