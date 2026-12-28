package io.selfhostr.plimail.feature.agenda

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton

/**
 * An event to show, from a tapped reminder: [eventId] and [recurrenceId] (null: not one occurrence of a series) as
 * the push gave them, [start] (ISO or `YYYY-MM-DD`) the day to show while the event is found.
 */
data class EventToOpen(val eventId: String, val recurrenceId: String?, val start: String) {
    fun day(zone: ZoneId): LocalDate? = runCatching {
        if (start.length == 10) LocalDate.parse(start) else Instant.parse(start).atZone(zone).toLocalDate()
    }.getOrNull()
}

/** What the app asks the Agenda to open; the Agenda's view model takes it, opens the event, then [consume]s it. */
@Singleton
class AgendaOpenRequests @Inject constructor() {
    private val _pending = MutableStateFlow<EventToOpen?>(null)
    val pending: StateFlow<EventToOpen?> = _pending.asStateFlow()

    fun open(event: EventToOpen) {
        _pending.value = event
    }

    fun forget() {
        _pending.value = null
    }

    fun consume(event: EventToOpen) {
        _pending.compareAndSet(event, null)
    }
}
