package io.selfhostr.plimail.feature.agenda

import android.app.TimePickerDialog
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.ui.uses24Hour
import java.time.DayOfWeek
import java.time.LocalTime
import java.time.format.TextStyle as DayStyle

// Working hours: outside them, and all day on the days not worked, the hour grid of the "Jour" and "3 jours"
// views is shaded. The value belongs in the account's preferences (web and iOS read the same one); until that
// preference is frozen on the server, it lives on the phone behind [WorkingHoursRepository].

/** The hours worked, [start] to [end] (end after start), on [days]. Default: 08:00 to 18:00, Monday to Friday. */
data class WorkingHours(
    val start: LocalTime = LocalTime.of(8, 0),
    val end: LocalTime = LocalTime.of(18, 0),
    val days: Set<DayOfWeek> = Weekdays,
) {
    fun works(day: DayOfWeek): Boolean = day in days

    /** The minutes of a [day] outside the working hours, as `from until to` ranges (the whole day when not worked). */
    fun offMinutes(day: DayOfWeek): List<IntRange> {
        if (!works(day)) return listOf(0 until DayMinutes)
        val from = start.minuteOfDay
        val to = end.minuteOfDay
        return listOfNotNull((0 until from).takeUnless { it.isEmpty() }, (to until DayMinutes).takeUnless { it.isEmpty() })
    }

    /** Where the discreet lines go: the start and the end of the working hours, on a day worked only. */
    fun edgeMinutes(day: DayOfWeek): List<Int> = if (works(day)) listOf(start.minuteOfDay, end.minuteOfDay) else emptyList()

    /** A new start; the end moves an hour after it when it would come first. Refused (unchanged) past 23:00. */
    fun withStart(time: LocalTime): WorkingHours = when {
        time < end -> copy(start = time)
        time.minuteOfDay + 60 < DayMinutes -> copy(start = time, end = time.plusHours(1))
        else -> this
    }

    /** A new end; the start moves an hour before it when it would come after. Refused (unchanged) before 01:00. */
    fun withEnd(time: LocalTime): WorkingHours = when {
        time > start -> copy(end = time)
        time.minuteOfDay >= 60 -> copy(start = time.minusHours(1), end = time)
        else -> this
    }

    fun toggle(day: DayOfWeek): WorkingHours = copy(days = if (day in days) days - day else days + day)

    /** The shape of the preferences: `HH:mm` times and the days 0 (Sunday) to 6, as `quietHours`. */
    fun toWire(): WorkingHoursWire = WorkingHoursWire(
        start = formatTime(start),
        end = formatTime(end),
        days = days.map { it.value % 7 }.sorted(),
    )

    companion object {
        val Weekdays: Set<DayOfWeek> = setOf(DayOfWeek.MONDAY, DayOfWeek.TUESDAY, DayOfWeek.WEDNESDAY, DayOfWeek.THURSDAY, DayOfWeek.FRIDAY)
        val Default = WorkingHours()

        /** Back from the wire; anything unreadable, or an end not after the start, gives the default. */
        fun fromWire(wire: WorkingHoursWire?): WorkingHours {
            wire ?: return Default
            val start = parseClock(wire.start) ?: return Default
            val end = parseClock(wire.end) ?: return Default
            if (end <= start) return Default
            val days = wire.days.filter { it in 0..6 }.map { DayOfWeek.of(if (it == 0) 7 else it) }.toSet()
            return WorkingHours(start, end, days)
        }

        private fun parseClock(text: String): LocalTime? = runCatching { LocalTime.parse(text) }.getOrNull()
    }
}

/** The preference as the server would hold it (its exact name and shape wait for the API). */
data class WorkingHoursWire(val start: String, val end: String, val days: List<Int>)

private const val DayMinutes = 24 * 60

private val LocalTime.minuteOfDay: Int get() = hour * 60 + minute

/** Where the working hours are kept: the phone for now, the account's preferences once the server has them. */
interface WorkingHoursRepository {
    suspend fun load(): WorkingHours
    suspend fun save(hours: WorkingHours)
}

class InMemoryWorkingHoursRepository(var hours: WorkingHours = WorkingHours.Default) : WorkingHoursRepository {
    override suspend fun load(): WorkingHours = hours
    override suspend fun save(hours: WorkingHours) {
        this.hours = hours
    }
}

