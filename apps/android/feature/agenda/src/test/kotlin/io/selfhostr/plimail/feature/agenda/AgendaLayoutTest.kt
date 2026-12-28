package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.DueReminder
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

class AgendaLayoutTest {
    private val zone = Fixtures.zone
    private val base = Fixtures.state()

    @Test
    fun `the timed events of a day are placed at their minutes, the all-day ones apart`() {
        val day = LocalDate.of(2026, 12, 3)
        val blocks = Fixtures.events.blocksOn(day, zone, minimumMinutes = 30)
        assertEquals(listOf("Point hebdo" to 540, "Réunion de jeudi (déplacée)" to 840, "Sport" to 1110), blocks.map { it.event.summary to it.startMinute })
        assertEquals(listOf(1, 1, 1), blocks.map { it.columns })
        assertEquals(listOf("Congé"), Fixtures.events.allDayOn(LocalDate.of(2026, 12, 8), zone).map { it.summary })
        assertEquals(emptyList<Block>(), Fixtures.events.blocksOn(LocalDate.of(2026, 12, 8), zone))
    }

    @Test
    fun `overlapping events share the width`() {
        val sport = Fixtures.event("e-sport")
        val two = listOf(sport, sport.copy(id = "e-sport-2", start = "2026-12-03T18:00:00.000Z", end = "2026-12-03T19:00:00.000Z"))
        val blocks = two.blocksOn(LocalDate.of(2026, 12, 3), zone)
        assertEquals(listOf(0, 1), blocks.map { it.column })
        assertEquals(listOf(2, 2), blocks.map { it.columns })
    }

    @Test
    fun `a week of the month scroll belongs to the month of its Thursday`() {
        assertEquals(LocalDate.of(2026, 12, 1), monthOfWeek(LocalDate.of(2026, 11, 30)))
        assertEquals(LocalDate.of(2026, 12, 1), monthOfWeek(LocalDate.of(2026, 12, 28)))
        assertEquals(LocalDate.of(2027, 1, 1), monthOfWeek(LocalDate.of(2027, 1, 4)))
        assertEquals(LocalDate.of(2026, 11, 30), firstWeekOf(LocalDate.of(2026, 12, 20)))
        // 1 January 2027 is a Friday: its week is December's.
        assertEquals(LocalDate.of(2027, 1, 4), firstWeekOf(LocalDate.of(2027, 1, 1)))
    }

    @Test
    fun `the pinch chain and its ends`() {
        assertNull(base.zoomStep(out = false))
        assertEquals(AgendaView.ThreeDays, base.zoomStep(out = true)!!.view)
        val month = base.copy(view = AgendaView.Month, visibleMonth = LocalDate.of(2027, 2, 1))
        // No day under the fingers: the month's first day (neither the chosen day nor today is in it).
        assertEquals(LocalDate.of(2027, 2, 1), month.zoomStep(out = false)!!.selected)
        assertEquals(2027, month.zoomStep(out = true)!!.visibleYear)
        val year = base.copy(view = AgendaView.Year, visibleYear = 2026)
        assertEquals(LocalDate.of(2026, 12, 3), year.zoomStep(out = false)!!.selected)
        assertEquals(LocalDate.of(2028, 1, 1), year.copy(visibleYear = 2028).zoomStep(out = false)!!.visibleMonth)
        assertNull(year.zoomStep(out = true))
        assertNull(base.copy(view = AgendaView.List).zoomStep(out = true))
    }

    @Test
    fun `weekends`() {
        assertEquals(listOf(false, false, false, false, false, true, true), LocalDate.of(2026, 11, 30).weekDays().map { it.isWeekend })
    }

    @Test
    fun `the ranges loaded follow the view`() {
        val day = LocalDate.of(2026, 12, 3)
        assertEquals(DayRange(LocalDate.of(2026, 11, 30), LocalDate.of(2027, 1, 10)), fetchRange(AgendaView.Day, day))
        assertNull(neededRange(AgendaView.Year, day))
        assertEquals(DayRange(LocalDate.of(2027, 2, 1), LocalDate.of(2027, 3, 14)), fetchRange(AgendaView.Month, day, LocalDate.of(2027, 2, 1)))
    }

    private fun due(key: String, at: String) = DueReminder(key, "e", "c", null, "Standup", null, false, at, at, at)

    @Test
    fun `alarms are set for what is new or moved, cancelled for what is gone`() {
        val now = Instant.parse("2026-12-03T09:00:00Z")
        val plan = planAlarms(
            previous = mapOf("a" to "2026-12-03T10:00:00Z", "b" to "2026-12-03T11:00:00Z", "gone" to "2026-12-03T12:00:00Z"),
            due = listOf(due("a", "2026-12-03T10:00:00Z"), due("b", "2026-12-03T11:30:00Z"), due("c", "2026-12-04T08:00:00Z"), due("past", "2026-12-03T08:59:00Z")),
            now = now,
        )
        assertEquals(setOf("gone"), plan.cancel)
        assertEquals(listOf("b", "c"), plan.set.map { it.key })
    }

    @Test
    fun `a reminder says when the event is`() {
        val today = LocalDate.of(2026, 12, 3)
        fun text(start: String, allDay: Boolean, location: String? = null) =
            ReminderNotifier.whenText(start, allDay, location, zone, today, "Aujourd'hui", "Demain", "Toute la journée")
        assertEquals("Aujourd'hui 09:00 · Visio", text("2026-12-03T08:00:00.000Z", false, "Visio"))
        assertEquals("Demain · Toute la journée", text("2026-12-04", true))
        assertEquals("Lundi 7 décembre 14:00", text("2026-12-07T13:00:00.000Z", false))
        // In the 12-hour clock of Réglages > Apparence.
        assertEquals(
            "Aujourd'hui 9:00 AM · Visio",
            ReminderNotifier.whenText("2026-12-03T08:00:00.000Z", false, "Visio", zone, today, "Aujourd'hui", "Demain", "Toute la journée", h24 = false),
        )
    }

    @Test
    fun `an invitation says when it is`() {
        assertEquals("Vendredi 4 décembre · 10:00 – 11:00", Fixtures.invitations.first().whenLabel(zone, "Toute la journée"))
        assertEquals("Vendredi 4 décembre · 10:00 AM – 11:00 AM", Fixtures.invitations.first().whenLabel(zone, "Toute la journée", h24 = false))
    }
}
