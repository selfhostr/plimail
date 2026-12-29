package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.appLanguage
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.CalendarAnswerShareRequest
import io.selfhostr.plimail.api.models.CalendarDeleteEventRequest
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import io.selfhostr.plimail.api.models.CalendarSubscribeIcsRequest
import io.selfhostr.plimail.api.models.CalendarReplyEventRequest
import io.selfhostr.plimail.api.models.CalendarReplyInvitationRequest
import io.selfhostr.plimail.api.models.CalendarSetEventRemindersRequest
import io.selfhostr.plimail.api.models.CalendarUpdateCalendarRequest
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.CreateEventBodyAttendeesInner
import io.selfhostr.plimail.api.models.CreateEventBodyRecurrence
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.api.models.Reminder
import io.selfhostr.plimail.api.models.ReminderAbsolute
import io.selfhostr.plimail.api.models.ReminderRelative
import io.selfhostr.plimail.api.models.SharedWithMe
import io.selfhostr.plimail.api.models.UpdateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBodyRecurrence
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.network.AnswerTooLargeException
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isBusy
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.CreatedThenDeletedException
import io.selfhostr.plimail.core.network.LookFailedException
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.StillNoAnswerException
import io.selfhostr.plimail.core.network.UnfinishedMoves
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.knowWhoWasTold
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.look
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.temporal.ChronoUnit
import javax.inject.Inject

private fun Occurrence.matches(request: EventToOpen): Boolean =
    eventId == request.eventId && (request.recurrenceId == null || recurrenceId == request.recurrenceId)

/** How long what was read is good enough not to be asked for again as it comes back on screen. */
private const val FreshMs = 60_000L

/** After a request nobody waited for failed, none for a while. */
private const val PauseMs = 30_000L

/** The most events of a year read ahead: more, and only the days on screen are read. */
private const val MaxAheadEvents = 10_000

/** How long the "Annuler" snackbar stays. */
private const val DefaultUndoWindowMs = 5_000L

private val EmailRegex = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

