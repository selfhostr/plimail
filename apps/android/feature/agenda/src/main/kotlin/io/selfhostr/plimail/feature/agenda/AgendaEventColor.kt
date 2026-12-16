package io.selfhostr.plimail.feature.agenda

import androidx.compose.ui.graphics.Color
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence

/**
 * The fixed palette of the apps (`CALENDAR_COLORS` of the contract): the only colours an event may wear of its
 * own, minus those of the user's other calendars (`Calendar.eventColors`).
 */
val CalendarColors: List<String> = listOf("#4b6bff", "#2fd17c", "#f2b033", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3")

private val Hex = Regex("^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")

/** The `#rrggbb` an event or a calendar colour is drawn with, or null when it is not a hex colour. */
private fun String?.hexOrNull(): String? = this?.trim()?.takeIf { Hex.matches(it) }

/**
 * The colour hex an occurrence is drawn in: its own (iCalendar COLOR) when it has one, else its calendar's.
 * An older server sends no `color`: the calendar's, as before.
 */
fun eventColorHex(event: Occurrence, calendar: Calendar?): String? = event.color.hexOrNull() ?: calendar?.color.hexOrNull()

/** [eventColorHex] as a colour, [fallback] when neither is one. The one call every view makes. */
fun AgendaUiState.colorOf(event: Occurrence, fallback: Color): Color = parseColor(eventColorHex(event, calendar(event.calendarId)), fallback)

/**
 * The colours an event of [calendarId] may be given, lowercase, in palette order: what the server lists
 * (`eventColors`), else (an older server) the palette minus the colours of the other calendars not ignored.
 */
fun AgendaUiState.eventColorsOf(calendarId: String): List<String> {
    val calendar = calendar(calendarId) ?: return emptyList()
    calendar.eventColors?.let { list -> return list.mapNotNull { it.hexOrNull()?.lowercase() }.distinct() }
    val taken = calendars.filter { it.id != calendarId && !it.ignored }.map { it.color.trim().lowercase() }.toSet()
    return CalendarColors.filter { it !in taken }
}

/**
 * The swatches of the editor: null first ("Couleur de l'agenda", drawn in the calendar's colour), then the
 * colours offered, the calendar's own left out since the first swatch already shows it.
 */
fun AgendaUiState.colorChoices(calendarId: String): List<String?> {
    val own = calendar(calendarId)?.color?.trim()?.lowercase()
    return listOf<String?>(null) + eventColorsOf(calendarId).filter { it != own }
}

/** The swatch [editor] has on: its colour, or the first one (null) when it has none or wears its calendar's. */
fun AgendaUiState.chosenColor(editor: EditorState): String? {
    val color = editor.color?.lowercase() ?: return null
    return color.takeIf { it in colorChoices(editor.calendarId) }
}

/** Another calendar for the event: a colour the new calendar does not offer goes back to the calendar's (null). */
fun EditorState.withCalendar(id: String, state: AgendaUiState): EditorState =
    copy(calendarId = id, color = color?.lowercase()?.takeIf { it in state.eventColorsOf(id) })
