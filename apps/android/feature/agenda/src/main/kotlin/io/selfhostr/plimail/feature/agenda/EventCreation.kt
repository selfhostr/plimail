package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.CalendarCreateEvent200Response
import io.selfhostr.plimail.api.models.CalendarDeleteEventRequest
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import io.selfhostr.plimail.api.models.CalendarSetEventRemindersRequest
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.Reminder
import io.selfhostr.plimail.api.models.UpdateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBodyRecurrence
import io.selfhostr.plimail.core.auth.HeldMove
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveEnd
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateOnce
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.Created
import io.selfhostr.plimail.core.network.CreatedThenDeletedException
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.SentWithoutAnswer
import io.selfhostr.plimail.core.network.UnfinishedMoves
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.look
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** What the form says, as it is sent: [event] without its reminders, and the [reminders] apart. */
@Serializable
internal data class WantedEvent(val event: CreateEventBody, val reminders: List<Reminder>, val minutes: Int?) {
    /** `reminderMinutes` can say them alone; else the whole list goes by `calendar.setEventReminders`. */
    val inOneCall: Boolean get() = reminders.isEmpty() || (reminders.size == 1 && minutes != null)

    /** The one call, without what it cannot say. */
    val body: CreateEventBody get() = event.copy(reminderMinutes = if (inOneCall) minutes else null)
}

/**
 * The creation of one event, from the first "save" of its form until the server has it as the form says. A creation whose
 * answer was lost never makes a second event, which would invite its guests a second time ([CreateOnce]). One that arrived
 * with what the form said then is brought to what it says now.
 *
 * What it deletes to make it elsewhere is first written on the phone ([HeldMove]); [from]: such a record of before, opened
 * again.
 */