/** On the phone, in the agenda's preferences, in the wire shape so the server swap keeps the same codec. */
class SharedPreferencesWorkingHoursRepository(context: Context) : WorkingHoursRepository {
    private val prefs = context.getSharedPreferences("agenda", Context.MODE_PRIVATE)

    override suspend fun load(): WorkingHours {
        val start = prefs.getString("workStart", null) ?: return WorkingHours.Default
        val end = prefs.getString("workEnd", null) ?: return WorkingHours.Default
        val days = prefs.getString("workDays", null)?.split(',')?.mapNotNull { it.trim().toIntOrNull() } ?: return WorkingHours.Default
        return WorkingHours.fromWire(WorkingHoursWire(start, end, days))
    }

    override suspend fun save(hours: WorkingHours) {
        val wire = hours.toWire()
        prefs.edit {
            putString("workStart", wire.start)
            putString("workEnd", wire.end)
            putString("workDays", wire.days.joinToString(","))
        }
    }
}

/** The shade of the hours not worked: the theme's second surface, a step off the agenda's canvas. */
@Composable
internal fun offHoursShade() = PlimailTheme.colors.surface2

/** The days of the week from Monday, as the French calendar. */
private val WeekOrder = listOf(
    DayOfWeek.MONDAY, DayOfWeek.TUESDAY, DayOfWeek.WEDNESDAY, DayOfWeek.THURSDAY, DayOfWeek.FRIDAY, DayOfWeek.SATURDAY, DayOfWeek.SUNDAY,
)

/** "Heures de travail" of the Agendas sheet: the start, the end, the days worked, and what they change. */
@Composable
internal fun WorkingHoursSection(hours: WorkingHours, onChange: (WorkingHours) -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(14.dp)
    val h24 = uses24Hour()
    val context = LocalContext.current
    Text(
        stringResource(R.string.working_hours_title),
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).semantics { heading() },
        fontSize = 13.sp,
        fontWeight = FontWeight.Medium,
        color = colors.ink2,
    )
    Column(
        Modifier
            .padding(start = 16.dp, end = 16.dp, bottom = 8.dp)
            .fillMaxWidth()
            .background(colors.surface2, shape)
            .border(1.dp, colors.line, shape),
    ) {
        ClockRow(stringResource(R.string.working_hours_start), hours.start, h24) { pick(context, hours.start, h24) { onChange(hours.withStart(it)) } }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        ClockRow(stringResource(R.string.working_hours_end), hours.end, h24) { pick(context, hours.end, h24) { onChange(hours.withEnd(it)) } }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            WeekOrder.forEach { day -> DayToggle(day, hours.works(day)) { onChange(hours.toggle(day)) } }
        }
    }
    Text(
        stringResource(R.string.working_hours_hint),
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
        fontSize = 13.sp,
        color = colors.ink2,
    )
}

private fun pick(context: Context, at: LocalTime, h24: Boolean, onPick: (LocalTime) -> Unit) {
    TimePickerDialog(context, { _, hour, minute -> onPick(LocalTime.of(hour, minute)) }, at.hour, at.minute, h24).show()
}

/** "Début" or "Fin": the time in the user's clock; a tap opens Android's time picker, as the quiet hours do. */
@Composable
private fun ClockRow(title: String, time: LocalTime, h24: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, fontSize = 15.sp, color = colors.ink, modifier = Modifier.weight(1f))
        Box(Modifier.clip(RoundedCornerShape(8.dp)).background(colors.surfaceRaised).padding(horizontal = 10.dp, vertical = 6.dp)) {
            Text(formatTime(time, h24), style = TextStyle(fontSize = 15.sp, fontFeatureSettings = "tnum"), color = colors.ink)
        }
    }
}

/** A day of the week, filled when it is worked. */
@Composable
private fun DayToggle(day: DayOfWeek, on: Boolean, onToggle: () -> Unit) {
    val colors = PlimailTheme.colors
    val name = day.getDisplayName(DayStyle.FULL_STANDALONE, French)
    // A 48 dp target around a 40 dp disc: seven of them fit the card on a 360 dp phone.
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .toggleable(value = on, role = Role.Checkbox, onValueChange = { onToggle() })
            .semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(40.dp)
                .background(if (on) colors.primary else colors.surfaceRaised, CircleShape)
                .border(1.dp, if (on) colors.primary else colors.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                day.getDisplayName(DayStyle.NARROW_STANDALONE, French).uppercase(French),
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (on) colors.onPrimary else colors.ink2,
            )
        }
    }
}
