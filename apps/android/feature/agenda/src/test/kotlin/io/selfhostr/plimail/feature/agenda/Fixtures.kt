package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.network.PlimailHttp
import java.time.ZoneId
import java.time.ZonedDateTime

/** Wednesday 3 December 2026, 10:15 in Zurich: the day of the mockup. */
object Fixtures {
    val zone: ZoneId = ZoneId.of("Europe/Zurich")
    val now: ZonedDateTime = ZonedDateTime.of(2026, 12, 3, 10, 15, 0, 0, zone)
    val clock = AgendaClock { now }

    const val CALENDARS = """[
      {"id":"c-work","accountId":"a1","accountName":"Travail","name":"Bureau","serverName":"Bureau","ignored":false,"color":"#7da9ff","visible":true,"readOnly":false,"displayName":null},
      {"id":"c-team","accountId":"a1","accountName":"Travail","name":"Équipe","serverName":"Équipe","ignored":false,"color":"#f2b033","visible":true,"readOnly":true},
      {"id":"c-home","accountId":"a2","accountName":"Personnel","name":"Perso","serverName":"Perso","ignored":false,"color":"#2fd17c","visible":true,"readOnly":false,"displayName":"Maison"}
    ]"""

    private fun occ(
        id: String,
        calendar: String,
        summary: String,
        start: String,
        end: String,
        extra: String = "",
    ) = """{"id":"$id","eventId":"${id.substringBefore(':')}","calendarId":"$calendar","readOnly":false,"summary":"$summary",
        "allDay":${start.length == 10},"start":"$start","end":"$end","attendees":[],"isRecurring":false,"recurrenceCustom":false,
        "organizerIsMe":true,"myStatus":null$extra}"""

    val EVENTS = """{"events":[
      ${occ("e-sport", "c-home", "Sport", "2026-12-03T17:30:00.000Z", "2026-12-03T18:30:00.000Z")},
      ${occ("e-hebdo:2026-12-03T09:00:00", "c-work", "Point hebdo", "2026-12-03T08:00:00.000Z", "2026-12-03T08:30:00.000Z",
        ""","location":"Visio","isRecurring":true,"recurrenceId":"2026-12-03T09:00:00","recurrence":{"freq":"WEEKLY","interval":1},"reminderMinutes":10""")},
      ${occ("e-jeudi", "c-team", "Réunion de jeudi (déplacée)", "2026-12-03T13:00:00.000Z", "2026-12-03T14:00:00.000Z",
        ""","location":"Salle 2","organizerIsMe":false,"myStatus":"NEEDS-ACTION","organizer":{"name":"Ann Martin","email":"ann@exemple.ch"},
        "attendees":[{"name":"Ann Martin","email":"ann@exemple.ch","status":"ACCEPTED"},{"email":"alice@exemple.ch","status":"NEEDS-ACTION"}]""")},
      ${occ("e-hebdo:2026-12-10T09:00:00", "c-work", "Point hebdo", "2026-12-10T08:00:00.000Z", "2026-12-10T08:30:00.000Z",
        ""","isRecurring":true,"recurrenceId":"2026-12-10T09:00:00","recurrence":{"freq":"WEEKLY","interval":1}""")},
      ${occ("e-conge", "c-home", "Congé", "2026-12-07", "2026-12-09")},
      ${occ("e-dentiste", "c-home", "Dentiste", "2026-12-01T07:00:00.000Z", "2026-12-01T08:00:00.000Z")}
    ]}"""

    private fun invite(key: String, summary: String, start: String, end: String, calendar: String?, extra: String = "") =
        """{"key":"$key","uid":"$key","recurrenceId":null,"sequence":0,"source":"calendar","status":"NEEDS-ACTION","answeredAt":null,
        "summary":"$summary","location":null,"description":null,"allDay":false,"start":"$start","end":"$end","timezone":"Europe/Zurich",
        "isRecurring":false,"organizer":{"name":"Ann Martin","email":"ann@exemple.ch"},"invitedAs":"alice@exemple.ch","messageId":null,
        "messageIds":[],"accountId":null,"accountEmail":null,"accountName":null,"eventId":null,"calendarId":${calendar?.let { "\"$it\"" } ?: "null"},
        "readOnly":false,"verified":true,"conflicts":[]$extra}"""

    val INVITATIONS = """{"invitations":[
      ${invite("uid-1", "Revue de sprint", "2026-12-04T09:00:00.000Z", "2026-12-04T10:00:00.000Z", null,
        ""","conflicts":[{"summary":"Dentiste","start":"2026-12-04T09:00:00.000Z","end":"2026-12-04T09:30:00.000Z"}]""")},
      ${invite("uid-2", "Déjeuner d'équipe", "2026-12-08T11:30:00.000Z", "2026-12-08T13:00:00.000Z", "c-work")}
    ],"answered":[]}"""

    val calendars: List<Calendar> = PlimailHttp.json.decodeFromString(CALENDARS)
    val events: List<Occurrence> = PlimailHttp.json.decodeFromString<io.selfhostr.plimail.api.models.CalendarListEvents200Response>(EVENTS).events

    val invitations: List<io.selfhostr.plimail.api.models.PendingInvitation> =
        PlimailHttp.json.decodeFromString<io.selfhostr.plimail.api.models.CalendarListInvitations200Response>(INVITATIONS).invitations

    fun event(id: String): Occurrence = events.first { it.id == id }

    fun state(): AgendaUiState =
        AgendaUiState(today = now.toLocalDate(), zone = zone, calendars = calendars, events = events, now = now.toLocalDateTime())
}
