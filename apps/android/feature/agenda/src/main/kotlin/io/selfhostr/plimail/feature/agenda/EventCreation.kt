package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.CalendarDeleteEventRequest
import io.selfhostr.plimail.api.models.CalendarListEvents200Response
import io.selfhostr.plimail.api.models.CalendarSetEventRemindersRequest
import io.selfhostr.plimail.api.models.CreateEventBody
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.api.models.Reminder
import io.selfhostr.plimail.api.models.UpdateEventBody
import io.selfhostr.plimail.api.models.UpdateEventBodyRecurrence
import io.selfhostr.plimail.core.network.ApiException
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
 * answer was lost is looked for before another one goes: a second event would invite its guests a second time. One that
 * arrived with what the form said then is brought to what it says now.
 */
internal class EventCreation(
    private val api: CalendarApi,
    private val zone: ZoneId,
    settleMs: Long,
    private val calendar: (String) -> Calendar?,
) {
    /** On the server. [has]: what it is there, null when a change of it had no answer. */
    private class Made(val id: String, var calendarId: String, var has: CreateEventBody?, var reminders: List<Reminder>?, var guests: Boolean)

    private var made: Made? = null
    private var shown: Map<String, Boolean>? = null
    private val tries = SentWithoutAnswer<WantedEvent>(settleMs) { there(it.event) }

    /** The server has the event, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.inDoubt

    suspend fun save(wanted: WantedEvent) {
        if (made == null && tries.inDoubt) {
            // The server lists only the calendars shown, a choice another device may have changed since.
            shown = look { api.calendarListCalendars().bodyOrThrow() }?.associate { it.id to it.visible }
            made = tries.arrived()?.let { it.content.madeAs(it.id) }?.also { tries.forget() }
        }
        made?.let { if (finish(it, wanted)) return }
        made = null
        val id = tries.send(wanted) {
            api.calendarCreateEvent(wanted.event.copy(reminderMinutes = if (wanted.inOneCall) wanted.minutes else null)).bodyOrThrow().eventId
        }
        finish(wanted.madeAs(id).also { made = it }, wanted)
    }

    private fun WantedEvent.madeAs(id: String) =
        Made(id, event.calendarId, event, if (inOneCall) reminders else null, guests = !event.attendees.isNullOrEmpty())

    /** Brings [event] to what the form says; false when it is not there any more and is to be created. */
    private suspend fun finish(event: Made, wanted: WantedEvent): Boolean {
        val form = wanted.event
        if (event.calendarId != form.calendarId && calendar(event.calendarId)?.accountId != calendar(form.calendarId)?.accountId) {
            // The server moves no event from one account to another.
            ifThere { api.calendarDeleteEvent(event.id, CalendarDeleteEventRequest(lang = form.lang, timezone = zone.id), scope = EditScope.All.wire).bodyOrThrow() }
            return false
        }
        if (event.has != form) {
            event.has = null
            event.guests = event.guests || !form.attendees.isNullOrEmpty()
            ifThere { api.calendarUpdateEvent(event.id, form.asUpdate(event.guests)).bodyOrThrow() } ?: return false
            event.has = form
            event.calendarId = form.calendarId
        }
        if (event.reminders != wanted.reminders) {
            ifThere { api.calendarSetEventReminders(event.id, CalendarSetEventRemindersRequest(reminders = wanted.reminders)).bodyOrThrow() } ?: return false
            event.reminders = wanted.reminders
        }
        return true
    }

    /** Null when the event is gone from the server. */
    private suspend fun <T : Any> ifThere(call: suspend () -> T): T? = try {
        call()
    } catch (e: ApiException) {
        if (e.status == 404) null else throw e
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
