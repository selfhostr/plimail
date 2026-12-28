package io.selfhostr.plimail.feature.widgets

import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import io.selfhostr.plimail.api.models.CalendarListSharedWithMe200Response
import io.selfhostr.plimail.core.network.PlimailHttp
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.ZoneId
import java.time.ZonedDateTime

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AgendaWordsAndReaderTest {
    private val words by lazy { AgendaWords(RuntimeEnvironment.getApplication().resources) }

    private val zone: ZoneId = ZoneId.of("Europe/Zurich")

    /** Wednesday 16 December 2026, 10:15 in Zurich. */
    private fun at(day: Int, hour: Int, minute: Int = 0): Long =
        ZonedDateTime.of(2026, 12, 16 + day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()

    private val now = at(0, 10, 15)

    private fun timed(from: Long, to: Long) = WidgetEvent("e", "Point", start = from, end = to, allDay = false)

    @Test
    fun theLineUnderACardSaysWhen() {
        assertEquals("13:30 – 15:00", words.cardLine(timed(at(0, 13, 30), at(0, 15)), now, zone))
        assertEquals("En cours · jusqu'à 10:30", words.cardLine(timed(at(0, 10), at(0, 10, 30)), now, zone))
        assertEquals("Demain · 09:00 – 10:00", words.cardLine(timed(at(1, 9), at(1, 10)), now, zone))
        assertEquals("Ven. · 09:00 – 10:00", words.cardLine(timed(at(2, 9), at(2, 10)), now, zone))
        // Over midnight: the end's weekday; at midnight: the same day.
        assertEquals("22:00 – jeu. 02:00", words.cardLine(timed(at(0, 22), at(1, 2)), now, zone))
        assertEquals("21:00 – 00:00", words.cardLine(timed(at(0, 21), at(1, 0)), now, zone))
        val allDay = WidgetEvent("c", "Congé", start = at(2, 0), end = at(3, 0), allDay = true)
        assertEquals("Ven. · Toute la journée", words.cardLine(allDay, now, zone))
        assertEquals("(sans titre)", words.title(allDay.copy(title = " ")))
    }

    @Test
    fun theDateOverTheCards() {
        val today = ZonedDateTime.of(2026, 12, 16, 10, 15, 0, 0, zone)
        assertEquals("Mercredi", words.weekday(today))
        assertEquals("décembre", words.month(today))
        assertEquals("Mercredi 16 décembre", words.date(today))
        assertEquals("M", words.letter(today))
    }

    private val json: Json = PlimailHttp.json

    private val calendarsJson = """[
      {"id":"c-work","accountId":"a1","accountName":"Travail","name":"Bureau","serverName":"Bureau","ignored":false,"color":"#7da9ff","visible":true,"readOnly":false,"displayName":null},
      {"id":"c-hidden","accountId":"a1","accountName":"Travail","name":"Archive","serverName":"Archive","ignored":false,"color":"#999999","visible":false,"readOnly":false,"displayName":null},
      {"id":"c-ignored","accountId":"a1","accountName":"Travail","name":"Vieux","serverName":"Vieux","ignored":true,"color":"#999999","visible":true,"readOnly":false,"displayName":null},
      {"id":"c-home","accountId":"a2","accountName":"Personnel","name":"Perso","serverName":"Perso","ignored":false,"color":"#2fd17c","visible":true,"readOnly":false,"displayName":"Maison"},
      {"id":"c-sophie","accountId":"a3","accountName":"Sophie","name":"Sophie","serverName":"Sophie","ignored":false,"color":"#ff9a80","visible":true,"readOnly":true,"displayName":null}
    ]"""

    private val sharedJson = """{"calendars":[
      {"id":"s1","calendarId":"c-sophie","name":"Agenda de Sophie","color":"#ff9a80","ownerName":"Sophie Rey","ownerEmail":"sophie@exemple.ch","permission":"read","status":"active"},
      {"id":"s2","calendarId":"c-pending","name":"En attente","color":"#000000","ownerName":null,"ownerEmail":"marc@exemple.ch","permission":"read","status":"pending"}
    ]}"""

    @Test
    fun theCalendarsOfTheAccountsThenTheSharedOnesApart() {
        val calendars: List<Calendar> = json.decodeFromString(calendarsJson)
        val shared = json.decodeFromString<CalendarListSharedWithMe200Response>(sharedJson).calendars
        val result = AgendaSnapshotReader.widgetCalendars(calendars, shared)
        assertEquals(listOf("c-work", "c-home", "c-sophie"), result.map { it.id })
        assertEquals("Maison", result[1].name)
        assertEquals("Personnel", result[1].accountName)
        val sophie = result.last()
        assertEquals(true, sophie.shared)
        assertNull(sophie.accountId)
        assertEquals("Sophie Rey", sophie.owner)
        assertEquals("Agenda de Sophie", sophie.name)
    }

    @Test
    fun theEventsTakeTheirCalendarsColourAndAllDayOnesTheirMidnights() {
        val events = json.decodeFromString<CalendarListEvents200Response>(
            """{"events":[
              ${occurrence("past", "c-work", "2026-12-16T07:00:00.000Z", "2026-12-16T08:00:00.000Z")},
              ${occurrence("conge", "c-home", "2026-12-18", "2026-12-20")},
              ${occurrence("point", "c-work", "2026-12-16T12:00:00.000Z", "2026-12-16T13:00:00.000Z")},
              ${occurrence("annule", "c-work", "2026-12-16T14:00:00.000Z", "2026-12-16T15:00:00.000Z", ""","status":"CANCELLED"""")}
            ]}""",
        ).events
        val calendars = AgendaSnapshotReader.widgetCalendars(json.decodeFromString(calendarsJson), null)
        val result = AgendaSnapshotReader.snapshotEvents(events, calendars, now, zone)
        assertEquals(listOf("point", "conge"), result.map { it.id })
        assertEquals("#7da9ff", result[0].color)
        assertEquals(at(2, 0), result[1].start)
        assertEquals(at(4, 0), result[1].end)
        assertEquals(true, result[1].allDay)
    }

    @Test
    fun anEventOfItsOwnColourKeepsIt() {
        val events = json.decodeFromString<CalendarListEvents200Response>(
            """{"events":[
              ${occurrence("rouge", "c-work", "2026-12-16T12:00:00.000Z", "2026-12-16T13:00:00.000Z", ""","color":"#e5484d"""")},
              ${occurrence("faux", "c-work", "2026-12-16T14:00:00.000Z", "2026-12-16T15:00:00.000Z", ""","color":"rouge"""")}
            ]}""",
        ).events
        val calendars = AgendaSnapshotReader.widgetCalendars(json.decodeFromString(calendarsJson), null)
        val result = AgendaSnapshotReader.snapshotEvents(events, calendars, now, zone)
        assertEquals(listOf("#e5484d", "#7da9ff"), result.map { it.color })
    }

    private fun occurrence(id: String, calendar: String, start: String, end: String, extra: String = "") =
        """{"id":"$id","eventId":"$id","calendarId":"$calendar","readOnly":false,"summary":"$id","allDay":${start.length == 10},
        "start":"$start","end":"$end","attendees":[],"isRecurring":false,"recurrenceCustom":false,"organizerIsMe":true,"myStatus":null$extra}"""

    @Test
    fun anEventEveryMinuteLeavesTheOthersTheirPlace() {
        val first = java.time.Instant.parse("2026-12-16T12:00:00Z")
        val minutes = (0L until 10_000L).joinToString(",") { i ->
            val at = first.plusSeconds(60 * i).toString()
            occurrence("minute", "c-work", at, at)
        }
        val events = json.decodeFromString<CalendarListEvents200Response>(
            """{"events":[$minutes,${occurrence("dentiste", "c-home", "2026-12-20T12:00:00.000Z", "2026-12-20T13:00:00.000Z")}]}""",
        ).events
        val result = AgendaSnapshotReader.snapshotEvents(events, emptyList(), now, zone)
        assertEquals(AgendaSnapshot.EVENT_LIMIT, result.size)
        assertEquals("dentiste", result.last().id)
    }
}
