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
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateOnce
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.Created
import io.selfhostr.plimail.core.network.CreatedThenDeletedException
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.SentWithoutAnswer
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.look
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** What the form says, as it is sent: [event] without its reminders, and the [reminders] apart. */
internal data class WantedEvent(val event: CreateEventBody, val reminders: List<Reminder>, val minutes: Int?) {
    /** `reminderMinutes` can say them alone; else the whole list goes by `calendar.setEventReminders`. */
    val inOneCall: Boolean get() = reminders.isEmpty() || (reminders.size == 1 && minutes != null)
}

/**
 * The creation of one event, from the first "save" of its form until the server has it as the form says. A creation whose
 * answer was lost never makes a second event, which would invite its guests a second time ([CreateOnce]). One that arrived
 * with what the form said then is brought to what it says now.
 */
internal class EventCreation(
    private val api: CalendarApi,
    private val zone: ZoneId,
    keys: CreateKeys,
    times: CreateTimes,
    private val calendar: (String) -> Calendar?,
) {
    /**
     * On the server. [has]: what it is there, null when that is not known. [calendars]: the one it is in, or those it may
     * be in. [guests]: it may have some.
     */
    private class Made(var id: String, var calendars: Set<String>, var has: CreateEventBody?, var reminders: List<Reminder>?, var guests: Boolean)

    private var made: Made? = null
    private var shown: Map<String, Boolean>? = null
    private val tries: CreateOnce<WantedEvent, CalendarCreateEvent200Response> =
        CreateOnce(keys, times, SentWithoutAnswer(times.settleMs) { there(it.event) }, idOf = { it.eventId }) { wanted, key ->
            val body = wanted.event.copy(reminderMinutes = if (wanted.inOneCall) wanted.minutes else null)
            api.calendarCreateEvent(body, key).bodyOrThrow()
        }

    /** The server has the event, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.mayBeThere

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

    suspend fun save(wanted: WantedEvent) {
        made?.let { if (finish(it, wanted)) return }
        made = null
        shown = null
        when (val created = tries.create(wanted)) {
            is Created.Now -> {
                created.value.run { invited(invitesSent, inviteError, inviteErrorCode) }
                finish(wanted.madeAs(created.value.eventId).also { made = it }, wanted)
            }
            is Created.Before -> {
                made = created.asked.madeAs(created.id, created.exact, created.tried)
                save(wanted)
            }
        }
    }

    private fun WantedEvent.madeAs(id: String, exact: Boolean = true, tried: List<WantedEvent> = listOf(this)) = Made(
        id,
        calendars = tried.map { it.event.calendarId }.toSet(),
        has = event.takeIf { exact },
        reminders = reminders.takeIf { exact && inOneCall },
        guests = tried.any { !it.event.attendees.isNullOrEmpty() },
    )

    /** Brings [event] to what the form says; false when it was taken away from another account and is to be created. */
    private suspend fun finish(event: Made, wanted: WantedEvent): Boolean {
        val elsewhere = event.calendars.any { inAnotherAccount(it, wanted.event.calendarId) }
        val moved = { id: String ->
            event.id = id
            event.has = null
            event.reminders = null
        }
        val done = try {
            tries.onMade(event.id, moved) { id -> if (elsewhere) takeAway(id, wanted.event) else bring(event, wanted) }
        } catch (e: CannotTellException) {
            made = null
            throw e
        }
        if (done == null && !elsewhere) {
            made = null
            throw CreatedThenDeletedException()
        }
        return !elsewhere
    }

    /** The server moves no event from one account to another. A calendar no longer known says nothing: nothing is deleted for it. */
    private fun inAnotherAccount(one: String, other: String): Boolean {
        val accounts = listOf(one, other).map { calendar(it)?.accountId ?: return false }
        return accounts[0] != accounts[1]
    }

    private suspend fun takeAway(id: String, form: CreateEventBody) {
        val gone = api.calendarDeleteEvent(id, CalendarDeleteEventRequest(lang = form.lang, timezone = zone.id), scope = EditScope.All.wire).bodyOrThrow()
        cancellation = mailFailure(gone.inviteError, gone.inviteErrorCode)
    }

    private suspend fun bring(event: Made, wanted: WantedEvent) {
        val form = wanted.event
        if (event.has != form) {
            event.has = null
            event.guests = event.guests || !form.attendees.isNullOrEmpty()
            val done = api.calendarUpdateEvent(event.id, form.asUpdate(event.guests)).bodyOrThrow()
            invited(done.invitesSent, done.inviteError, done.inviteErrorCode)
            event.has = form
            event.calendars = setOf(form.calendarId)
        }
        if (event.reminders != wanted.reminders) {
            api.calendarSetEventReminders(event.id, CalendarSetEventRemindersRequest(reminders = wanted.reminders)).bodyOrThrow()
            event.reminders = wanted.reminders
        }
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
