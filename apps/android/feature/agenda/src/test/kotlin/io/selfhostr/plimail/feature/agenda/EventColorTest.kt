package io.selfhostr.plimail.feature.agenda

import androidx.compose.ui.graphics.Color
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.LocalDate

class EventColorTest {
    private val colored = EventColorFixtures.state()
    private val start = LocalDate.of(2026, 12, 3).atTime(11, 0)

    @Test
    fun `an older server without color and eventColors still decodes`() {
        assertNull(Fixtures.event("e-sport").color)
        assertNull(Fixtures.calendars.first().eventColors)
    }

    @Test
    fun `an event wears its own colour, else its calendar's`() {
        assertEquals(Color(0xFFEF5B5B), colored.colorOf(EventColorFixtures.event("e-sport"), Color.Black))
        assertEquals(Color(0xFF2FD17C), colored.colorOf(EventColorFixtures.event("e-conge"), Color.Black))
        assertEquals(Color(0xFF2FD17C), Fixtures.state().colorOf(Fixtures.event("e-sport"), Color.Black))
    }

    @Test
    fun `a colour that is not hex falls back to the calendar's`() {
        val odd = EventColorFixtures.event("e-sport").copy(color = "olive")
        assertEquals(Color(0xFF2FD17C), colored.colorOf(odd, Color.Black))
    }

    @Test
    fun `the colours offered are the server's eventColors`() {
        assertEquals(listOf("#4b6bff", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"), colored.eventColorsOf("c-work"))
        assertEquals(emptyList<String>(), colored.eventColorsOf("nope"))
    }

    @Test
    fun `an older server gets the palette minus the other calendars' colours`() {
        assertEquals(listOf("#4b6bff", "#2fd17c", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"), Fixtures.state().eventColorsOf("c-home"))
    }

    @Test
    fun `the swatches start with the calendar's colour and leave its own out`() {
        assertEquals(listOf(null, "#4b6bff", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"), colored.colorChoices("c-home"))
        assertEquals(listOf(null, "#4b6bff", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"), colored.colorChoices("c-work"))
    }

    @Test
    fun `the swatch on is the event's colour, or the calendar's for its own or an unknown one`() {
        val e = EditorState(calendarId = "c-home", start = start, end = start.plusHours(1))
        assertNull(colored.chosenColor(e))
        assertEquals("#ef5b5b", colored.chosenColor(e.copy(color = "#EF5B5B")))
        assertNull(colored.chosenColor(e.copy(color = "#2fd17c")))
        assertNull(colored.chosenColor(e.copy(color = "#808000")))
    }

    @Test
    fun `another calendar keeps a colour it offers and drops one it does not`() {
        val e = EditorState(calendarId = "c-home", start = start, end = start.plusHours(1), color = "#ef5b5b")
        assertEquals("#ef5b5b", e.withCalendar("c-work", colored).color)
        val green = e.copy(color = "#2fd17c")
        assertNull(green.withCalendar("c-work", colored).color)
        assertEquals("c-work", green.withCalendar("c-work", colored).calendarId)
    }
}
