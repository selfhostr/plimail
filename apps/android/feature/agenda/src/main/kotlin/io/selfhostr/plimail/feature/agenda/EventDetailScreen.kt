package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.Space

/** "Chaque semaine", or null when the event does not repeat. */
@Composable
internal fun repeatLabel(repeat: Repeat): String = stringResource(
    when (repeat) {
        Repeat.None -> R.string.repeat_none
        Repeat.Daily -> R.string.repeat_daily
        Repeat.Weekly -> R.string.repeat_weekly
        Repeat.Monthly -> R.string.repeat_monthly
        Repeat.Yearly -> R.string.repeat_yearly
    },
)

/** "10 min avant", "1 h avant", "1 jour(s) avant", "Au début", "Aucun rappel". */
@Composable
internal fun reminderLabel(minutes: Int?): String = when {
    minutes == null -> stringResource(R.string.reminder_none)
    minutes == 0 -> stringResource(R.string.reminder_at_start)
    minutes % 1440 == 0 -> pluralStringResource(R.plurals.reminder_days, minutes / 1440, minutes / 1440)
    minutes % 60 == 0 -> stringResource(R.string.reminder_hours, minutes / 60)
    else -> stringResource(R.string.reminder_minutes, minutes)
}

private fun Occurrence.simpleRepeat(): Repeat? {
    val rule = recurrence ?: return null
    if (rule.interval != 1 || rule.count != null || rule.until != null || recurrenceCustom) return null
    return Repeat.entries.firstOrNull { it.name.equals(rule.freq.value, ignoreCase = true) }
}

@Composable
private fun statusLabel(status: String?): String = stringResource(
    when (status) {
        "ACCEPTED" -> R.string.event_status_accepted
        "DECLINED" -> R.string.event_status_declined
        "TENTATIVE" -> R.string.event_status_tentative
        else -> R.string.event_status_pending
    },
)

/** One event: when, where, which calendar, who, and the answer to an invitation. */
@Composable
fun EventDetailScreen(state: AgendaUiState, event: Occurrence, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val calendar = state.calendar(event.calendarId)
    val color = state.colorOf(event, colors.info)
    val zone = state.zone
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().safeDrawingPadding()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s4),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
            ) {
                RoundIconButton(AgendaIcons.Back, stringResource(R.string.event_back), actions::closeDetail)
                Spacer(Modifier.weight(1f))
                if (!event.readOnly && calendar?.readOnly != true) {
                    RoundIconButton(AgendaIcons.Edit, stringResource(R.string.event_edit), actions::askEdit)
                    RoundIconButton(AgendaIcons.Trash, stringResource(R.string.event_delete), actions::askDelete)
                }
            }
            Column(
                modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = Space.s8, vertical = Space.s6),
                verticalArrangement = Arrangement.spacedBy(Space.s8),
            ) {
                Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                    Box(Modifier.width(4.dp).fillMaxHeight().background(color, RoundedCornerShape(2.dp)))
                    Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
                        Text(
                            event.summary.ifBlank { stringResource(R.string.event_untitled) },
                            modifier = Modifier.semantics { heading() },
                            fontSize = 24.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.ink,
                        )
                        val first = event.startDate(zone)
                        val last = event.endDate(zone)
                        val days = if (first == last) dayTitle(first, state.today) else "${shortDate(first)} – ${shortDate(last)}"
                        Text(days, fontSize = FontSize.lg, color = colors.inkBody)
                        Text(
                            event.timeRange(zone) ?: stringResource(R.string.agenda_all_day),
                            fontSize = FontSize.base,
                            color = colors.ink2,
                        )
                        if (event.status == "CANCELLED") Text(stringResource(R.string.event_cancelled), fontSize = FontSize.base, color = colors.warningInk)
                    }
                }

                if (event.awaitsAnswer || (!event.organizerIsMe && event.myStatus != null)) {
                    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                        Label(stringResource(R.string.event_your_answer))
                        val current = Answer.entries.firstOrNull { it.wire == event.myStatus }
                        AnswerButtons(selected = current, enabled = !state.busy) { actions.answer(event, it) }
                    }
                }

                HorizontalDivider(color = colors.line)

                event.location?.takeIf { it.isNotBlank() }?.let { InfoRow(AgendaIcons.Pin, stringResource(R.string.event_location), it) }
                calendar?.let { cal ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { Box(Modifier.size(12.dp).background(parseColor(cal.color, colors.info), CircleShape)) }
                        Column {
                            Label(stringResource(R.string.event_calendar))
                            Text(cal.label, fontSize = FontSize.lg, color = colors.ink)
                        }
                    }
                }
                if (event.isRecurring) {
                    val repeat = event.simpleRepeat()
                    InfoRow(
                        AgendaIcons.Repeat,
                        stringResource(R.string.event_repeat),
                        if (repeat != null) repeatLabel(repeat) else stringResource(R.string.editor_repeat_custom),
                    )
                }
                InfoRow(AgendaIcons.Bell, stringResource(R.string.event_reminder), reminderLabel(event.reminderMinutes))
                if (event.attendees.isNotEmpty() || event.organizer != null) {
                    Row(horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                        Icon(AgendaIcons.People, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(24.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
                            Label(stringResource(R.string.event_attendees))
                            event.organizer?.let { o ->
                                val who = o.name?.takeIf { it.isNotBlank() } ?: o.email.orEmpty()
                                if (who.isNotEmpty()) Text(stringResource(R.string.event_organizer, who), fontSize = FontSize.base, color = colors.inkBody)
                            }
                            event.attendees.forEach { a ->
                                Row(horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
                                    Text(
                                        a.name?.takeIf { it.isNotBlank() } ?: a.email.orEmpty(),
                                        modifier = Modifier.weight(1f, fill = false),
                                        fontSize = FontSize.base,
                                        color = colors.ink,
                                    )
                                    Text(statusLabel(a.status), fontSize = FontSize.md, color = colors.ink2)
                                }
                            }
                        }
                    }
                }
                event.description?.takeIf { it.isNotBlank() }?.let { InfoRow(AgendaIcons.Notes, stringResource(R.string.event_notes), it) }
                state.error?.let { Text(errorText(it), fontSize = FontSize.md, color = colors.warningInk) }
            }
        }
    }
}

@Composable
private fun Label(text: String) = Text(text, fontSize = FontSize.md, color = PlimailTheme.colors.ink2)

@Composable
private fun InfoRow(icon: ImageVector, label: String, value: String) {
    val colors = PlimailTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
        Icon(icon, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(24.dp))
        Column {
            Label(label)
            Text(value, fontSize = FontSize.lg, color = colors.ink)
        }
    }
}
