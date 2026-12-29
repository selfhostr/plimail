package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.Occurrence
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate

class AgendaMemoryTest {
    private val zone = Fixtures.zone
    private val model = Fixtures.event("e-sport")
    private val memory = AgendaMemory(zone)

    private fun day(month: Int, day: Int = 1, year: Int = 2026): LocalDate = LocalDate.of(year, month, day)

    private fun event(id: String, day: LocalDate, hour: Int = 9, hours: Long = 1): Occurrence {
        val start = day.atTime(hour, 0).atZone(zone)
        return model.copy(id = "$id:", eventId = id, summary = id, start = start.toInstant().toString(), end = start.plusHours(hours).toInstant().toString())
    }

    private fun AgendaMemory.read(range: DayRange, vararg events: Occurrence, request: Int = ask(), focus: LocalDate = range.start) =
        merge(events.toList(), range, request, focus, at = 0)

    private fun AgendaMemory.names() = picture().events.map { it.eventId }.sorted()

    @Test
    fun `answers are merged, and an event across two of them is there once a day`() {
        val across = event("across", day(5, 31), hour = 22, hours = 5)
        memory.read(DayRange(day(5), day(5, 31)), event("may", day(5, 10)), across)
        memory.read(DayRange(day(6), day(6, 30)), across, event("june", day(6, 10)))
        assertEquals(listOf("across", "june", "may"), memory.names())
        val picture = memory.picture()
        assertEquals(listOf(DayRange(day(5), day(6, 30))), picture.known)
        assertEquals(1, picture.days[day(5, 31)]!!.size)
        assertEquals(1, picture.days[day(6, 1)]!!.size)
        // Deleted on the server: reading one of its days is enough.
        memory.read(DayRange(day(6), day(6, 30)), event("june", day(6, 10)))
        assertEquals(listOf("june", "may"), memory.names())
    }

    @Test
    fun `a stale answer never overwrites a later one, and a move leaves no ghost`() {
        val slow = memory.ask()
        memory.read(DayRange(day(4), day(4, 30)), event("moved", day(4, 20)), event("new", day(4, 21)))
        memory.read(
            DayRange(day(1), day(6, 30)),
            event("moved", day(2)), event("deleted", day(4, 3)), event("other", day(2, 2)),
            request = slow,
        )
        assertEquals(listOf("moved", "new", "other"), memory.names())
        assertTrue(memory.picture().days[day(2)].isNullOrEmpty())
        memory.read(DayRange(day(6), day(6, 30)), event("moved", day(6, 5)))
        assertEquals(listOf(day(6, 5)), memory.picture().days.filterValues { list -> list.any { it.eventId == "moved" } }.keys.toList())
    }

    @Test
    fun `the person's changes hold against the answers asked before`() {
        val may = DayRange(day(5), day(5, 31))
        memory.read(may, event("old", day(5, 2)), event("gone", day(5, 3)))
        val before = memory.ask()
        memory.change { events -> events.filterNot { it.eventId == "gone" } + event("made", day(5, 4)) }
        memory.expire()
        assertFalse(memory.read(may, event("old", day(5, 2)), event("gone", day(5, 3)), request = before))
        assertEquals(listOf("made", "old"), memory.names())
        // Still shown, and no longer taken for fresh.
        assertFalse(memory.picture().isFresh(may, since = 0))
        assertEquals(may, memory.picture().around(day(5, 10)))
    }

    @Test
    fun `a year is read on both sides, then further before the edge`() {
        val focus = day(6)
        memory.read(DayRange(day(6), day(7, 12)))
        val before = memory.ahead(focus)!!
        assertEquals(day(5, 31), before.end)
        assertEquals(366, before.days().count())
        memory.read(before, focus = focus)
        val after = memory.ahead(focus)!!
        assertEquals(day(7, 13), after.start)
        memory.read(after, focus = focus)
        assertNull(memory.ahead(focus))
        assertNull(memory.ahead(day(3)))
        assertEquals(before.start.minusDays(1), memory.ahead(day(2))!!.end)
        assertNull(memory.ahead(day(1, year = 2035)), "another request brings the days on screen")
        // Something changed: all of it again, in a few requests.
        memory.expire()
        val again = generateSequence { memory.ahead(focus)?.also { memory.read(it, focus = focus) } }.take(20).toList()
        assertTrue(again.size <= 4, "${again.size}")
        assertTrue(memory.picture().isFresh(DayRange(before.start, after.end), since = 0))
    }

    @Test
    fun `what is far from the screen is forgotten, and a crowded agenda is no longer read ahead`() {
        for (year in 2010..2026) memory.read(DayRange(day(1, year = year), day(12, 31, year)), event("$year", day(6, year = year)), focus = day(6, year = year))
        assertTrue(memory.picture().known.sumOf { it.days().count() } <= 6 * 366)
        assertTrue("2026" in memory.names() && "2012" !in memory.names())

        val crowded = AgendaMemory(zone, mostEvents = 100)
        for (month in 1..12) {
            val first = day(month)
            crowded.read(DayRange(first, first.plusMonths(1).minusDays(1)), *Array(20) { event("$month-$it", first.plusDays(it.toLong())) }, focus = day(6, 15))
        }
        assertTrue(crowded.picture().events.size <= 100)
        assertTrue(DayRange(day(6), day(6, 30)) in crowded.picture().around(day(6, 15))!!)
        assertNull(crowded.ahead(day(6, 15)))
    }
}
