package io.selfhostr.plimail.feature.agenda

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CalendarSetEventRemindersRequest
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.MoveEnd
import io.selfhostr.plimail.core.auth.MoveHandler
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveOriginal
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.serialization.json.JsonElement
import javax.inject.Inject

/** The events deleted from one account to be made on another, whose form is gone ([EventCreation]). */
class EventMoves @Inject constructor(
    private val api: CalendarApi,
    private val notices: AgendaNotices,
    private val reminders: ReminderScheduler,
) : MoveHandler {
    override val kind = MoveKind.Event

    private fun wanted(content: JsonElement) = PlimailHttp.json.decodeFromJsonElement(WantedEvent.serializer(), content)

    /** The one route that reads an event by its id alone. */
    override suspend fun read(original: MoveOriginal) {
        api.calendarGetEventReminders(original.id, null).bodyOrThrow()
    }

    override suspend fun create(content: JsonElement, key: String, again: Boolean): String {
        val wanted = wanted(content)
        val person = notices.person
        val made = api.calendarCreateEvent(wanted.body, key).bodyOrThrow()
        val untold = mailFailure(made.inviteError, made.inviteErrorCode)
        if (untold != null && !again) notices.say(AgendaNotice(untold, wanted.event.summary.orEmpty()), person)
        return made.eventId
    }

    override suspend fun complete(content: JsonElement, id: String) {
        val wanted = wanted(content)
        if (!wanted.inOneCall) api.calendarSetEventReminders(id, CalendarSetEventRemindersRequest(reminders = wanted.reminders)).bodyOrThrow()
    }

    override fun tell(move: KeptMove) {
        val kind = when (move.end) {
            MoveEnd.Untouched -> AgendaNotice.Kind.Untouched
            MoveEnd.Removed -> AgendaNotice.Kind.Removed
            MoveEnd.Unsure -> AgendaNotice.Kind.RemovedUnsure
            null -> AgendaNotice.Kind.UnderWay
        }
        notices.say(AgendaNotice(kind, move.title, move.id))
    }

    override fun over(move: String, made: Boolean) {
        notices.over(move)
        if (made) {
            notices.changed()
            reminders.reschedule()
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
interface EventMovesModule {
    @Binds
    @IntoSet
    fun eventMoves(moves: EventMoves): MoveHandler
}
