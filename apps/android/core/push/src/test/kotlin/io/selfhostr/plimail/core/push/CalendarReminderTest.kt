package io.selfhostr.plimail.core.push

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class CalendarReminderTest {
    private val zone = ZoneId.of("Europe/Zurich")

    private fun notice(p: CalendarReminderPayload, h24: Boolean = true) =
        ReminderNotice.of(p, zone, untitled = "Rendez-vous", allDayLabel = "Toute la journée", h24 = h24)

    @Test
    fun `a reminder with previews, the summary, the local start and the location, the key as tag`() {
        val p = CalendarReminderPayload.parse(
            """{"v":1,"type":"calendar_reminder","key":"e1||29956380","eventId":"e1","recurrenceId":null,
               "at":"2026-12-17T12:00:00.000Z","start":"2026-12-17T13:00:00.000Z","end":"2026-12-17T14:00:00.000Z",
               "allDay":false,"summary":"Point hebdo","location":"Salle 4","later":1}""".encodeToByteArray(),
        )!!
        val n = notice(p)
        assertEquals("Point hebdo", n.title)
        assertEquals("14:00 · Salle 4", n.text)
        assertEquals("reminder:e1||29956380", n.tag)
        assertEquals(ReminderNotice.ID, n.id)
        assertEquals(Instant.parse("2026-12-17T13:00:00Z").toEpochMilli(), n.whenMillis)
        assertEquals("e1", n.eventId)
        assertNull(n.recurrenceId)
        assertEquals("2:00 PM · Salle 4", notice(p, h24 = false).text)
    }

    @Test
    fun `without previews, « Rendez-vous » and the time alone`() {
        val p = CalendarReminderPayload.parse(
            """{"v":1,"type":"calendar_reminder","key":"e1|2026-12-24T08:00:00.000Z|29956380","eventId":"e1",
               "recurrenceId":"2026-12-24T08:00:00.000Z","at":"2026-12-24T07:00:00.000Z",
               "start":"2026-12-24T08:00:00.000Z","end":"2026-12-24T09:00:00.000Z","allDay":false}""".encodeToByteArray(),
        )!!
        val n = notice(p)
        assertEquals("Rendez-vous", n.title)
        assertEquals("09:00", n.text)
        assertEquals("2026-12-24T08:00:00.000Z", n.recurrenceId)
        assertEquals("reminder:e1|2026-12-24T08:00:00.000Z|29956380", n.tag)
        // Blank ones are as absent.
        assertEquals("Rendez-vous", notice(p.copy(summary = " ", location = "")).title)
        assertEquals("09:00", notice(p.copy(summary = " ", location = "")).text)
    }

    @Test
    fun `an all-day event, « Toute la journée », when at the start of its day`() {
        val p = CalendarReminderPayload(
            v = 1, type = "calendar_reminder", key = "e2||29956000", eventId = "e2", recurrenceId = "",
            start = "2026-12-18", end = "2026-12-19", allDay = true, summary = "Congé", location = null,
        )
        val n = notice(p)
        assertEquals("Congé", n.title)
        assertEquals("Toute la journée", n.text)
        assertEquals(LocalDate.of(2026, 12, 18).atStartOfDay(zone).toInstant().toEpochMilli(), n.whenMillis)
        assertNull(n.recurrenceId)
        assertEquals("Toute la journée · Chalet", notice(p.copy(location = "Chalet")).text)
    }

    @Test
    fun `two deliveries of one reminder give the same tag and id`() {
        val p = CalendarReminderPayload(1, "calendar_reminder", "e1||1", "e1", start = "2026-12-17T13:00:00Z")
        assertEquals(notice(p).tag to notice(p).id, notice(p.copy(summary = "Autre")).tag to notice(p.copy(summary = "Autre")).id)
    }

    @Test
    fun `new mail, another version or type is not a reminder, and new mail ignores a reminder`() {
        val reminder = """{"v":1,"type":"calendar_reminder","key":"k","eventId":"e","start":"2026-12-17T13:00:00Z"}"""
        assertNull(CalendarReminderPayload.parse(reminder.replace("\"v\":1", "\"v\":2").encodeToByteArray()))
        assertNull(CalendarReminderPayload.parse("""{"v":1,"type":"new_mail","accountId":"a","folder":"INBOX","count":1,"messageId":"m"}""".encodeToByteArray()))
        assertNull(CalendarReminderPayload.parse("not json".encodeToByteArray()))
        assertNull(NewMailPayload.parse(reminder.encodeToByteArray()))
    }
}
