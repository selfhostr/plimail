package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.appLocale
import io.selfhostr.plimail.core.ui.clockText
import androidx.compose.ui.graphics.Color
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.api.models.SharedWithMe
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.TemporalAdjusters

/** The time of the device, injected so the tests pick "today". */
fun interface AgendaClock {
    fun now(): ZonedDateTime
}

/**
 * How the days are shown, as on the iOS app: [Day], [ThreeDays], [Month] and [Year] are one chain a pinch moves
 * along (closing the fingers towards the year, opening them towards the day); [List] is the coming days, apart.
 */
enum class AgendaView { Day, ThreeDays, Month, Year, List }

/** `this` edits one occurrence of a series, `all` the whole series (`calendar.updateEvent`). */
enum class EditScope(val wire: String) { This("this"), All("all") }

/** The simple repeats the phone writes; anything else is kept as it is (`recurrenceCustom`). */
enum class Repeat { None, Daily, Weekly, Monthly, Yearly }

/** Minutes before the start, as the web offers them. */
val ReminderChoices: List<Int> = listOf(0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080)

/** The most reminders an event takes (`calendar.setEventReminders`). */
const val MaxReminders = 5

/** One reminder of the editor: minutes before the start, or a fixed instant (kept as the server wrote it). */
sealed interface EventReminder {
    data class Before(val minutes: Int) : EventReminder
    data class At(val instant: String) : EventReminder
}

/** The answers to an invitation (`calendar.replyEvent`). */
enum class Answer(val wire: String) { Accepted("ACCEPTED"), Tentative("TENTATIVE"), Declined("DECLINED") }


/** The days a range of the agenda shows, `end` included. */
data class DayRange(val start: LocalDate, val end: LocalDate) {
    operator fun contains(other: DayRange) = !other.start.isBefore(start) && !other.end.isAfter(end)
}

fun LocalDate.weekStart(): LocalDate = with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))

fun LocalDate.weekDays(): List<LocalDate> = weekStart().let { s -> (0L until 7L).map { s.plusDays(it) } }

/** The 6 weeks of the month grid around the month of this day, Monday first. */
fun LocalDate.monthGrid(): List<LocalDate> {
    val first = withDayOfMonth(1).weekStart()
    return (0L until 42L).map { first.plusDays(it) }
}

/** The days [view] shows around [selected] (or [visibleMonth]), with the ones a swipe brings in; null: no events needed. */
fun neededRange(view: AgendaView, selected: LocalDate, visibleMonth: LocalDate = selected.withDayOfMonth(1)): DayRange? = when (view) {
    AgendaView.Day -> DayRange(selected.minusDays(1), selected.plusDays(1))
    AgendaView.ThreeDays -> DayRange(selected.minusDays(3), selected.plusDays(5))
    AgendaView.Month -> visibleMonth.monthGrid().let { DayRange(it.first(), it.last()) }
    AgendaView.Year -> null
    AgendaView.List -> DayRange(selected, selected.plusDays(ListDays - 1L))
}

/** The range fetched for [view]: the month grid around it as well, so moving a day or a week rarely reloads. */
fun fetchRange(view: AgendaView, selected: LocalDate, visibleMonth: LocalDate = selected.withDayOfMonth(1)): DayRange {
    val anchor = if (view == AgendaView.Month || view == AgendaView.Year) visibleMonth else selected
    val grid = anchor.monthGrid()
    val needed = neededRange(view, selected, visibleMonth) ?: DayRange(grid.first(), grid.last())
    return DayRange(minOf(grid.first(), needed.start), maxOf(grid.last(), needed.end))
}

const val ListDays = 30

/** The first day of an occurrence, in [zone] for a timed one. */
fun Occurrence.startDate(zone: ZoneId): LocalDate =
    if (allDay) LocalDate.parse(start.take(10)) else Instant.parse(start).atZone(zone).toLocalDate()

/** The last day it covers (an all-day `end` is exclusive, a timed one ending at midnight ends the day before). */
fun Occurrence.endDate(zone: ZoneId): LocalDate {
    if (allDay) return LocalDate.parse(end.take(10)).minusDays(1).coerceAtLeast(startDate(zone))
    val s = Instant.parse(start)
    val e = Instant.parse(end)
    if (!e.isAfter(s)) return startDate(zone)
    return e.minusNanos(1).atZone(zone).toLocalDate()
}