internal class EventCreation(
    private val api: CalendarApi,
    private val zone: ZoneId,
    keys: CreateKeys,
    times: CreateTimes,
    private val moves: UnfinishedMoves,
    kept: KeptMoves,
    from: KeptMove? = null,
    private val calendar: (String) -> Calendar?,
) {
    /**
     * On the server. [has]: what it is there, null when that is not known. [guests]: it may have some. [leaving]: its
     * deletion was asked, to make it on another account, and had no answer.
     */
    private class Made(var id: String, var has: CreateEventBody?, var reminders: List<Reminder>?, var guests: Boolean, var leaving: Boolean = false)

    private var made: Made? = null
    private var shown: Map<String, Boolean>? = null
    private val record = HeldMove(kept, MoveKind.Event, WantedEvent.serializer(), from) { it.event.summary.orEmpty() }
    private val tries: CreateOnce<WantedEvent, CalendarCreateEvent200Response> =
        CreateOnce(keys, times, SentWithoutAnswer(times.settleMs) { there(it.event) }, idOf = { it.eventId }, sending = record::sending) { wanted, key ->
            api.calendarCreateEvent(wanted.body, key).bodyOrThrow()
        }

    /** The event, once the server has it. */
    val eventId: String? get() = made?.id

    /** The server has the event, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.mayBeThere

    private var takenAway = false

    /** Nobody could tell what became of the event of [KeptMove]. */
    private var unsure = false

    /** The event was deleted from its first account, and is not known to be on the other one yet. */
    val removed: Removed? get() = if (!takenAway) null else if (tries.mayBeThere || unsure) Removed.Unsure else Removed.NotMade

    /** The record of the event it deleted, while there is one. */
    val move: String? get() = record.id

    init {
        if (from != null) {
            val earlier = record.earlier(from)
            tries.resume(earlier)
            if (from.end == MoveEnd.Untouched) {
                val guests = earlier.made?.let { !it.second.event.attendees.isNullOrEmpty() } ?: true
                made = Made(from.original.id, has = null, reminders = null, guests = guests)
            } else {
                takenAway = true
                unsure = from.end == MoveEnd.Unsure
            }
        }
    }

    /** The form is closed; what it deleted and did not make goes on without it. */
    fun close() = record.close()

    private var cancellation: AgendaNotice.Kind? = null
    private var invitation: AgendaNotice.Kind? = null

    /** What the guests were not told, of what the server did for this form. */
    val mailFailure: AgendaNotice.Kind? get() = cancellation ?: invitation

    /** A later mail to the guests makes up for one that failed. */
    private fun invited(sent: Int?, error: String?, code: String?) {
        val failure = mailFailure(error, code)
        if (failure != null || (sent ?: 0) > 0) invitation = failure
    }

    suspend fun prepare() = tries.prepare()

    /**
     * [left]: how a save that deleted the event to make it on another account ended (null: well), when its screen was left
     * meanwhile. Any other save ends with its screen.
     */
    suspend fun save(wanted: WantedEvent, left: (Exception?) -> Unit = {}) = record.during { saveNow(wanted, left) }

    private suspend fun saveNow(wanted: WantedEvent, left: (Exception?) -> Unit) {
        val event = made
        if (event != null) {
            when (finish(event, wanted)) {
                End.Done -> return record.erase()
                End.Elsewhere -> return moves.toTheEnd(left) {
                    record.during {
                        takeAway(event, wanted)
                        createAnew(wanted, left)
                    }
                }
                End.TakenAway -> takenAway = true
            }
        }
        if (takenAway) moves.toTheEnd(left) { record.during { createAnew(wanted, left) } } else use(create(wanted) { tries.create(it) }, wanted, left)
    }

    private suspend fun createAnew(wanted: WantedEvent, left: (Exception?) -> Unit) {
        takenAway = true
        unsure = false
        val created = try {
            create(wanted) { tries.createAnew(it) }
        } catch (e: CreatedThenDeletedException) {
            // Somebody else's delete, no longer ours.
            takenAway = false
            record.gone()
            throw e
        } catch (e: CannotTellException) {
            takenAway = false
            throw e
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!tries.mayBeThere) record.nothingSent()
            throw e
        }
        takenAway = false
        use(created, wanted, left)
    }

    private suspend fun <R> create(wanted: WantedEvent, how: suspend (WantedEvent) -> R): R {
        made = null
        shown = null
        return how(wanted)
    }

    private suspend fun use(created: Created<WantedEvent, CalendarCreateEvent200Response>, wanted: WantedEvent, left: (Exception?) -> Unit) = when (created) {
        is Created.Now -> {
            created.value.run { invited(invitesSent, inviteError, inviteErrorCode) }
            made = wanted.madeAs(created.value.eventId)
            save(wanted, left)
        }
        is Created.Before -> {
            made = created.asked.madeAs(created.id, created.exact, created.tried)
            save(wanted, left)
        }
    }

    private fun WantedEvent.madeAs(id: String, exact: Boolean = true, tried: List<WantedEvent> = listOf(this)) = Made(
        id,
        has = event.takeIf { exact },
        reminders = reminders.takeIf { exact && inOneCall },
        guests = tried.any { !it.event.attendees.isNullOrEmpty() },
    )

    private enum class End {
        Done,

        /** It is on another account than the calendar wanted: to be deleted, and made there. */
        Elsewhere,

        /** Our own delete did it, whatever was heard of it. */
        TakenAway,
    }

    /** Brings [event] to what the form says, where the server can. */
    private suspend fun finish(event: Made, wanted: WantedEvent): End = when (onEvent(event) { bring(event, wanted) }) {
        true -> End.Done
        false -> End.Elsewhere
        null -> {
            made = null
            if (!event.leaving) {
                record.gone()
                throw CreatedThenDeletedException()
            }
            End.TakenAway
        }
    }

    /** Null: it is deleted. */
    private suspend fun <R : Any> onEvent(event: Made, act: suspend () -> R): R? {
        val moved = { id: String ->
            event.id = id
            event.has = null
            event.reminders = null
        }
        return try {
            tries.onMade(event.id, moved) { act() }
        } catch (e: CannotTellException) {
            made = null
            throw e
        }
    }

    private suspend fun takeAway(event: Made, wanted: WantedEvent) {
        val form = wanted.event
        // On the disk before the delete leaves.
        record.begin(event.id, place = null, tries.madeBy, wanted, tries.nextKey())
        val gone = try {
            onEvent(event) {
                api.calendarDeleteEvent(event.id, CalendarDeleteEventRequest(lang = form.lang, timezone = zone.id), scope = EditScope.All.wire).bodyOrThrow()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.leavesDoubt()) event.leaving = true
            if (!event.leaving) record.refused(e)
            throw e
        }
        record.deleted()
        // Nothing to say of the mail of a delete that is not ours, or whose answer was lost.
        if (gone != null) cancellation = mailFailure(gone.inviteError, gone.inviteErrorCode)
    }

    /**
     * False when the event is on another account than the calendar wanted, which only the server knows: one of the calendars
     * tried may be there without the event ever having been. An older server gives no code, and its refusal stays one: the
     * event is deleted on this code alone.
     */
    private suspend fun bring(event: Made, wanted: WantedEvent): Boolean {
        val form = wanted.event
        if (event.has != form) {
            event.has = null
            event.guests = event.guests || !form.attendees.isNullOrEmpty()
            val done = try {
                api.calendarUpdateEvent(event.id, form.asUpdate(event.guests)).bodyOrThrow()
            } catch (e: ApiException) {
                if (e.status == 400 && e.payload?.code == "other_account") return false
                throw e
            }
            event.leaving = false
            invited(done.invitesSent, done.inviteError, done.inviteErrorCode)
            event.has = form
        }
        if (event.reminders != wanted.reminders) {
            api.calendarSetEventReminders(event.id, CalendarSetEventRemindersRequest(reminders = wanted.reminders)).bodyOrThrow()
            event.reminders = wanted.reminders
        }
        return true
    }

    /** Every field: what the server has of the event may not be known. Guests only if it ever had some. */
    private fun CreateEventBody.asUpdate(guests: Boolean) = UpdateEventBody(
        lang = lang,
        timezone = Patch.ofNotNull(timezone),
        summary = summary,
        location = Patch.of(location),
        description = Patch.of(description),
        allDay = allDay,
        start = start,
        end = end,
        recurrence = Patch.of(recurrence?.let { UpdateEventBodyRecurrence(freq = UpdateEventBodyRecurrence.Freq.valueOf(it.freq.name)) }),
        attendees = if (guests) attendees.orEmpty() else null,
        scope = EditScope.All.wire,
        calendarId = calendarId,
        color = Patch.of(color),
    )

    /** The events that say what [event] does, null when the server does not show them. */
    private suspend fun there(event: CreateEventBody): Set<String>? {
        // The server lists only the calendars shown, a choice another device may have changed since the first try.
        if (tries.inDoubt && shown == null) shown = look { api.calendarListCalendars().bodyOrThrow() }?.associate { it.id to it.visible }
        val visible = shown?.let { it[event.calendarId] } ?: calendar(event.calendarId)?.visible
        if (visible == false) return null
        val answer = api.eventsAround(event.start.orEmpty(), event.allDay == true, zone)
        if (answer.truncated == true) return null
        return answer.events.filter { it.says(event) }.map { it.eventId }.toSet()
    }
}

