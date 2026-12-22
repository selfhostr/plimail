package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.ui.clockText
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The pushes beyond new mail this app can show, sent in `features` of every registration (specs/api/push.md#features):
 * an install that did not declare `chat` never gets a chat push. Each registration replaces the list.
 */
val PUSH_FEATURES: List<String> = listOf("calendar_reminder", "chat", "chat_read")

/** The decrypted push of a reminder (specs/api/push.md#calendar-reminder). */
@Serializable
data class CalendarReminderPayload(
    val v: Int,
    val type: String,
    /** `<eventId>|<recurrenceId or empty>|<minute>`: one reminder of one occurrence. */
    val key: String,
    val eventId: String,
    val recurrenceId: String? = null,
    val at: String? = null,
    /** UTC ISO, or `YYYY-MM-DD` for an all-day event. */
    val start: String,
    val end: String? = null,
    val allDay: Boolean = false,
    /** Only when the install registered with previews. */
    val summary: String? = null,
    val location: String? = null,
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** Null for anything else than a version 1 `calendar_reminder`. */
        fun parse(plain: ByteArray): CalendarReminderPayload? = try {
            json.decodeFromString(serializer(), plain.decodeToString()).takeIf { it.v == 1 && it.type == TYPE }
        } catch (e: IllegalArgumentException) {
            null
        }

        const val TYPE = "calendar_reminder"
    }
}

/**
 * What the reminder's notification shows: [title] the summary (else « Rendez-vous »), [text] the local time of the
 * start and the location (« 14:00 · Salle 4 », « Toute la journée »), [whenMillis] the start. [tag] and [id] come
 * from the key, as for the reminders the phone sets itself (feature:agenda `ReminderNotifier`), so a second delivery
 * or the local alarm of the same reminder replaces the first.
 */
data class ReminderNotice(
    val title: String,
    val text: String,
    val tag: String,
    val id: Int,
    val whenMillis: Long,
    val eventId: String,
    val recurrenceId: String?,
    val start: String,
) {
    companion object {
        /** The notification id of a reminder; the tag tells them apart. Same as feature:agenda's. */
        const val ID = 1

        fun of(
            p: CalendarReminderPayload,
            zone: ZoneId,
            untitled: String,
            allDayLabel: String,
            h24: Boolean = true,
        ): ReminderNotice {
            val whenMillis: Long
            val time: String
            if (p.allDay) {
                whenMillis = LocalDate.parse(p.start.take(10)).atStartOfDay(zone).toInstant().toEpochMilli()
                time = allDayLabel
            } else {
                val start = Instant.parse(p.start)
                whenMillis = start.toEpochMilli()
                time = clockText(start.atZone(zone).toLocalTime(), h24)
            }
            val location = p.location?.trim()?.takeIf { it.isNotEmpty() }
            return ReminderNotice(
                title = p.summary?.trim()?.takeIf { it.isNotEmpty() } ?: untitled,
                text = if (location != null) "$time · $location" else time,
                tag = "reminder:${p.key}",
                id = ID,
                whenMillis = whenMillis,
                eventId = p.eventId,
                recurrenceId = p.recurrenceId?.takeIf { it.isNotEmpty() },
                start = p.start,
            )
        }
    }
}

/** The extras of a reminder's intent: the event to open in the Agenda (`MainActivity` reads them). */
const val EXTRA_OPEN_EVENT_ID = "io.selfhostr.plimail.extra.OPEN_EVENT_ID"
const val EXTRA_OPEN_EVENT_RECURRENCE_ID = "io.selfhostr.plimail.extra.OPEN_EVENT_RECURRENCE_ID"

/** The start of the event (ISO or `YYYY-MM-DD`): the day the Agenda shows while it finds the event. */
const val EXTRA_OPEN_EVENT_START = "io.selfhostr.plimail.extra.OPEN_EVENT_START"