fun Occurrence.covers(day: LocalDate, zone: ZoneId): Boolean = !day.isBefore(startDate(zone)) && !day.isAfter(endDate(zone))

fun Occurrence.startTime(zone: ZoneId): ZonedDateTime? = if (allDay) null else Instant.parse(start).atZone(zone)

fun Occurrence.endTime(zone: ZoneId): ZonedDateTime? = if (allDay) null else Instant.parse(end).atZone(zone)

/** Someone else invited the user and they have not answered yet: the card shows the three buttons. */
val Occurrence.awaitsAnswer: Boolean get() = !organizerIsMe && myStatus == "NEEDS-ACTION" && status != "CANCELLED"

/** The events of [day], all-day first, then by start. */
fun List<Occurrence>.on(day: LocalDate, zone: ZoneId): List<Occurrence> = filter { it.covers(day, zone) }.sortedWith(ByDayOrder)

private val ByDayOrder = compareBy<Occurrence>({ !it.allDay }, { it.start }, { it.summary })

/** What [on] says of each day from [first] to [last], worked out once: the dates of an event are read a single time. */
fun List<Occurrence>.byDay(first: LocalDate, last: LocalDate, zone: ZoneId): Map<LocalDate, List<Occurrence>> {
    val days = HashMap<LocalDate, MutableList<Occurrence>>()
    sortedWith(ByDayOrder).forEach { event ->
        var day = maxOf(event.startDate(zone), first)
        val end = minOf(event.endDate(zone), last)
        while (!day.isAfter(end)) {
            days.getOrPut(day) { mutableListOf() }.add(event)
            day = day.plusDays(1)
        }
    }
    return days
}

/** [byDay] from the first event to the last. */
internal fun List<Occurrence>.byDay(zone: ZoneId): Map<LocalDate, List<Occurrence>> =
    if (isEmpty()) emptyMap() else byDay(minOf { it.startDate(zone) }, maxOf { it.endDate(zone) }, zone)

private val dayMonthFormat get() = dateFormat("EEEE d MMMM")
private val dayMonthYearFormat get() = dateFormat("EEEE d MMMM yyyy")
private val monthFormat get() = dateFormat("LLLL")
private val monthYearFormat get() = dateFormat("LLLL yyyy")
private val shortDateFormat get() = dateFormat("EEE d MMM yyyy")

fun String.capitalized(): String = replaceFirstChar { it.titlecase(appLocale()) }

/** "Décembre", with the year when it is not the current one. */
fun monthTitle(day: LocalDate, today: LocalDate): String =
    (if (day.year == today.year) monthFormat else monthYearFormat).format(day).capitalized()

/** "Mercredi 3 décembre", with the year when it is not the current one. */
fun dayTitle(day: LocalDate, today: LocalDate): String =
    (if (day.year == today.year) dayMonthFormat else dayMonthYearFormat).format(day).capitalized()

fun shortDate(day: LocalDate): String = shortDateFormat.format(day).capitalized()

/** "09:30", or "9:30 AM" when [h24] is off: the user's clock (Réglages > Apparence > Format de l'heure). */
fun formatTime(time: LocalTime, h24: Boolean = true): String = clockText(time, h24)

/** "L M M J V S D": the first letter of each day of the week. */
fun dayLetter(day: LocalDate): String =
    day.dayOfWeek.getDisplayName(java.time.format.TextStyle.NARROW_STANDALONE, appLocale()).uppercase(appLocale())

/** "09:00 – 09:30", or null for an all-day event (the screen says "Toute la journée"); [h24] as [formatTime]. */
fun Occurrence.timeRange(zone: ZoneId, h24: Boolean = true): String? {
    val s = startTime(zone) ?: return null
    val e = endTime(zone) ?: return null
    val sameDay = s.toLocalDate() == e.toLocalDate() || (e.toLocalTime() == LocalTime.MIDNIGHT && s.toLocalDate().plusDays(1) == e.toLocalDate())
    return if (sameDay) {
        "${formatTime(s.toLocalTime(), h24)} – ${formatTime(e.toLocalTime(), h24)}"
    } else {
        "${shortDate(s.toLocalDate())} ${formatTime(s.toLocalTime(), h24)} – ${shortDate(e.toLocalDate())} ${formatTime(e.toLocalTime(), h24)}"
    }
}