@HiltViewModel
class AgendaViewModel @Inject constructor(
    private val api: CalendarApi,
    private val clock: AgendaClock,
    private val viewStore: AgendaViewStore,
    private val reminders: ReminderScheduler,
    private val workingHours: WorkingHoursRepository,
    private val openRequests: AgendaOpenRequests = AgendaOpenRequests(),
    private val createKeys: CreateKeys = CreateKeys { false },
    private val createTimes: CreateTimes = CreateTimes(),
    private val moves: UnfinishedMoves = UnfinishedMoves(),
    private val notices: AgendaNotices = AgendaNotices(),
    private val kept: KeptMoves = KeptMoves(),
    private val resumer: MoveResumer? = null,
    private val copy: AgendaCopy? = null,
    private val network: NetworkMonitor? = null,
) : ViewModel() {
    private val _state = MutableStateFlow(
        clock.now().let {
            AgendaUiState(today = it.toLocalDate(), zone = it.zone, view = viewStore.view, now = it.toLocalDateTime())
        },
    )
    val state: StateFlow<AgendaUiState> = _state.asStateFlow()

    /** The editor as it opened, to send only what changed. */
    private var initialEditor: EditorState? = null
    private var editorsOpened = 0
    private var cleared = false

    /** What the form opened again said ([reopen]). */
    private var reopened: WantedEvent? = null

    /** The new event of the editor that is open. */
    private var creation: EventCreation? = null

    /** The last answer to an invitation of the bell (by its key) or to an event (by its id) that had no answer itself. */
    private val doubtfulAnswers = mutableMapOf<String, Answer>()
    private var loadJob: Job? = null

    /** The calendars were asked for and no answer came yet, not even a refusal. */
    private var calendarsPending = false
    private var pendingJob: Job? = null
    private var quietJob: Job? = null
    private var aheadJob: Job? = null
    private var pausedUntil = Long.MIN_VALUE
    private var keepJob: Job? = null

    /** The erases of the phone's copy when the last answer was asked for. */
    private var copyGeneration = copy?.generation ?: 0

    /** Every event read so far, merged and filed away from the main thread, one change at a time. */
    private val memory = AgendaMemory(_state.value.zone)
    private val turn = Mutex()

    /** What [memory] held last, before the changes the server has not taken yet. */
    private var read = AgendaPicture()

    /** The changes on their way to the server: shown as done, whatever is read meanwhile. */
    private val sending = mutableListOf<PendingChange>()

    /** Tests that count the requests turn it off. */
    internal var readsAhead = true
    internal var elapsed: () -> Long = { System.nanoTime() / 1_000_000 }

    /** Tests stretch it: runTest's virtual clock would otherwise run the window out at once. */
    internal var undoWindowMs = DefaultUndoWindowMs

    init {
        refresh()
        viewModelScope.launch {
            try {
                val hours = workingHours.load()
                _state.update { it.copy(workingHours = hours) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The default (8 to 18) stays: only the tint of the grid differs.
            }
        }
        // Back with a network: what is on screen may be old.
        network?.let { n ->
            viewModelScope.launch {
                n.online.drop(1).filter { it }.collect {
                    pausedUntil = Long.MIN_VALUE
                    shownAgain()
                }
            }
        }
        viewModelScope.launch { notices.all.collect { showNotices() } }
        viewModelScope.launch { notices.changes.drop(1).collect { loadEvents() } }
        viewModelScope.launch { openRequests.pending.filterNotNull().collect { openRequested(it) } }
    }

    /**
     * "Heures de travail": moves at once, back to the previous value if the server refuses it. A value out of
     * bounds is never sent; the server's 400 (a value it does not accept) says the same.
     */
    fun setWorkingHours(hours: WorkingHours) {
        val before = _state.value.workingHours
        if (before == hours) return
        if (!hours.valid) {
            _state.update { it.copy(error = AgendaError.WorkingHours) }
            return
        }
        _state.update { it.copy(workingHours = hours) }
        viewModelScope.launch {
            try {
                workingHours.save(hours)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = if (e is IllegalArgumentException || (e is ApiException && e.status == 400)) AgendaError.WorkingHours else writeError(e)
                _state.update { it.copy(workingHours = before, error = error) }
            }
        }
    }

    /**
     * A tapped reminder: its day, then the event over it once loaded. After the first load only, so the reload of
     * another range does not cancel the calendars' one. Not in the events of its day once loaded (deleted since,
     * say), or the load failed: the day stays.
     */
    private suspend fun openRequested(request: EventToOpen) {
        _state.first { it.loaded != null || it.error != null || it.stale }
        val day = request.day(_state.value.zone)
        if (day != null) {
            _state.update {
                it.copy(selected = day, visibleMonth = day.withDayOfMonth(1), visibleYear = day.year, scrollRequest = it.scrollRequest + 1)
            }
            ensureLoaded()
        }
        val found = _state.mapNotNull { s ->
            val event = s.events.firstOrNull { it.matches(request) }
            when {
                event != null -> listOf(event)
                !s.loading && (s.error != null || s.stale || day == null || s.loaded?.let { DayRange(day, day) in it } == true) -> emptyList()
                else -> null
            }
        }.first()
        found.firstOrNull()?.let(::open)
        openRequests.consume(request)
    }

    // ---- Days and views -------------------------------------------------------------------------------

    fun select(day: LocalDate) {
        _state.update { it.copy(selected = day) }
        ensureLoaded()
    }

    /** "Aujourd'hui": back to the current day (which may have changed since the screen opened), in every view. */
    fun today() {
        val now = clock.now()
        val day = now.toLocalDate()
        _state.update {
            it.copy(
                today = day,
                now = now.toLocalDateTime(),
                selected = day,
                visibleMonth = day.withDayOfMonth(1),
                visibleYear = day.year,
                scrollRequest = it.scrollRequest + 1,
            )
        }
        ensureLoaded()
    }

    /** The minute changed: the line across today moves (and the day, past midnight). */
    fun tick() {
        val now = clock.now()
        _state.update { it.copy(today = now.toLocalDate(), now = now.toLocalDateTime()) }
    }

    fun setView(view: AgendaView) {
        viewStore.view = view
        _state.update { it.copy(view = view, gridView = if (view == AgendaView.List) it.gridView else view) }
        ensureLoaded()
    }

    /** The list button: to the list, and back to the view it was opened from. */
    fun toggleList() {
        val s = _state.value
        setView(if (s.view == AgendaView.List) s.gridView else AgendaView.List)
    }

    /** One step of the pinch (or of the zoom accessibility actions); false at the end of the chain. */
    fun zoom(out: Boolean, target: LocalDate? = null): Boolean {
        val step = _state.value.zoomStep(out, target) ?: return false
        apply(step)
        return true
    }

    /** A day of the month view was tapped: that day, alone. */
    fun openDay(day: LocalDate) = apply(ZoomStep(AgendaView.Day, day, day.withDayOfMonth(1), day.year))

    /** A month of the year view was tapped. */
    fun openMonth(month: LocalDate) = apply(_state.value.monthStep(month))

    private fun apply(step: ZoomStep) {
        viewStore.view = step.view
        _state.update {
            it.copy(view = step.view, gridView = step.view, selected = step.selected, visibleMonth = step.visibleMonth, visibleYear = step.visibleYear)
        }
        ensureLoaded()
    }

    /** The month scroll moved to another month: the title follows and its events are loaded. */
    fun showMonth(month: LocalDate) {
        val first = month.withDayOfMonth(1)
        if (first == _state.value.visibleMonth) return
        _state.update { it.copy(visibleMonth = first) }
        ensureLoaded()
    }

    /** The year scroll moved to another year: the title follows. */
    fun showYear(year: Int) {
        _state.update { it.copy(visibleYear = year) }
        if (read.known.isNotEmpty()) readAhead()
    }

    /** The agenda is on screen again: what it shows is read again if that was a while ago. */
    fun shownAgain() {
        if (read.known.isNotEmpty()) ensureLoaded()
    }

    /** Previous or next day, three days, month, year or 30 days, depending on the view. */
    fun shift(forward: Boolean) {
        val s = _state.value
        val sign = if (forward) 1L else -1L
        when (s.view) {
            AgendaView.Day -> select(s.selected.plusDays(sign))
            AgendaView.ThreeDays -> select(s.selected.plusDays(3 * sign))
            AgendaView.Month -> showMonth(s.visibleMonth.plusMonths(sign))
            AgendaView.Year -> showYear(s.visibleYear + sign.toInt())
            AgendaView.List -> select(s.selected.plusDays(sign * ListDays))
        }
    }

    private fun ensureLoaded() {
        val s = _state.value
        val needed = neededRange(s.view, s.selected, s.visibleMonth)
        val known = read.around(needed?.start ?: s.anchor)
        _state.update { it.copy(loaded = known) }
        when {
            read.known.isEmpty() || (needed != null && (known == null || needed !in known)) -> loadEvents(changed = false)
            needed != null && !read.isFresh(needed, elapsed() - FreshMs) -> refreshQuietly()
            else -> readAhead()
        }
    }

    /** What the reading ahead goes around, and the run of known days on screen is the one of. */
    private val AgendaUiState.anchor: LocalDate get() = if (view == AgendaView.Month || view == AgendaView.Year) visibleMonth else selected

    // ---- Loading ----------------------------------------------------------------------------------------

    /** Calendars and events. */
    fun refresh() {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            restore()
            try {
                calendarsPending = true
                val calendars = api.calendarListCalendars().bodyOrThrow()
                setCalendars(calendars)
                loadInvitations()
                calendarsPending = false
                fetchEvents()
                reminders.reschedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                calendarsPending = false
                _state.update { it.unread(e) }
            }
        }
    }

    /** [changed]: something changed on the server, or may have: every day known is read again, behind the ones on screen. */
    private fun loadEvents(changed: Boolean = true) {
        // Cancelling that reading would leave the agenda without its calendars: it starts again, with the days now on screen.
        if (calendarsPending) return refresh()
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                fetchEvents(changed)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.unread(e) }
            }
        }
    }

    /** The days on screen could not be read: known already, a discreet line says that they may be old. */
    private fun AgendaUiState.unread(e: Exception): AgendaUiState {
        val needed = neededRange(view, selected, visibleMonth)
        val known = loaded != null && (needed == null || needed in loaded)
        val failure = loadError(e)
        return if (known && failure != AgendaError.TooMany) copy(loading = false, stale = true) else copy(loading = false, error = failure)
    }

    /** What the phone kept, until the server answers. */
    private suspend fun restore() {
        if (read.known.isNotEmpty()) return
        val kept = copy?.read() ?: return
        remember { restore(kept.events, kept.range) }
        _state.update { it.copy(calendars = it.calendars.ifEmpty { kept.calendars }).showing() }
    }

    /** Keeps the days around today for the next start, a moment after the last change. */
    private fun keepSoon() {
        if (copy == null) return
        keepJob?.cancel()
        keepJob = viewModelScope.launch {
            delay(3_000)
            keep()
        }
    }

    private fun keep() {
        keepJob = null
        val s = _state.value
        copy?.save(read, s.calendars, s.today, copyGeneration)
    }

    /** The agenda leaves the screen: what waits is sent, and written, now. */
    fun leave() {
        commitPending()
        if (keepJob != null) {
            keepJob?.cancel()
            keep()
        }
    }

    /** The days on screen again, behind the events already there. */
    private fun refreshQuietly() {
        if (quietJob?.isActive == true || loadJob?.isActive == true || elapsed() < pausedUntil) return
        quietJob = viewModelScope.launch {
            try {
                fetchEvents(changed = false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                pausedUntil = elapsed() + PauseMs
                _state.update { it.unread(e) }
            }
        }
    }

    /** The year before what is known around the screen, the year after, and further as it moves: one request at a time. */
    private fun readAhead() {
        if (!readsAhead || aheadJob?.isActive == true || elapsed() < pausedUntil) return
        aheadJob = viewModelScope.launch {
            try {
                while (readNextAhead()) Unit
            } catch (e: CancellationException) {
                throw e
            } catch (_: AnswerTooLargeException) {
                turn.withLock { memory.readNoMoreAhead() }
            } catch (_: Exception) {
                // Nobody waits for it: the days are asked for once on screen, and that request says what fails.
                pausedUntil = elapsed() + PauseMs
            }
        }
    }

    private suspend fun readNextAhead(): Boolean {
        val s = _state.value
        val year = s.view == AgendaView.Year
        val focus = if (year) LocalDate.of(s.visibleYear, 7, 1) else s.anchor
        val (range, request) = turn.withLock {
            withContext(Dispatchers.Default) { memory.ahead(focus, evenAlone = year) }?.let { it to memory.ask() }
        } ?: return false
        val answer = answerFor(range, s.zone)
        val events = withContext(Dispatchers.Default) { answer.events.drawable(range, s.zone, MaxAheadEvents) }
        if (answer.truncated == true || events.size < answer.events.size) {
            turn.withLock { memory.readNoMoreAhead() }
            return false
        }
        remember { merge(events, range, request, focus, elapsed()) }
        _state.update { it.showing() }
        keepSoon()
        return true
    }

    private suspend fun remember(change: AgendaMemory.() -> Unit) = turn.withLock {
        read = withContext(Dispatchers.Default) {
            memory.change()
            memory.picture()
        }
    }

    /** With the events known: what waits to be deleted stays hidden, and what waits to be answered keeps its answer. */
    private fun AgendaUiState.showing(): AgendaUiState {
        val shown = (sending + listOfNotNull(pending)).fold(read) { picture, change -> picture.map { it.applying(change) } }
        return copy(events = shown.events, days = shown.days, loaded = read.around(anchor))
    }

    /** The calendars as the server has them; the events of one hidden or removed go at once, in every month. */
    private suspend fun setCalendars(calendars: List<Calendar>) {
        fun List<Calendar>.shown() = filter { it.visible && !it.ignored }.map { it.id }.toSet()
        val gone = _state.value.calendars.shown() - calendars.shown()
        if (gone.isNotEmpty()) remember { change { events -> events.filterNot { it.calendarId in gone } } }
        _state.update { it.copy(calendars = calendars).showing() }
    }

    private suspend fun fetchEvents(changed: Boolean = true) {
        val s = _state.value
        copy?.let { copyGeneration = it.generation }
        val request = turn.withLock {
            if (changed) memory.expire()
            memory.ask()
        }
        val wide = fetchRange(s.view, s.selected, s.visibleMonth)
        val (range, all) = try {
            wide to eventsOf(wide, s.zone)
        } catch (e: AnswerTooLargeException) {
            // Too much for a month: the days on screen alone, if they are fewer.
            val narrow = neededRange(s.view, s.selected, s.visibleMonth)?.takeIf { it != wide } ?: throw e
            narrow to eventsOf(narrow, s.zone)
        }
        val loaded = if (all.size <= MaxDayEvents) all else withContext(Dispatchers.Default) { all.drawable(range, s.zone) }
        remember { merge(loaded, range, request, _state.value.anchor, elapsed()) }
        _state.update { st ->
            val next = st.showing()
            next.copy(
                loading = false,
                stale = false,
                error = if (loaded.size < all.size) AgendaError.TooMany else st.error,
                detail = st.detail?.let { d -> next.events.firstOrNull { it.id == d.id } ?: d },
            )
        }
        keepSoon()
        readAhead()
    }

    private suspend fun eventsOf(range: DayRange, zone: ZoneId): List<Occurrence> = answerFor(range, zone).events

    private suspend fun answerFor(range: DayRange, zone: ZoneId): CalendarListEvents200Response = api.calendarListEvents(
        range.start.atStartOfDay(zone).toInstant().toString(),
        range.end.plusDays(1).atStartOfDay(zone).toInstant().toString(),
        zone.id,
    ).bodyOrThrow()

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

    fun dismissNotice(notice: AgendaNotice) {
        notices.dismiss(notice)
        showNotices()
    }

    /**
     * « Rouvrir » on the notice of a move that did not end: its event in the form, as it was to be made. The record stays until
     * it is saved, and its key goes with the save.
     */
    fun reopen(notice: AgendaNotice) {
        val id = notice.move ?: return
        // To its end: held, the record must have its form, or be let go.
        viewModelScope.launch(NonCancellable) {
            val move = resumer?.open(id)
            if (move == null) {
                // Ended meanwhile, unless another form has it.
                if (kept.read(id) == null) notices.over(id)
                return@launch
            }
            if (cleared || _state.value.editor != null) return@launch kept.release(id)
            val s = _state.value
            val content: WantedEvent
            val new: EventCreation
            val editor: EditorState
            try {
                content = PlimailHttp.json.decodeFromJsonElement(WantedEvent.serializer(), move.content)
                new = EventCreation(api, s.zone, createKeys, createTimes, moves, kept, move) { _state.value.calendar(it) }
                editor = content.toEditor(s.zone).copy(key = ++editorsOpened, removed = new.removed)
            } catch (_: Exception) {
                // Not what this version writes: the notice stays, to give it up.
                return@launch kept.release(id, tell = false)
            }
            // Said again if the form is closed without its end.
            notices.over(id)
            initialEditor = editor
            creation = new
            reopened = content
            viewModelScope.launch { new.prepare() }
            _state.update { it.copy(editor = editor, detail = null, prompt = null) }
        }
    }

    /** « Abandonner », confirmed; or the end of a notice that nothing was moved. */
    fun discard(notice: AgendaNotice) {
        val id = notice.move ?: return
        viewModelScope.launch {
            resumer?.discard(id)
        }
    }

    private fun showNotices() = _state.update { it.copy(notices = notices.all.value) }

    /** Says [kind] of an event in the banner of the agenda, which stays whatever is read or opened next. */
    private fun tell(kind: AgendaNotice.Kind?, event: String, person: Int = notices.person) {
        if (kind == null) return
        notices.say(AgendaNotice(kind, event.trim()), person)
        // At once, with what else the end of the write changes.
        showNotices()
    }

    // ---- Invitations (the bell) ---------------------------------------------------------------------------

    /** The invitations not answered yet; the bell keeps what it had when the list cannot be read. */
    private suspend fun loadInvitations() {
        try {
            val list = api.calendarListInvitations().bodyOrThrow().invitations.filter { it.status == PendingInvitation.Status.NEEDS_ACTION }
            _state.update { it.copy(invitations = list) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The bell is extra: the agenda shows without it.
        }
    }

    private var invitationsJob: Job? = null

    /**
     * The invitations again, without the events: on the way back to the agenda, so the bell shows as soon as one
     * waits and leaves once none does. A reload still running is not doubled.
     */
    fun reloadInvitations() {
        if (invitationsJob?.isActive == true) return
        invitationsJob = viewModelScope.launch { loadInvitations() }
    }

    fun showInvitations(show: Boolean) = _state.update { it.copy(showInvitations = show) }

    /** Accepter or Refuser from the bell: sent at once, then the invitation leaves the bell and the agenda reloads. */
    fun answerInvitation(invitation: PendingInvitation, answer: Answer) {
        if (_state.value.answering != null) return
        _state.update { it.copy(answering = invitation.key, error = null) }
        val person = notices.person
        viewModelScope.launch {
            try {
                answerOnce(invitation.key, answer, recorded = { invitationAnswered(invitation.key, answer) }) {
                    api.calendarReplyInvitation(
                        CalendarReplyInvitationRequest(
                            uid = invitation.uid,
                            lang = appLanguage(),
                            status = CalendarReplyInvitationRequest.Status.valueOf(answer.wire),
                            recurrenceId = invitation.recurrenceId,
                            calendarId = invitation.calendarId,
                            timezone = _state.value.zone.id,
                        ),
                    ).bodyOrThrow().let { tell(mailFailure(it.inviteError, it.inviteErrorCode), invitation.summary, person) }
                }
                forgetLater(invitation.key)
                _state.update { s -> s.copy(answering = null, invitations = s.invitations.filterNot { it.key == invitation.key }) }
                fetchEvents()
                reminders.reschedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isBusy) loadInvitations()
                _state.update { it.copy(answering = null, error = answerError(e)) }
            }
        }
    }

    /**
     * Sends an answer. When the same one went before without an answer, to a server that does not know whether the organizer
     * was told, only if the server does not have it ([recorded]): there would be a second mail. Another answer always goes,
     * and one refused as busy too: the mail under way may fail, and only the server can tell.
     */
    private suspend fun answerOnce(key: String, answer: Answer, recorded: suspend () -> Boolean, send: suspend () -> Unit) {
        if (doubtfulAnswers[key] == answer && !createKeys.knowWhoWasTold() && look { recorded() } == true) {
            doubtfulAnswers -= key
            return
        }
        try {
            send()
            doubtfulAnswers -= key
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.leavesDoubt()) doubtfulAnswers[key] = answer
            throw e
        }
    }

    private suspend fun invitationAnswered(key: String, answer: Answer): Boolean =
        api.calendarListInvitations().bodyOrThrow().answered.any { it.key == key && it.status.value == answer.wire }

    private suspend fun eventAnswered(event: Occurrence, answer: Answer): Boolean =
        api.eventsAround(event.start, event.allDay, _state.value.zone).events.any { it.eventId == event.eventId && it.myStatus == answer.wire }

    /**
     * "Plus tard", as iOS 0.1.17: the invitation stays open and counted (the bell counts what waits for an answer),
     * the sheet closes. A put-off kept by an older version is forgotten.
     */
    fun later(@Suppress("UNUSED_PARAMETER") invitation: PendingInvitation) {
        if (viewStore.later.isNotEmpty()) viewStore.later = emptyMap()
        _state.update { it.copy(later = emptySet(), showInvitations = false) }
    }

    private fun forgetLater(key: String) {
        if (key in viewStore.later) viewStore.later = viewStore.later - key
        _state.update { it.copy(later = it.later - key) }
    }

    // ---- Calendars --------------------------------------------------------------------------------------

    /** iOS `AgendaCalendarsSheet`: opening it reads the shares too (the ones to accept, the ones followed). */
    fun showCalendars(show: Boolean) {
        _state.update { it.copy(showCalendars = show) }
        if (show) viewModelScope.launch { calendarWrite { reloadCalendars() } }
    }

    /** "S'abonner à un agenda…": a `.ics` address (`https://` or `webcal://`); the server names it after the feed. */
    fun subscribe(url: String) {
        val address = url.trim()
        if (address.isEmpty()) return
        viewModelScope.launch {
            calendarWrite {
                api.calendarSubscribeIcs(CalendarSubscribeIcsRequest(url = address)).bodyOrThrow()
                reloadCalendars()
            }
        }
    }

    /** "Se désabonner" of a subscription by `.ics` address. */
    fun unsubscribe(id: String) {
        viewModelScope.launch {
            calendarWrite {
                api.calendarDeleteCalendar(id).bodyOrThrow()
                reloadCalendars()
            }
        }
    }

    /** "Accepter" or "Refuser" a calendar someone shares. */
    fun answerShare(share: SharedWithMe, accept: Boolean) {
        viewModelScope.launch {
            calendarWrite {
                api.calendarAnswerShare(share.id, CalendarAnswerShareRequest(accept = accept)).bodyOrThrow()
                reloadCalendars()
            }
        }
    }

    /** "Ne plus suivre" a calendar someone shares: the owner keeps it. */
    fun leaveShare(share: SharedWithMe) {
        viewModelScope.launch {
            calendarWrite {
                api.calendarLeaveShare(share.id).bodyOrThrow()
                reloadCalendars()
            }
        }
    }

    /** The calendars and the shares again, then the events of what changed. */
    private suspend fun reloadCalendars() {
        val shares = api.calendarListSharedWithMe().bodyOrThrow().calendars
        val calendars = api.calendarListCalendars().bodyOrThrow()
        val changed = calendars != _state.value.calendars
        _state.update { it.copy(shares = shares) }
        setCalendars(calendars)
        if (changed) fetchEvents()
    }

    private suspend fun calendarWrite(block: suspend () -> Unit) {
        try {
            _state.update { it.copy(error = null) }
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(error = writeError(e)) }
        }
    }

    /** Shows or hides a calendar: the server only lists the events of the visible ones. */
    fun toggleCalendar(id: String) {
        val calendar = _state.value.calendar(id) ?: return
        val visible = !calendar.visible
        _state.update { s -> s.copy(calendars = s.calendars.map { if (it.id == id) it.copy(visible = visible) else it }) }
        viewModelScope.launch {
            try {
                api.calendarUpdateCalendar(id, CalendarUpdateCalendarRequest(visible = visible)).bodyOrThrow()
                if (!visible) remember { change { events -> events.filterNot { it.calendarId == id } } }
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
        _state.update { s -> s.copy(error = null, pending = change, detail = s.detail?.applying(change)).showing() }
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
        _state.update { s -> s.copy(prompt = null, error = null, detail = null, pending = change).showing() }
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
        if (_state.value.pending == null) return
        pendingJob?.cancel()
        _state.update { it.copy(pending = null).showing() }
    }

    /** Sends the waiting change now: the window is over, or another change (or leaving the screen) comes first. */
    fun commitPending() {
        val change = _state.value.pending ?: return
        pendingJob?.cancel()
        sending += change
        _state.update { it.copy(pending = null) }
        // Not in viewModelScope's current job: a later change must not cancel a call already on its way.
        viewModelScope.launch {
            try {
                when (change) {
                    is PendingChange.Delete -> sendDelete(change)
                    is PendingChange.Reply -> sendReply(change)
                }
                remember { change { it.applying(change) } }
                sending -= change
                fetchEvents()
                reminders.reschedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The screen showed the change as done: put it back as the server has it, then say what failed.
                sending -= change
                var failure = e
                try {
                    fetchEvents()
                    if (change is PendingChange.Reply && arrived(change)) {
                        reminders.reschedule()
                        // Written, but the organizer may not have been told: asked again at once, where the server knows it.
                        failure = sendAgain(change) ?: return@launch
                    }
                } catch (reload: CancellationException) {
                    throw reload
                } catch (_: Exception) {
                    _state.update { it.copy(loading = false) }
                }
                _state.update { it.copy(error = if (change is PendingChange.Reply) answerError(failure) else writeError(failure)) }
            }
        }
    }

    /** The answer had none itself, and the events just read have it. Not while another change waits: they show that one. */
    private fun arrived(change: PendingChange.Reply): Boolean = _state.value.let { s ->
        doubtfulAnswers[change.event.eventId] == change.answer && s.pending == null &&
            s.events.any { it.eventId == change.event.eventId && it.myStatus == change.answer.wire }
    }

    /** Null when it went, or needed not to; else why not. */
    private suspend fun sendAgain(change: PendingChange.Reply): Exception? = try {
        sendReply(change)
        null
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        e
    }

    private suspend fun sendReply(change: PendingChange.Reply) {
        val id = change.event.eventId
        val person = notices.person
        answerOnce(id, change.answer, recorded = { eventAnswered(change.event, change.answer) }) {
            api.calendarReplyEvent(
                id,
                CalendarReplyEventRequest(status = CalendarReplyEventRequest.Status.valueOf(change.answer.wire), lang = appLanguage(), timezone = _state.value.zone.id),
            ).bodyOrThrow().let { tell(mailFailure(it.inviteError, it.inviteErrorCode), change.event.summary, person) }
        }
    }

    private suspend fun sendDelete(change: PendingChange.Delete) {
        val one = change.scope == EditScope.This
        val person = notices.person
        api.calendarDeleteEvent(
            change.event.eventId,
            CalendarDeleteEventRequest(lang = appLanguage(), timezone = _state.value.zone.id),
            scope = change.scope.wire,
            recurrenceId = if (one) change.event.recurrenceId else null,
        ).bodyOrThrow().let { tell(mailFailure(it.inviteError, it.inviteErrorCode), change.event.summary, person) }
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
    fun newEvent() = newOn(_state.value.selected)

    /** A long press on a day of the month view: a new event that day. */
    fun newOn(day: LocalDate) {
        val now = clock.now()
        val start = if (day == now.toLocalDate()) {
            now.toLocalDateTime().truncatedTo(ChronoUnit.HOURS).plusHours(1)
        } else {
            day.atTime(9, 0)
        }
        newAt(start)
    }

    /** A long press on the hour grid: a one-hour event from the half hour pressed. */
    fun newAt(start: LocalDateTime) {
        val s = _state.value
        val calendar = s.writableCalendars.firstOrNull { it.visible } ?: s.writableCalendars.firstOrNull()
        val editor = EditorState(calendarId = calendar?.id.orEmpty(), start = start, end = start.plusHours(1), key = ++editorsOpened)
        initialEditor = editor
        val new = EventCreation(api, s.zone, createKeys, createTimes, moves, kept) { id -> _state.value.calendar(id) }
        creation = new
        reopened = null
        viewModelScope.launch { new.prepare() }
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
            reminders = listOfNotNull(event.reminderMinutes?.let { EventReminder.Before(it) }),
            location = event.location.orEmpty(),
            notes = event.description.orEmpty(),
            attendees = event.attendees.mapNotNull { it.email },
            color = event.color?.trim()?.lowercase(),
            key = ++editorsOpened,
        )
        initialEditor = editor
        creation = null
        _state.update { it.copy(prompt = null, editor = editor) }
        loadReminders(event, scope, editor.key)
    }

    /** The event carries only its first reminder: the others are read for the editor. */
    private fun loadReminders(event: Occurrence, scope: EditScope, key: Int) {
        viewModelScope.launch {
            try {
                val recurrenceId = if (scope == EditScope.This) event.recurrenceId else null
                val list = api.calendarGetEventReminders(event.eventId, recurrenceId).bodyOrThrow().reminders.map { it.toEditor() }
                val opened = initialEditor?.takeIf { it.key == key } ?: return@launch
                initialEditor = opened.copy(reminders = list)
                // Untouched since it opened: the full list replaces the first reminder.
                _state.update { s -> s.editor?.takeIf { it.reminders == opened.reminders }?.let { s.copy(editor = it.copy(reminders = list)) } ?: s }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The first reminder stays; a save sends only reminderMinutes then.
            }
        }
    }

    fun addReminder() = updateEditor { e ->
        if (e.reminders.size >= MaxReminders) return@updateEditor e
        val used = e.reminders.filterIsInstance<EventReminder.Before>().map { it.minutes }.toSet()
        val next = (listOf(15) + ReminderChoices).firstOrNull { it !in used } ?: return@updateEditor e
        e.copy(reminders = e.reminders + EventReminder.Before(next))
    }

    fun setReminder(index: Int, minutes: Int) = updateEditor { e ->
        if (index !in e.reminders.indices) e else e.copy(reminders = e.reminders.toMutableList().also { it[index] = EventReminder.Before(minutes) })
    }

    fun removeReminder(index: Int) = updateEditor { e ->
        if (index !in e.reminders.indices) e else e.copy(reminders = e.reminders.filterIndexed { i, _ -> i != index })
    }

    fun closeEditor() {
        initialEditor = null
        // Of a save that then failed; one still running says it itself.
        _state.value.editor?.takeIf { !it.saving }?.let { tell(creation?.mailFailure, it.title) }
        // An event that may have arrived shows in the agenda, rather than being typed again.
        val read = creation?.run { mayBeThere || removed != null } == true
        creation?.close()
        creation = null
        _state.update { it.copy(editor = null) }
        if (read) loadEvents()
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
        val made = creation
        val initial = initialEditor ?: e
        val person = notices.person
        // Closed meanwhile, and maybe another one opened: that one, and the day and the event on screen, stay as they are.
        fun open() = _state.value.editor?.key == e.key
        viewModelScope.launch {
            val occurrence = e.occurrence
            var part = false
            try {
                if (occurrence == null) made?.save(e.toWanted().asTyped(reopened)) { left(made, it, e.title) } else update(occurrence, e, initial, written = { part = true })
            } catch (ex: CancellationException) {
                throw ex
            } catch (ex: Exception) {
                val unsure = if (occurrence == null) made?.mayBeThere == true else part || ex.leavesDoubt()
                val removed = if (occurrence == null) made?.removed else null
                if (open()) {
                    _state.update { s -> s.copy(editor = s.editor?.copy(saving = false, error = writeError(ex), removed = removed)) }
                } else {
                    tell(made?.mailFailure, e.title, person)
                    // What is kept goes on by itself, and says how it ends: not to be made again meanwhile.
                    if (made?.move == null) tell(lateFailure(removed, unsure || ex is CreatedThenDeletedException), e.title, person)
                }
                if (ex is ApiException && ex.status == 409 || !open() && (unsure || removed != null)) loadEvents()
                return@launch
            }
            tell(made?.mailFailure, e.title, person)
            if (open()) {
                initialEditor = null
                creation = null
                _state.update { s ->
                    s.copy(editor = null, detail = null, selected = if (occurrence == null) e.start.toLocalDate() else s.selected)
                }
            }
            // On its day at once, before the server gives it back.
            e.saved(occurrence, made?.eventId)?.let { saved -> remember { change(saved) } }
            _state.update { it.showing() }
            reminders.reschedule()
            loadEvents()
        }
    }

    /**
     * What the form saved does to the events known; null when only the server can tell. The days of a series come with the
     * next reading.
     */
    private fun EditorState.saved(before: Occurrence?, eventId: String?): ((List<Occurrence>) -> List<Occurrence>)? {
        val (from, to) = wireDates(this)
        val place = location.trim().ifEmpty { null }
        val text = notes.trim().ifEmpty { null }
        fun Occurrence.worded() = copy(calendarId = this@saved.calendarId, summary = title.trim(), location = place, description = text, color = this@saved.color)
        if (before == null) {
            if (eventId == null || repeat != Repeat.None) return null
            val new = Occurrence(
                id = "$eventId:", eventId = eventId, calendarId = calendarId, readOnly = false, summary = title.trim(), allDay = allDay,
                start = from, end = to, location = null, description = null, url = null, timezone = null, status = null,
                organizer = null, attendees = emptyList(), organizerIsMe = true, myStatus = null, reminderMinutes = null,
                isRecurring = false, recurrenceId = null, recurrence = null, recurrenceCustom = false,
            ).worded()
            return { events -> events.filterNot { it.id == new.id } + new }
        }
        val whole = before.isRecurring && scope == EditScope.All
        return { events ->
            events.map {
                when {
                    whole && it.eventId == before.eventId -> it.worded()
                    !whole && it.id == before.id -> it.worded().copy(allDay = allDay, start = from, end = to)
                    else -> it
                }
            }
        }
    }

    private fun lateFailure(removed: Removed?, unsure: Boolean): AgendaNotice.Kind = when {
        removed == Removed.NotMade -> AgendaNotice.Kind.Removed
        removed == Removed.Unsure -> AgendaNotice.Kind.RemovedUnsure
        unsure -> AgendaNotice.Kind.SaveUnsure
        else -> AgendaNotice.Kind.SaveFailed
    }

    /** The end of a save that went on after the whole agenda was left: said in the next one, which reads its events again. */
    private fun left(made: EventCreation, failure: Exception?, title: String) {
        tell(made.mailFailure, title)
        // It had deleted the event, or asked for it: never "nothing changed".
        if (failure == null) reminders.reschedule() else if (made.move == null) tell(lateFailure(made.removed, unsure = true), title)
        notices.changed()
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

    private fun EditorState.toWanted(): WantedEvent {
        val (from, to) = wireDates(this)
        return WantedEvent(
            event = CreateEventBody(
                calendarId = calendarId,
                summary = title.trim(),
                location = location.trim().ifEmpty { null },
                description = notes.trim().ifEmpty { null },
                allDay = allDay,
                start = from,
                end = to,
                timezone = if (allDay) null else _state.value.zone.id,
                recurrence = repeat.toWire(),
                attendees = attendees.map { CreateEventBodyAttendeesInner(email = it) }.ifEmpty { null },
                color = color,
                lang = appLanguage(),
            ),
            reminders = reminders.toWire(),
            minutes = if (reminders.fitsMinutes()) reminders.firstMinutes() else null,
        )
    }

    /** Sends only what changed; a cleared field is an explicit `null` ([Patch.Null]). */
    /** [written]: the event is changed, whatever becomes of its reminders. */
    private suspend fun update(event: Occurrence, e: EditorState, initial: EditorState, written: () -> Unit) {
        val person = notices.person
        val one = e.scope == EditScope.This
        val datesChanged = one || e.allDay != initial.allDay || e.start != initial.start || e.end != initial.end
        val (start, end) = wireDates(e)
        fun text(now: String, before: String): Patch<String> {
            val t = now.trim()
            return if (t == before.trim()) Patch.Absent else Patch.of(t.ifEmpty { null })
        }
        val repeatChanged = !one && !e.customRepeat && e.repeat != initial.repeat
        // Several reminders, or a fixed one, before or after: the whole list goes by calendar.setEventReminders.
        val full = !e.reminders.fitsMinutes() || !initial.reminders.fitsMinutes()
        val attendeesChanged = !one && event.organizerIsMe && e.attendees != initial.attendees
        val body = UpdateEventBody(
            lang = appLanguage(),
            timezone = if (datesChanged && !e.allDay) Patch.Value(_state.value.zone.id) else Patch.Absent,
            summary = e.title.trim().takeIf { it != initial.title.trim() },
            location = text(e.location, initial.location),
            description = text(e.notes, initial.notes),
            allDay = if (datesChanged) e.allDay else null,
            start = if (datesChanged) start else null,
            end = if (datesChanged) end else null,
            recurrence = if (repeatChanged) Patch.of(e.repeat.toUpdateWire()) else Patch.Absent,
            attendees = if (attendeesChanged) e.attendees.map { CreateEventBodyAttendeesInner(email = it) } else null,
            reminderMinutes = if (!full && e.reminders != initial.reminders) Patch.of(e.reminders.firstMinutes()) else Patch.Absent,
            scope = e.scope.wire,
            recurrenceId = if (one) Patch.ofNotNull(event.recurrenceId) else Patch.Absent,
            calendarId = if (!one && e.calendarId != event.calendarId) e.calendarId else null,
            // Null: the calendar's colour again (an explicit null); unchanged: not sent.
            color = if (e.color != initial.color) Patch.of(e.color) else Patch.Absent,
        )
        api.calendarUpdateEvent(event.eventId, body).bodyOrThrow().let { tell(mailFailure(it.inviteError, it.inviteErrorCode), e.title, person) }
        written()
        if (full && e.reminders != initial.reminders) {
            api.calendarSetEventReminders(
                event.eventId,
                CalendarSetEventRemindersRequest(
                    reminders = e.reminders.toWire(),
                    scope = e.scope.wire,
                    recurrenceId = if (one) event.recurrenceId else null,
                ),
            ).bodyOrThrow()
        }
    }

    /** None, or one reminder before the start: what `reminderMinutes` can say alone. */
    private fun List<EventReminder>.fitsMinutes(): Boolean = isEmpty() || (size == 1 && first() is EventReminder.Before)

    private fun List<EventReminder>.firstMinutes(): Int? = (firstOrNull() as? EventReminder.Before)?.minutes

    private fun List<EventReminder>.toWire(): List<Reminder> = distinct().map {
        when (it) {
            is EventReminder.Before -> Reminder.RelativeWrapper(ReminderRelative(ReminderRelative.Kind.RELATIVE, it.minutes))
            is EventReminder.At -> Reminder.AbsoluteWrapper(ReminderAbsolute(ReminderAbsolute.Kind.ABSOLUTE, it.instant))
        }
    }

    private fun Repeat.toUpdateWire(): UpdateEventBodyRecurrence? =
        if (this == Repeat.None) null else UpdateEventBodyRecurrence(freq = UpdateEventBodyRecurrence.Freq.valueOf(name.uppercase()))

    /** The agenda is left with its form open: what it was saving ends by itself, and what it left goes on. */
    override fun onCleared() {
        cleared = true
        creation?.close()
    }

    // ---- Errors -----------------------------------------------------------------------------------------

    private fun loadError(e: Exception): AgendaError = when (e) {
        is AnswerTooLargeException -> AgendaError.TooMany
        is IOException -> AgendaError.Network
        else -> AgendaError.Load
    }

    private fun answerError(e: Exception): AgendaError = when {
        e is LookFailedException -> AgendaError.AnswerUnchecked
        e.isBusy -> AgendaError.AnswerBusy
        else -> writeError(e)
    }

    private fun writeError(e: Exception): AgendaError = when {
        e is LookFailedException -> AgendaError.EventUnchecked
        e is CannotTellException -> AgendaError.EventCannotTell
        e is StillNoAnswerException -> AgendaError.EventNoAnswer
        e is CreatedThenDeletedException -> AgendaError.EventDeleted
        e is IOException -> AgendaError.Network
        e !is ApiException -> AgendaError.Save
        e.isSwitchedOff -> AgendaError.WritesOff
        e.status == 409 -> AgendaError.Conflict
        e.status == 403 && e.payload?.code == "read_only" -> AgendaError.ReadOnly
        e.status == 400 && e.payload?.code == "color_unavailable" -> AgendaError.ColorUnavailable
        else -> AgendaError.Save
    }
}

private fun Reminder.toEditor(): EventReminder = when (this) {
    is Reminder.RelativeWrapper -> EventReminder.Before(value.minutes)
    is Reminder.AbsoluteWrapper -> EventReminder.At(value.at)
}

/** At the same times as [first], it is in the zone [first] was typed in: a series keeps its hours there. */
internal fun WantedEvent.asTyped(first: WantedEvent?): WantedEvent =
    if (first == null || event.allDay != first.event.allDay || event.start != first.event.start || event.end != first.event.end) this
    else copy(event = event.copy(timezone = first.event.timezone))

/** The form that says this, in the zone the phone is in now. */
internal fun WantedEvent.toEditor(zone: ZoneId): EditorState {
    val allDay = event.allDay == true
    fun time(at: String?): LocalDateTime = if (allDay) LocalDate.parse(at.orEmpty().take(10)).atStartOfDay() else Instant.parse(at).atZone(zone).toLocalDateTime()
    val start = time(event.start)
    return EditorState(
        calendarId = event.calendarId,
        title = event.summary.orEmpty(),
        allDay = allDay,
        start = start,
        // The day after the last one, on the wire.
        end = if (allDay) time(event.end).minusDays(1) else time(event.end),
        repeat = event.recurrence?.let { r -> Repeat.valueOf(r.freq.name.lowercase().replaceFirstChar { it.uppercase() }) } ?: Repeat.None,
        reminders = reminders.map { it.toEditor() },
        location = event.location.orEmpty(),
        notes = event.description.orEmpty(),
        attendees = event.attendees.orEmpty().map { it.email },
        color = event.color,
    )
}
