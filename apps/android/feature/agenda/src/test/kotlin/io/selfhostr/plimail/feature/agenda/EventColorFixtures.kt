package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.network.PlimailHttp

/** The fixtures of the mockup as a server with event colours answers them (`eventColors`, `Occurrence.color`). */
object EventColorFixtures {
    // Bureau #7da9ff (not a palette colour), Équipe #f2b033, Maison #2fd17c: the palette minus the others' colours.
    val CALENDARS: String = Fixtures.CALENDARS
        .replace(""""displayName":null}""", """"displayName":null,"eventColors":["#4b6bff","#ef5b5b","#a36bff","#2cc4d6","#ff7ab8","#c9cdd3"]}""")
        .replace(""""readOnly":true}""", """"readOnly":true,"eventColors":["#4b6bff","#f2b033","#ef5b5b","#a36bff","#2cc4d6","#ff7ab8","#c9cdd3"]}""")
        .replace(""""displayName":"Maison"}""", """"displayName":"Maison","eventColors":["#4b6bff","#2fd17c","#ef5b5b","#a36bff","#2cc4d6","#ff7ab8","#c9cdd3"]}""")

    /** Sport wears red, the Point hebdo of the 3rd purple; the others their calendar's. */
    val EVENTS: String = Fixtures.EVENTS
        .replace(""""summary":"Sport",""", """"summary":"Sport","color":"#ef5b5b",""")
        .replaceFirst(""""summary":"Point hebdo",""", """"summary":"Point hebdo","color":"#a36bff",""")

    val calendars: List<Calendar> = PlimailHttp.json.decodeFromString(CALENDARS)
    val events: List<Occurrence> = PlimailHttp.json.decodeFromString<CalendarListEvents200Response>(EVENTS).events

    fun event(id: String): Occurrence = events.first { it.id == id }

    fun state(): AgendaUiState = Fixtures.state().copy(calendars = calendars, events = events, days = events.byDay(Fixtures.zone))
}