/** The events at the moment one starts: a few, whatever the calendars hold. */
internal suspend fun CalendarApi.eventsAround(start: String, allDay: Boolean, zone: ZoneId): CalendarListEvents200Response {
    val (from, to) = if (allDay) {
        val day = LocalDate.parse(start.take(10)).atStartOfDay(zone)
        day.toInstant() to day.plusDays(1).toInstant()
    } else {
        // An event may end as it starts.
        val at = Instant.parse(start)
        at.minus(1, ChronoUnit.MINUTES) to at.plus(1, ChronoUnit.MINUTES)
    }
    return calendarListEvents(from.toString(), to.toString(), zone.id).bodyOrThrow()
}

/**
 * Whether this is [event] as it was sent. The times are instants, whatever the zone of the phone. Left out: the colour,
 * the reminders and the name of the zone, which some calendar servers do not keep as they were sent.
 */
internal fun Occurrence.says(event: CreateEventBody): Boolean {
    val guests = event.attendees.orEmpty().map { it.email.trim().lowercase() }
    val there = attendees.mapNotNull { it.email?.trim()?.lowercase() }
    return calendarId == event.calendarId &&
        allDay == (event.allDay == true) && sameTime(start, event.start) && sameTime(end, event.end) &&
        summary.evenSpaces() == event.summary.evenSpaces() &&
        location.evenSpaces() == event.location.evenSpaces() &&
        description.evenSpaces() == event.description.evenSpaces() &&
        isRecurring == (event.recurrence != null) &&
        (recurrence == null || recurrence?.freq?.name == event.recurrence?.freq?.name) &&
        if (guests.isEmpty()) there.isEmpty() else there.containsAll(guests - organizer?.email?.trim()?.lowercase().orEmpty())
}

private fun Occurrence.sameTime(here: String, sent: String?): Boolean =
    if (allDay) here.take(10) == sent?.take(10) else runCatching { Instant.parse(here).epochSecond == Instant.parse(sent).epochSecond }.getOrDefault(false)

private fun String?.evenSpaces(): String = orEmpty().trim().replace(Regex("\\s+"), " ")