/** `#rrggbb` (or `#rgb`) of a calendar to a colour; [fallback] when it is not one. */
fun parseColor(hex: String?, fallback: Color): Color {
    val h = hex?.trim()?.removePrefix("#") ?: return fallback
    val full = when (h.length) {
        3 -> h.map { "$it$it" }.joinToString("")
        6 -> h
        8 -> h.substring(0, 6)
        else -> return fallback
    }
    return full.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: fallback
}

val Calendar.label: String get() = displayName?.takeIf { it.isNotBlank() } ?: name

/** The fields of the editor (create, or edit an existing event). */
data class EditorState(
    val occurrence: Occurrence? = null,
    val scope: EditScope = EditScope.All,
    val calendarId: String = "",
    val title: String = "",
    val allDay: Boolean = false,
    val start: LocalDateTime,
    val end: LocalDateTime,
    val repeat: Repeat = Repeat.None,
    /** The series has a rule the phone cannot write: the repeat is shown, not editable. */
    val customRepeat: Boolean = false,
    val reminders: List<EventReminder> = emptyList(),
    val location: String = "",
    val notes: String = "",
    val attendees: List<String> = emptyList(),
    val attendeeInput: String = "",
    val saving: Boolean = false,
    val error: AgendaError? = null,
    /** The event was deleted from its first account, and is not known to be on the other one ([error] says why). */
    val removed: Removed? = null,
    val attendeeError: Boolean = false,
    /** The event's own colour (`#rrggbb`), or null: it wears its calendar's. */
    val color: String? = null,
    /** Which opening of the editor this is: what ends late (a save, a read) touches only the one it was started for. */
    val key: Int = 0,
) {
    val isNew: Boolean get() = occurrence == null

    /** An all-day event ends at least on its first day; a timed one at or after its start. */
    val datesValid: Boolean get() = if (allDay) !end.toLocalDate().isBefore(start.toLocalDate()) else !end.isBefore(start)
}

/**
 * What went wrong, in words by the screen. [EventUnchecked] and [AnswerUnchecked]: sent before without an answer, and the
 * server cannot be asked whether it arrived; [EventCannotTell]: it answers, but cannot say.
 */
enum class AgendaError { Load, Network, Save, ReadOnly, Conflict, WritesOff, Dates, ColorUnavailable, WorkingHours, TooMany, EventUnchecked, EventCannotTell, EventNoAnswer, EventDeleted, AnswerUnchecked, AnswerBusy }

/**
 * What the person must know of the [event] (its title) once the screen that wrote it is gone. Kept apart from
 * [AgendaUiState.error], which each reading of the events clears: it stays until it is dismissed.
 */
data class AgendaNotice(
    val kind: Kind,
    val event: String,
    /** The record of the move it tells about, which opens the event again ([io.selfhostr.plimail.core.auth.KeptMoves]). */
    val move: String? = null,
) {
    /** With what to do of the event, rather than only a cross. */
    val lost: Boolean get() = move != null && (kind == Kind.Removed || kind == Kind.RemovedUnsure)

    enum class Kind {
        /** Written, but the mail to the guests or the organizer did not go. */
        GuestsUntold,

        /** Written, and the server does not know whether that mail went (`check_sent`). */
        GuestsUnsure,

        /** The save failed after its form was closed: nothing changed. */
        SaveFailed,

        /** The same, and it may have been done, or a part of it. */
        SaveUnsure,

        /** The event was deleted from its first account, and could not be created on the other one. */
        Removed,

        /** The same, and its creation there had no answer. */
        RemovedUnsure,

        /** The event was to go to another account, and is still on its first one. */
        Untouched,

        /** The event is in no calendar yet, and goes to the one chosen by itself. */
        UnderWay,
    }
}

/** What an answer says of the mail that goes with a write that succeeded: null when there is nothing to say. */
internal fun mailFailure(inviteError: String?, inviteErrorCode: String?): AgendaNotice.Kind? = when {
    inviteErrorCode == "check_sent" -> AgendaNotice.Kind.GuestsUnsure
    inviteError != null || inviteErrorCode != null -> AgendaNotice.Kind.GuestsUntold
    else -> null
}

