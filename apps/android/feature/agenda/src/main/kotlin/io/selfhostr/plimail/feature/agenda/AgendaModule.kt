package io.selfhostr.plimail.feature.agenda

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import java.time.ZonedDateTime
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object AgendaModule {
    @Provides
    fun clock(): AgendaClock = AgendaClock { ZonedDateTime.now() }

    @Provides
    @Singleton
    fun viewStore(@ApplicationContext context: Context): AgendaViewStore = SharedPreferencesAgendaViewStore(context)

    @Provides
    fun reminders(scheduler: AlarmReminderScheduler): ReminderScheduler = scheduler
}

/** A plain preference: which view (month, week, list) the agenda opens on. */
class SharedPreferencesAgendaViewStore(context: Context) : AgendaViewStore {
    private val prefs = context.getSharedPreferences("agenda", Context.MODE_PRIVATE)

    override var view: AgendaView
        get() = prefs.getString("view", null)?.let { saved -> AgendaView.entries.firstOrNull { it.name == saved } } ?: AgendaView.Week
        set(value) {
            prefs.edit().putString("view", value.name).apply()
        }
}
