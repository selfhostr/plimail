package io.selfhostr.plimail.feature.agenda

import android.content.Context
import androidx.core.content.edit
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

    /** The phone for now; the account's preferences once the server has the working hours. */
    @Provides
    @Singleton
    fun workingHours(@ApplicationContext context: Context): WorkingHoursRepository = SharedPreferencesWorkingHoursRepository(context)

    @Provides
    fun reminders(scheduler: AlarmReminderScheduler): ReminderScheduler = scheduler
}

/** Plain preferences: which view the agenda opens on, and the invitations put off with "Plus tard". */
class SharedPreferencesAgendaViewStore(context: Context) : AgendaViewStore {
    private val prefs = context.getSharedPreferences("agenda", Context.MODE_PRIVATE)

    override var view: AgendaView
        // A view of an older version (Week) opens the day.
        get() = prefs.getString("view", null)?.let { saved -> AgendaView.entries.firstOrNull { it.name == saved } } ?: AgendaView.Day
        set(value) {
            prefs.edit { putString("view", value.name) }
        }

    override var later: Map<String, Long>
        get() = prefs.getStringSet("later", emptySet()).orEmpty().mapNotNull { entry ->
            val cut = entry.lastIndexOf('|')
            if (cut <= 0) null else entry.substring(cut + 1).toLongOrNull()?.let { entry.substring(0, cut) to it }
        }.toMap()
        set(value) {
            prefs.edit { putStringSet("later", value.map { (key, until) -> "$key|$until" }.toSet()) }
        }
}