/** A question asked before an edit or a delete of a repeated event (which part of the series), or the confirmation of a delete. */
sealed interface Prompt {
    data object EditScope : Prompt
    data object DeleteScope : Prompt
    data object ConfirmDelete : Prompt
}

/**
 * A change shown at once but not sent yet: the snackbar offers "Annuler" for a few seconds, and only then does the
 * call go out. That makes the undo exact, even for a series or an event with guests (a recreated event would be
 * another event, with a new invitation).
 */
sealed interface PendingChange {
    data class Delete(val event: Occurrence, val scope: EditScope) : PendingChange
    data class Reply(val event: Occurrence, val answer: Answer, val previous: String?) : PendingChange
}

/** The view chosen last time, kept on the phone. */
interface AgendaViewStore {
    var view: AgendaView

    /** Invitations put off with "Plus tard": their key and until when (epoch milliseconds). */
    var later: Map<String, Long>
        get() = emptyMap()
        set(_) {}
}

class InMemoryAgendaViewStore(
    override var view: AgendaView = AgendaView.Day,
    override var later: Map<String, Long> = emptyMap(),
) : AgendaViewStore

data class AgendaUiState(
    val today: LocalDate,
    val zone: ZoneId,
    val selected: LocalDate = today,
    val view: AgendaView = AgendaView.Day,
    /** The month at the top of the month view, its first day. */
    val visibleMonth: LocalDate = selected.withDayOfMonth(1),
    /** The year at the top of the year view. */
    val visibleYear: Int = visibleMonth.year,
    /** The view the list button goes back to. */
    val gridView: AgendaView = if (view == AgendaView.List) AgendaView.Day else view,
    /** The time on the device, for the line across today; moved by the screen every minute. */
    val now: LocalDateTime = today.atTime(12, 0),
    /** Bumped by "Aujourd'hui": the views scroll back to today and the current hour. */
    val scrollRequest: Int = 0,
    val invitations: List<PendingInvitation> = emptyList(),
    /** The keys of the invitations put off with "Plus tard", still waiting. */
    val later: Set<String> = emptySet(),
    val showInvitations: Boolean = false,
    /** The key of the invitation whose answer is on its way. */
    val answering: String? = null,
    val calendars: List<Calendar> = emptyList(),
    val events: List<Occurrence> = emptyList(),
    /** [events] filed by day, once for all the views. */
    val days: Map<LocalDate, List<Occurrence>> = events.byDay(zone),
    /** The days known around the ones on screen, without a gap. */
    val loaded: DayRange? = null,
    val loading: Boolean = false,
    /** The server did not give the days on screen again: they are those the phone has. */
    val stale: Boolean = false,
    val syncing: Boolean = false,
    val error: AgendaError? = null,
    val notices: List<AgendaNotice> = emptyList(),
    val showCalendars: Boolean = false,
    /** The calendars others share with the user, accepted or to accept; read when the Agendas sheet opens. */
    val shares: List<SharedWithMe> = emptyList(),
    val detail: Occurrence? = null,
    val editor: EditorState? = null,
    val prompt: Prompt? = null,
    val pending: PendingChange? = null,
    val busy: Boolean = false,
    /** Outside them the hour grid is shaded; the default until the stored value is read. */
    val workingHours: WorkingHours = WorkingHours.Default,
) {
    private val byId = calendars.associateBy { it.id }

    fun calendar(id: String): Calendar? = byId[id]

    val writableCalendars: List<Calendar> get() = calendars.filter { !it.readOnly && !it.ignored }

    val canCreate: Boolean get() = writableCalendars.isNotEmpty()

    /** Whether today is on screen (iOS `todayInView`): the "Aujourd'hui" button shows only when it is not. */
    val todayInView: Boolean get() = when (view) {
        AgendaView.Day -> selected == today
        AgendaView.ThreeDays -> !today.isBefore(selected) && today.isBefore(selected.plusDays(3))
        AgendaView.Month -> visibleMonth.year == today.year && visibleMonth.month == today.month
        AgendaView.Year -> visibleYear == today.year
        // The list starts on today.
        AgendaView.List -> true
    }

    /** The number on the bell and on the tab (iOS 0.1.17): every invitation waiting for an answer, nothing else. */
    val bellCount: Int get() = invitations.size
}
