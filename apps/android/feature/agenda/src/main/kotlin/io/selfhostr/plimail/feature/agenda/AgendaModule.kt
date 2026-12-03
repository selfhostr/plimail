package io.selfhostr.plimail.feature.agenda

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.CalendarDeleteEvent200Response
import kotlinx.serialization.json.JsonObject
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.PATCH
import retrofit2.http.Path
import java.time.ZonedDateTime

/**
 * The one call the generated client cannot make: `calendar.updateEvent` with a field cleared, which needs an
 * explicit `null` (`recurrence`, `reminderMinutes`, `location`, `description`) while the generated models
 * leave nulls out. Same route and answer as `CalendarApi.calendarUpdateEvent`.
 */
interface AgendaRawApi {
    @PATCH("api/calendar/events/{eventId}")
    suspend fun updateEvent(@Path("eventId") eventId: String, @Body body: JsonObject): Response<CalendarDeleteEvent200Response>
}

@Module
@InstallIn(SingletonComponent::class)
object AgendaModule {
    @Provides
    fun rawApi(retrofit: Retrofit): AgendaRawApi = retrofit.create(AgendaRawApi::class.java)

    @Provides
    fun clock(): AgendaClock = AgendaClock { ZonedDateTime.now() }
}
