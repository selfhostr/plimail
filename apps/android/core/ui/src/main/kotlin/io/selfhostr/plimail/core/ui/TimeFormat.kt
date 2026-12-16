package io.selfhostr.plimail.core.ui

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.platform.LocalContext
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.inject.Singleton

/**
 * The user's clock (`timeFormat` of the API's preferences, Réglages > Apparence > Format de l'heure, iOS
 * `TimeFormat`): the phone's own, or 24 or 12 hours whatever the language. Every time Mail and Agenda show goes
 * through it. [wire] is the API's value; missing or unknown is [Auto].
 */
enum class TimeFormat(val wire: String) {
    Auto("auto"),
    TwelveHour("12"),
    TwentyFourHour("24"),
    ;

    /** Whether the clock runs to 24; [phone24] is the phone's own setting, which [Auto] follows. */
    fun uses24Hour(phone24: Boolean): Boolean = when (this) {
        TwentyFourHour -> true
        TwelveHour -> false
        Auto -> phone24
    }

    /** 14:30 as this clock writes it. */
    fun example(phone24: Boolean): String = clockText(LocalTime.of(14, 30), uses24Hour(phone24))

    companion object {
        fun of(wire: String?): TimeFormat = entries.firstOrNull { it.wire == wire } ?: Auto
    }
}

private val clock24 = DateTimeFormatter.ofPattern("HH:mm", Locale.FRENCH)
private val clock12 = DateTimeFormatter.ofPattern("h:mm a", Locale.US)
private val hour12 = DateTimeFormatter.ofPattern("h a", Locale.US)

/** "09:30" or "9:30 AM". */
fun clockText(time: LocalTime, h24: Boolean): String = (if (h24) clock24 else clock12).format(time)

/** An hour of the agenda's grid: "09:00" or "9 AM". */
fun hourText(hour: Int, h24: Boolean): String = LocalTime.of(hour, 0).let { if (h24) clock24.format(it) else hour12.format(it) }

/**
 * The clock of the signed-in screens, provided once over the NavHost. Null outside it (previews, screenshot
 * tests): the app's French 24-hour clock.
 */
val LocalTimeFormat = compositionLocalOf<TimeFormat?> { null }

/** Whether the times on screen run to 24, from [LocalTimeFormat] and the phone's own setting. */
@Composable
fun uses24Hour(): Boolean {
    val format = LocalTimeFormat.current ?: return true
    return format.uses24Hour(DateFormat.is24HourFormat(LocalContext.current))
}

/**
 * The clock last read from the server or chosen in Réglages, kept on the phone so the first frame and the
 * reminders' notifications (shown with no screen) already follow it, as iOS keeps it for its widgets.
 */
class TimeFormatStore(initial: TimeFormat = TimeFormat.Auto, private val save: (TimeFormat) -> Unit = {}) {
    private val _format = MutableStateFlow(initial)
    val format: StateFlow<TimeFormat> = _format.asStateFlow()

    fun set(format: TimeFormat) {
        if (_format.value == format) return
        _format.value = format
        save(format)
    }

    companion object {
        private const val PREFS = "appearance"
        private const val KEY = "timeFormat"

        private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        /** What the phone kept; [TimeFormat.Auto] until the server was read once. */
        fun stored(context: Context): TimeFormat = TimeFormat.of(prefs(context).getString(KEY, null))

        /** Whether a time shown outside the screens (a notification) runs to 24. */
        fun uses24Hour(context: Context): Boolean = stored(context).uses24Hour(DateFormat.is24HourFormat(context))

        internal fun persistent(context: Context): TimeFormatStore =
            TimeFormatStore(stored(context)) { prefs(context).edit().putString(KEY, it.wire).apply() }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object TimeFormatModule {
    @Provides
    @Singleton
    fun timeFormatStore(@ApplicationContext context: Context): TimeFormatStore = TimeFormatStore.persistent(context)
}
