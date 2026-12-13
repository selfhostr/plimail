package io.selfhostr.plimail.feature.tasks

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
object TasksModule {
    @Provides
    fun clock(): TasksClock = TasksClock { ZonedDateTime.now() }

    @Provides
    @Singleton
    fun enabledStore(@ApplicationContext context: Context): TasksEnabledStore = SharedPreferencesTasksEnabledStore(context)
}

/** The last answer for `tasksEnabled`, kept so the tab does not jump in once the server has answered. */
interface TasksEnabledStore {
    var enabled: Boolean
}

class SharedPreferencesTasksEnabledStore(context: Context) : TasksEnabledStore {
    private val prefs = context.getSharedPreferences("tasks", Context.MODE_PRIVATE)

    override var enabled: Boolean
        get() = prefs.getBoolean("enabled", false)
        set(value) {
            prefs.edit().putBoolean("enabled", value).apply()
        }
}
