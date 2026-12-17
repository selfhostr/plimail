package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.uses24Hour
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.DayOfWeek
import java.time.LocalTime
import javax.inject.Inject

// Working hours, the `workingHours` preference of the account (shared with the web and iOS): whole hours of the
// day, `0 <= start < end <= 24`, default 8 to 18. Saturday and Sunday are never worked. Outside them the hour
// grid of the "Jour" and "3 jours" views is tinted, with a thin line where the working hours begin and end.

data class WorkingHours(val start: Int = 8, val end: Int = 18) {
    /** What the server accepts; anything else it answers with a 400. */
    val valid: Boolean get() = start in 0..23 && end in 1..24 && start < end

    /** Monday to Friday; the weekend is never worked. */
    fun works(day: DayOfWeek): Boolean = day != DayOfWeek.SATURDAY && day != DayOfWeek.SUNDAY

    /** The minutes of a [day] outside the working hours, as `from until to` ranges (the whole day when not worked). */
    fun offMinutes(day: DayOfWeek): List<IntRange> {
        if (!works(day)) return listOf(0 until DayMinutes)
        return listOfNotNull((0 until start * 60).takeUnless { it.isEmpty() }, (end * 60 until DayMinutes).takeUnless { it.isEmpty() })
    }

    /** Where the thin lines go: the start and the end of the working hours on a day worked, not at midnight. */
    fun edgeMinutes(day: DayOfWeek): List<Int> =
        if (!works(day)) emptyList() else listOfNotNull((start * 60).takeIf { start > 0 }, (end * 60).takeIf { end < 24 })

    /** The start may go from 0 to an hour before the end. */
    fun canMoveStart(by: Int): Boolean = copy(start = start + by).valid

    /** The end may go from an hour after the start to 24. */
    fun canMoveEnd(by: Int): Boolean = copy(end = end + by).valid

    /** The value of the preference, sent whole by `PATCH /api/auth/preferences`. */
    fun toJson(): JsonObject = JsonObject(mapOf("start" to JsonPrimitive(start), "end" to JsonPrimitive(end)))

    companion object {
        val Default = WorkingHours()

        /** The preference as read; missing or out of bounds, the default (as the server and the web do). */
        fun of(start: Int?, end: Int?): WorkingHours =
            if (start == null || end == null) Default else WorkingHours(start, end).takeIf { it.valid } ?: Default
    }
}

private const val DayMinutes = 24 * 60

/** Where the working hours are kept: the account's preferences. */
interface WorkingHoursRepository {
    suspend fun load(): WorkingHours

    /** Throws [IllegalArgumentException] for a value out of bounds, which is never sent. */
    suspend fun save(hours: WorkingHours)
}

/** `workingHours` of `GET /api/auth/preferences` (always there), replaced whole by `PATCH /api/auth/preferences`. */
class ServerWorkingHoursRepository @Inject constructor(private val api: AuthApi) : WorkingHoursRepository {
    override suspend fun load(): WorkingHours =
        api.authGetPreferences().bodyOrThrow().workingHours.let { WorkingHours.of(it?.start, it?.end) }

    override suspend fun save(hours: WorkingHours) {
        require(hours.valid) { "workingHours out of bounds: $hours" }
        api.authPatchPreferences(mapOf("workingHours" to hours.toJson())).bodyOrThrow()
    }
}

class InMemoryWorkingHoursRepository(var hours: WorkingHours = WorkingHours.Default) : WorkingHoursRepository {
    override suspend fun load(): WorkingHours = hours
    override suspend fun save(hours: WorkingHours) {
        require(hours.valid)
        this.hours = hours
    }
}

/**
 * The two tints of the grid, as on the web (noe/calendar-working-hours): the theme ink (darker in light, lighter
 * in dark) over a transparent column, so they stay neutral. Set them here, nowhere else: [OffHoursTint] for a
 * weekday outside the working hours, [WeekendTint], clearly stronger, for the whole of Saturday and Sunday.
 */
internal const val OffHoursTint = 0.05f
internal const val WeekendTint = 0.12f

/** The tint of a day's hours not worked: light on a weekday, stronger on the weekend. */
@Composable
internal fun offHoursShade(weekend: Boolean = false): Color = PlimailTheme.colors.ink.copy(alpha = if (weekend) WeekendTint else OffHoursTint)

/** "17:00", "24:00"; with a 12-hour clock "5 PM", and 24 is midnight. */
internal fun hourLabel(hour: Int, h24: Boolean): String = when {
    hour == 24 && h24 -> "24:00"
    else -> formatTime(LocalTime.of(hour % 24, 0), h24)
}

/** "Heures de travail" of the Agendas sheet: the start and the end, in whole hours, a step at a time. */
@Composable
internal fun WorkingHoursSection(hours: WorkingHours, onChange: (WorkingHours) -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(14.dp)
    val h24 = uses24Hour()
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
        HourRow(
            title = stringResource(R.string.working_hours_start),
            value = hourLabel(hours.start, h24),
            earlier = stringResource(R.string.working_hours_start_earlier),
            later = stringResource(R.string.working_hours_start_later),
            canEarlier = hours.canMoveStart(-1),
            canLater = hours.canMoveStart(1),
            onStep = { by -> onChange(hours.copy(start = hours.start + by)) },
        )
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        HourRow(
            title = stringResource(R.string.working_hours_end),
            value = hourLabel(hours.end, h24),
            earlier = stringResource(R.string.working_hours_end_earlier),
            later = stringResource(R.string.working_hours_end_later),
            canEarlier = hours.canMoveEnd(-1),
            canLater = hours.canMoveEnd(1),
            onStep = { by -> onChange(hours.copy(end = hours.end + by)) },
        )
    }
    Text(
        stringResource(R.string.working_hours_hint),
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
        fontSize = 13.sp,
        color = colors.ink2,
    )
}

/** "Début" or "Fin": the hour between "−" and "+", each an hour, greyed at the bounds. */
@Composable
private fun HourRow(
    title: String,
    value: String,
    earlier: String,
    later: String,
    canEarlier: Boolean,
    canLater: Boolean,
    onStep: (Int) -> Unit,
) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, fontSize = 15.sp, color = colors.ink, modifier = Modifier.weight(1f))
        StepButton("−", earlier, canEarlier) { onStep(-1) }
        Text(
            value,
            modifier = Modifier.widthIn(min = 72.dp),
            style = TextStyle(fontSize = 15.sp, fontFeatureSettings = "tnum", textAlign = TextAlign.Center),
            color = colors.ink,
        )
        StepButton("+", later, canLater) { onStep(1) }
    }
}

@Composable
private fun StepButton(symbol: String, label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(32.dp).background(colors.surfaceRaised, CircleShape).border(1.dp, colors.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(symbol, fontSize = 18.sp, fontWeight = FontWeight.Medium, color = if (enabled) colors.ink else colors.ink3.copy(alpha = 0.4f))
        }
    }
}
