package io.selfhostr.plimail.feature.agenda

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CalendarDeleteEventRequest
import io.selfhostr.plimail.api.models.CalendarReplyEventRequest
import io.selfhostr.plimail.api.models.CalendarUpdateCalendarRequest
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.CreateEventBodyAttendeesInner
import io.selfhostr.plimail.api.models.CreateEventBodyRecurrence
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.UpdateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBodyRecurrence
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.temporal.ChronoUnit
import javax.inject.Inject

/** How long the "Annuler" snackbar stays. */
private const val DefaultUndoWindowMs = 5_000L

private val EmailRegex = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

@HiltViewModel
class AgendaViewModel @Inject constructor(
    private val api: CalendarApi,
    private val clock: AgendaClock,
    private val viewStore: AgendaViewStore,
) : ViewModel() {
    private val _state = MutableStateFlow(
        clock.now().let { AgendaUiState(today = it.toLocalDate(), zone = it.zone, view = viewStore.view) },
    )
    val state: StateFlow<AgendaUiState> = _state.asStateFlow()

    /** The editor as it opened, to send only what changed. */
    private var initialEditor: EditorState? = null
    private var loadJob: Job? = null
    private var pendingJob: Job? = null

    /** Tests stretch it: runTest's virtual clock would otherwise run the window out at once. */
    internal var undoWindowMs = DefaultUndoWindowMs

    init {
        refresh()
    }

    // ---- Days and views -------------------------------------------------------------------------------

    fun select(day: LocalDate) {
        _state.update { it.copy(selected = day) }
        ensureLoaded()
    }

    /** "Aujourd'hui": back to the current day (which may have changed since the screen opened). */
    fun today() {
        val now = clock.now().toLocalDate()
        _state.update { it.copy(today = now) }
        select(now)
    }

    fun setView(view: AgendaView) {
        viewStore.view = view
        _state.update { it.copy(view = view) }
        ensureLoaded()
    }

    /** Previous or next week, month, or 30 days, depending on the view. */
    fun shift(forward: Boolean) {
        val s = _state.value
        val sign = if (forward) 1L else -1L
        select(
            when (s.view) {
                AgendaView.Week -> s.selected.plusWeeks(sign)
                AgendaView.Month -> s.selected.plusMonths(sign)
                AgendaView.List -> s.selected.plusDays(sign * ListDays)
            },
        )
    }

    private fun ensureLoaded() {
        val s = _state.value
        val loaded = s.loaded
        if (loaded == null || neededRange(s.view, s.selected) !in loaded) loadEvents()
    }

    // ---- Loading ----------------------------------------------------------------------------------------

    /** Calendars and events. */
    fun refresh() {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val calendars = api.calendarListCalendars().bodyOrThrow()
                _state.update { it.copy(calendars = calendars) }
                fetchEvents()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = loadError(e)) }
            }
        }
    }

    private fun loadEvents() {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                fetchEvents()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = loadError(e)) }
            }
        }
    }

    private suspend fun fetchEvents() {
        val s = _state.value
        val range = fetchRange(s.view, s.selected)
        val from = range.start.atStartOfDay(s.zone).toInstant().toString()
        val to = range.end.plusDays(1).atStartOfDay(s.zone).toInstant().toString()
        val loaded = api.calendarListEvents(from, to, s.zone.id).bodyOrThrow().events
        _state.update { st ->
            // What is waiting to be deleted stays hidden, and what is waiting to be answered keeps its answer.
            val events = loaded.applying(st.pending)
            st.copy(
                events = events,
                loaded = range,
                loading = false,
                detail = st.detail?.let { d -> events.firstOrNull { it.id == d.id } ?: d },
            )
        }
    }

    /** "Synchroniser": every calendar account against its CalDAV server, then a reload. */
    fun sync() {
        if (_state.value.syncing) return
        viewModelScope.launch {
            _state.update { it.copy(syncing = true, error = null) }
            try {
                api.calendarListAccounts().bodyOrThrow().forEach { api.calendarSyncAccount(it.id).bodyOrThrow() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = loadError(e)) }
            }
            _state.update { it.copy(syncing = false) }
            refresh()
        }
    }

    fun dismissError() = _state.update { it.copy(error = null) }

    // ---- Calendars --------------------------------------------------------------------------------------

    fun showCalendars(show: Boolean) = _state.update { it.copy(showCalendars = show) }

    /** Shows or hides a calendar: the server only lists the events of the visible ones. */
    fun toggleCalendar(id: String) {
        val calendar = _state.value.calendar(id) ?: return
        val visible = !calendar.visible
        _state.update { s -> s.copy(calendars = s.calendars.map { if (it.id == id) it.copy(visible = visible) else it }) }
        viewModelScope.launch {
            try {
                api.calendarUpdateCalendar(id, CalendarUpdateCalendarRequest(visible = visible)).bodyOrThrow()
                fetchEvents()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { s ->
                    s.copy(
                        calendars = s.calendars.map { if (it.id == id) it.copy(visible = !visible) else it },
                        error = writeError(e),
                    )
                }
            }
        }
    }

    // ---- Detail and answers -----------------------------------------------------------------------------

    fun open(event: Occurrence) = _state.update { it.copy(detail = event) }

    fun closeDetail() = _state.update { it.copy(detail = null, prompt = null) }

    /** Shown at once; the reply goes out when the "Annuler" snackbar goes away. */
    fun answer(event: Occurrence, answer: Answer) {
        commitPending()
        val previous = event.myStatus
        val change = PendingChange.Reply(event, answer, previous)
        _state.update { s -> s.copy(error = null, pending = change).let { it.copy(events = it.events.applying(change), detail = it.detail?.applying(change)) } }
        schedule()
    }

    // ---- Delete and undo --------------------------------------------------------------------------------

    /** "Supprimer": asks which part of a repeated event, or a confirmation; the delete itself comes with an undo snackbar. */
    fun askDelete() {
        val event = _state.value.detail ?: return
        _state.update { it.copy(prompt = if (event.isRecurring && event.recurrenceId != null) Prompt.DeleteScope else Prompt.ConfirmDelete) }
    }

    fun dismissPrompt() = _state.update { it.copy(prompt = null) }

    fun delete(scope: EditScope) {
        val event = _state.value.detail ?: return
        commitPending()
        val change = PendingChange.Delete(event, scope)
        _state.update { s -> s.copy(prompt = null, error = null, detail = null, pending = change, events = s.events.applying(change)) }
        schedule()
    }

    private fun schedule() {
        pendingJob?.cancel()
        pendingJob = viewModelScope.launch {
            delay(undoWindowMs)
            commitPending()
        }
    }

    /** "Annuler": nothing was sent, so the event or the answer simply comes back. */
    fun undo() {
        val change = _state.value.pending ?: return
        pendingJob?.cancel()
        _state.update { s ->
            val restored = when (change) {
                is PendingChange.Delete -> (s.events + change.event).distinctBy { it.id }
                is PendingChange.Reply -> s.events.map { o -> if (o.eventId == change.event.eventId) o.copy(myStatus = change.previous) else o }
            }
            s.copy(pending = null, events = restored)
        }
    }

    /** Sends the waiting change now: the window is over, or another change (or leaving the screen) comes first. */
    fun commitPending() {
        val change = _state.value.pending ?: return
        pendingJob?.cancel()
        _state.update { it.copy(pending = null) }
        // Not in viewModelScope's current job: a later change must not cancel a call already on its way.
        viewModelScope.launch {
            try {
                when (change) {
                    is PendingChange.Delete -> sendDelete(change)
                    is PendingChange.Reply -> sendReply(change)
                }
                fetchEvents()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The screen showed the change as done: put it back as the server has it, then say what failed.
                try {
                    fetchEvents()
                } catch (reload: CancellationException) {
                    throw reload
                } catch (_: Exception) {
                    _state.update { it.copy(loading = false) }
                }
                _state.update { it.copy(error = writeError(e)) }
            }
        }
    }

    private suspend fun sendReply(change: PendingChange.Reply) {
        api.calendarReplyEvent(
            change.event.eventId,
            CalendarReplyEventRequest(status = CalendarReplyEventRequest.Status.valueOf(change.answer.wire), timezone = _state.value.zone.id),
        ).bodyOrThrow()
    }

    private suspend fun sendDelete(change: PendingChange.Delete) {
        val one = change.scope == EditScope.This
        api.calendarDeleteEvent(
            change.event.eventId,
            CalendarDeleteEventRequest(timezone = _state.value.zone.id),
            scope = change.scope.wire,
            recurrenceId = if (one) change.event.recurrenceId else null,
        ).bodyOrThrow()
    }

    private fun List<Occurrence>.applying(change: PendingChange?): List<Occurrence> = when (change) {
        null -> this
        is PendingChange.Delete -> filterNot { if (change.scope == EditScope.This) it.id == change.event.id else it.eventId == change.event.eventId }
        is PendingChange.Reply -> map { it.applying(change) }
    }

    private fun Occurrence.applying(change: PendingChange.Reply): Occurrence =
        if (eventId == change.event.eventId) copy(myStatus = change.answer.wire) else this

    // ---- Editor -----------------------------------------------------------------------------------------

    /** The "+" button: a one-hour event on the selected day, at the next hour when it is today. */
    fun newEvent() {
        val s = _state.value
        val now = clock.now()
        val start = if (s.selected == now.toLocalDate()) {
            now.toLocalDateTime().truncatedTo(ChronoUnit.HOURS).plusHours(1)
        } else {
            s.selected.atTime(9, 0)
        }
        val calendar = s.writableCalendars.firstOrNull { it.visible } ?: s.writableCalendars.firstOrNull()
        val editor = EditorState(calendarId = calendar?.id.orEmpty(), start = start, end = start.plusHours(1))
        initialEditor = editor
        _state.update { it.copy(editor = editor) }
    }

    /** "Modifier": asks for the scope of a repeated event first. */
    fun askEdit() {
        val event = _state.value.detail ?: return
        if (event.isRecurring && event.recurrenceId != null) _state.update { it.copy(prompt = Prompt.EditScope) } else edit(EditScope.All)
    }

    fun edit(scope: EditScope) {
        val s = _state.value
        val event = s.detail ?: return
        val zone = s.zone
        val start: LocalDateTime
        val end: LocalDateTime
        if (event.allDay) {
            start = event.startDate(zone).atStartOfDay()
            end = event.endDate(zone).atStartOfDay()
        } else {
            start = Instant.parse(event.start).atZone(zone).toLocalDateTime()
            end = Instant.parse(event.end).atZone(zone).toLocalDateTime()
        }
        val rule = event.recurrence
        val simple = rule != null && rule.interval == 1 && rule.count == null && rule.until == null && !event.recurrenceCustom
        val repeat = if (!simple || rule == null) Repeat.None else Repeat.valueOf(rule.freq.name.lowercase().replaceFirstChar { it.uppercase() })
        val editor = EditorState(
            occurrence = event,
            scope = scope,
            calendarId = event.calendarId,
            title = event.summary,
            allDay = event.allDay,
            start = start,
            end = end,
            repeat = repeat,
            customRepeat = event.isRecurring && !simple,
            reminder = event.reminderMinutes,
            location = event.location.orEmpty(),
            notes = event.description.orEmpty(),
            attendees = event.attendees.mapNotNull { it.email },
        )
        initialEditor = editor
        _state.update { it.copy(prompt = null, editor = editor) }
    }

    fun closeEditor() {
        initialEditor = null
        _state.update { it.copy(editor = null) }
    }

    fun updateEditor(change: (EditorState) -> EditorState) =
        _state.update { s -> s.editor?.let { s.copy(editor = change(it).copy(error = null)) } ?: s }

    fun setStart(value: LocalDateTime) = updateEditor { e ->
        // Moving the start keeps the length, like every calendar app.
        val length = java.time.Duration.between(e.start, e.end)
        e.copy(start = value, end = value.plus(length))
    }

    fun setAllDay(allDay: Boolean) = updateEditor { e ->
        if (allDay) {
            e.copy(allDay = true)
        } else {
            val start = e.start.toLocalDate().atTime(LocalTime.of(9, 0))
            e.copy(allDay = false, start = start, end = start.plusHours(1))
        }
    }

    fun onAttendeeInput(value: String) = updateEditor { it.copy(attendeeInput = value, attendeeError = false) }

    /** Adds the typed address; false (and the field flagged) when it is not one. */
    fun addAttendee(): Boolean {
        val e = _state.value.editor ?: return false
        val email = e.attendeeInput.trim().lowercase()
        if (email.isEmpty()) return true
        if (!EmailRegex.matches(email)) {
            _state.update { s -> s.copy(editor = e.copy(attendeeError = true)) }
            return false
        }
        val list = if (email in e.attendees) e.attendees else e.attendees + email
        _state.update { s -> s.copy(editor = e.copy(attendees = list, attendeeInput = "", attendeeError = false)) }
        return true
    }

    fun removeAttendee(email: String) = updateEditor { it.copy(attendees = it.attendees - email) }

    fun save() {
        if (!addAttendee()) return
        val e = _state.value.editor ?: return
        if (e.saving) return
        if (!e.datesValid) {
            _state.update { s -> s.copy(editor = e.copy(error = AgendaError.Dates)) }
            return
        }
        _state.update { s -> s.copy(editor = e.copy(saving = true, error = null)) }
        viewModelScope.launch {
            try {
                val occurrence = e.occurrence
                if (occurrence == null) create(e) else update(occurrence, e)
                initialEditor = null
                _state.update { s ->
                    val target = e.start.toLocalDate()
                    s.copy(editor = null, detail = null, selected = if (occurrence == null) target else s.selected)
                }
                fetchEvents()
            } catch (ex: CancellationException) {
                throw ex
            } catch (ex: Exception) {
                _state.update { s -> s.copy(editor = s.editor?.copy(saving = false, error = writeError(ex))) }
                if (ex is ApiException && ex.status == 409) loadEvents()
            }
        }
    }

    private fun wireDates(e: EditorState): Pair<String, String> {
        val zone = _state.value.zone
        return if (e.allDay) {
            e.start.toLocalDate().toString() to e.end.toLocalDate().plusDays(1).toString()
        } else {
            e.start.atZone(zone).toInstant().toString() to e.end.atZone(zone).toInstant().toString()
        }
    }

    private fun Repeat.toWire(): CreateEventBodyRecurrence? =
        if (this == Repeat.None) null else CreateEventBodyRecurrence(freq = CreateEventBodyRecurrence.Freq.valueOf(name.uppercase()))

    private suspend fun create(e: EditorState) {
        val (start, end) = wireDates(e)
        api.calendarCreateEvent(
            CreateEventBody(
                calendarId = e.calendarId,
                summary = e.title.trim(),
                location = e.location.trim().ifEmpty { null },
                description = e.notes.trim().ifEmpty { null },
                allDay = e.allDay,
                start = start,
                end = end,
                timezone = if (e.allDay) null else _state.value.zone.id,
                recurrence = e.repeat.toWire(),
                attendees = e.attendees.map { CreateEventBodyAttendeesInner(email = it) }.ifEmpty { null },
                reminderMinutes = e.reminder,
            ),
        ).bodyOrThrow()
    }

    /** Sends only what changed; a cleared field is an explicit `null` ([Patch.Null]). */
    private suspend fun update(event: Occurrence, e: EditorState) {
        val initial = initialEditor ?: e
        val one = e.scope == EditScope.This
        val datesChanged = one || e.allDay != initial.allDay || e.start != initial.start || e.end != initial.end
        val (start, end) = wireDates(e)
        fun text(now: String, before: String): Patch<String> {
            val t = now.trim()
            return if (t == before.trim()) Patch.Absent else Patch.of(t.ifEmpty { null })
        }
        val repeatChanged = !one && !e.customRepeat && e.repeat != initial.repeat
        val attendeesChanged = !one && event.organizerIsMe && e.attendees != initial.attendees
        val body = UpdateEventBody(
            timezone = if (datesChanged && !e.allDay) Patch.Value(_state.value.zone.id) else Patch.Absent,
            summary = e.title.trim().takeIf { it != initial.title.trim() },
            location = text(e.location, initial.location),
            description = text(e.notes, initial.notes),
            allDay = if (datesChanged) e.allDay else null,
            start = if (datesChanged) start else null,
            end = if (datesChanged) end else null,
            recurrence = if (repeatChanged) Patch.of(e.repeat.toUpdateWire()) else Patch.Absent,
            attendees = if (attendeesChanged) e.attendees.map { CreateEventBodyAttendeesInner(email = it) } else null,
            reminderMinutes = if (e.reminder != initial.reminder) Patch.of(e.reminder) else Patch.Absent,
            scope = e.scope.wire,
            recurrenceId = if (one) Patch.ofNotNull(event.recurrenceId) else Patch.Absent,
            calendarId = if (!one && e.calendarId != event.calendarId) e.calendarId else null,
        )
        api.calendarUpdateEvent(event.eventId, body).bodyOrThrow()
    }

    private fun Repeat.toUpdateWire(): UpdateEventBodyRecurrence? =
        if (this == Repeat.None) null else UpdateEventBodyRecurrence(freq = UpdateEventBodyRecurrence.Freq.valueOf(name.uppercase()))

    // ---- Errors -----------------------------------------------------------------------------------------

    private fun loadError(e: Exception): AgendaError = if (e is IOException) AgendaError.Network else AgendaError.Load

    private fun writeError(e: Exception): AgendaError = when {
        e is IOException -> AgendaError.Network
        e !is ApiException -> AgendaError.Save
        e.isSwitchedOff -> AgendaError.WritesOff
        e.status == 409 -> AgendaError.Conflict
        e.status == 403 && e.payload?.code == "read_only" -> AgendaError.ReadOnly
        else -> AgendaError.Save
    }
}
