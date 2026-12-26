package io.selfhostr.plimail.feature.compose.scheduled

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import io.selfhostr.plimail.feature.compose.R
import io.selfhostr.plimail.feature.compose.ScheduleDialog
import io.selfhostr.plimail.feature.compose.isSmtpReply
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

interface ScheduledActions {
    fun back() {}
    fun retry() {}
    fun act(message: ScheduledMessage, action: ScheduledAction) {}
    fun schedule(message: ScheduledMessage, at: Instant, zone: ZoneId) {}
    fun confirm() {}
    fun dismiss() {}
}

@Composable
fun ScheduledRoute(onBack: () -> Unit, viewModel: ScheduledViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(viewModel, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { viewModel.follow() } }
    ScheduledScreen(
        state,
        object : ScheduledActions {
            override fun back() = onBack()
            override fun retry() = viewModel.refresh()
            override fun act(message: ScheduledMessage, action: ScheduledAction) = viewModel.act(message, action)
            override fun schedule(message: ScheduledMessage, at: Instant, zone: ZoneId) = viewModel.schedule(message, at, zone)
            override fun confirm() = viewModel.confirm()
            override fun dismiss() = viewModel.dismiss()
        },
    )
}

/** « Programmés »: each mail with its time, where it stands and what can be done, as the web's list. */
@Composable
fun ScheduledScreen(state: ScheduledUiState, actions: ScheduledActions, now: Instant = Instant.now()) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = Space.s2, vertical = Space.s4), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = actions::back, modifier = Modifier.size(Size.touch)) {
                    Icon(Symbols.ArrowBack, contentDescription = stringResource(R.string.scheduled_back), tint = colors.ink, modifier = Modifier.size(24.dp))
                }
                Text(
                    stringResource(R.string.scheduled_title),
                    modifier = Modifier.weight(1f).padding(start = Space.s2).semantics { heading() },
                    style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val messages = state.messages
            when {
                messages == null && state.offline -> Message(stringResource(R.string.scheduled_load_offline), null, null)
                messages == null && state.failed -> Message(stringResource(R.string.scheduled_load_error), null, actions::retry)
                messages == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = colors.ink2) }
                else -> {
                    if (state.failed || state.offline) Stale(actions::retry)
                    if (messages.isEmpty()) {
                        Message(stringResource(R.string.scheduled_empty), stringResource(R.string.scheduled_empty_hint), null)
                    } else {
                        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = Space.s12)) {
                            items(messages, key = { it.id }) { m ->
                                MailBlock(m, state.addresses.takeIf { it.size > 1 }?.get(m.accountId), m.id in state.busy, now) { actions.act(m, it) }
                                HorizontalDivider(color = colors.line)
                            }
                        }
                    }
                }
            }
        }
    }
    when (val asked = state.dialog) {
        is ScheduledDialog.PickTime -> ScheduleDialog(onPick = { actions.schedule(asked.message, it.toInstant(), it.zone) }, onDismiss = actions::dismiss)
        is ScheduledDialog.Confirm -> AlertDialog(
            onDismissRequest = actions::dismiss,
            title = { Text(stringResource(if (asked.at != null) R.string.scheduled_confirm_time_title else R.string.compose_confirm_title)) },
            text = { Text(stringResource(R.string.scheduled_confirm_text)) },
            confirmButton = {
                TextButton(onClick = actions::confirm) { Text(stringResource(if (asked.at != null) R.string.compose_schedule else R.string.scheduled_send_now)) }
            },
            dismissButton = { TextButton(onClick = actions::dismiss) { Text(stringResource(R.string.compose_undo)) } },
        )
        null -> Unit
    }
}

/** A state of the whole page; it scrolls, for the largest text. */
@Composable
private fun Message(title: String, hint: String?, retry: (() -> Unit)?) {
    val colors = PlimailTheme.colors
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Space.s12),
        verticalArrangement = Arrangement.spacedBy(Space.s6, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Symbols.Schedule, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(40.dp))
        Text(title, color = colors.ink, style = TextStyle(fontSize = FontSize.input, textAlign = TextAlign.Center))
        if (hint != null) Text(hint, color = colors.ink2, style = TextStyle(fontSize = FontSize.base, textAlign = TextAlign.Center))
        if (retry != null) SecondaryButton(stringResource(R.string.compose_retry), onClick = retry, modifier = Modifier.widthIn(max = 280.dp))
    }
}

/** The list read before, while the server does not answer. */
@Composable
private fun Stale(retry: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(start = Space.s8, end = Space.s4).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.scheduled_stale), Modifier.weight(1f), color = colors.warningInk, style = TextStyle(fontSize = FontSize.md))
        TextButton(onClick = retry, modifier = Modifier.heightIn(min = Size.touch)) { Text(stringResource(R.string.compose_retry), color = colors.ink) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MailBlock(m: ScheduledMessage, address: String?, busy: Boolean, now: Instant, onAction: (ScheduledAction) -> Unit) {
    val colors = PlimailTheme.colors
    val h24 = uses24Hour()
    val summary = m.summary
    val subject = summary?.subject?.trim().orEmpty().ifEmpty { stringResource(R.string.scheduled_no_subject) }
    Column(Modifier.fillMaxWidth().padding(start = Space.s8, end = Space.s8, top = Space.s6).testTag("scheduled-${m.id}")) {
        if (summary != null) {
            Text(
                summary.to.ifEmpty { null }?.let { stringResource(R.string.scheduled_to, it.joinToString(", ")) } ?: stringResource(R.string.scheduled_no_recipient),
                color = colors.ink2, style = TextStyle(fontSize = FontSize.md), maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        Text(
            if (summary != null) subject else stringResource(R.string.scheduled_content_gone),
            color = if (summary != null) colors.ink else colors.ink2,
            style = TextStyle(fontSize = FontSize.input, fontWeight = if (summary != null) FontWeight.Medium else FontWeight.Normal),
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        // The time is of no use once it is over: the line under it says when it went.
        if (m.status != ScheduledSendStatus.SENT) {
            instantOf(m.sendAt)?.let { Text(whenLabel(it, h24, now), color = colors.ink, style = TextStyle(fontSize = FontSize.base)) }
        }
        val status = statusText(m, h24, now)
        if (status != null) {
            val warns = m.status == ScheduledSendStatus.FAILED || m.status == ScheduledSendStatus.UNCERTAIN || m.status == ScheduledSendStatus.PAUSED
            Text(status, color = if (warns) colors.warningInk else colors.ink2, style = TextStyle(fontSize = FontSize.md))
        }
        if (address != null) {
            Text(address, color = colors.ink3, style = TextStyle(fontSize = FontSize.sm), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        val choices = actionsOf(m, now)
        if (busy) {
            Box(Modifier.heightIn(min = Size.touch), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2) }
        } else if (choices.isNotEmpty()) {
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.s8)) {
                choices.forEach { action ->
                    val label = stringResource(action.label)
                    val spoken = stringResource(R.string.scheduled_action_for, label, subject)
                    TextButton(
                        onClick = { onAction(action) },
                        modifier = Modifier.heightIn(min = Size.touch).semantics { contentDescription = spoken },
                        contentPadding = PaddingValues(horizontal = 0.dp, vertical = Space.s4),
                    ) {
                        Text(label, color = if (action == ScheduledAction.Cancel || action == ScheduledAction.Remove) colors.warningInk else colors.info, style = TextStyle(fontSize = FontSize.base, fontWeight = FontWeight.Medium))
                    }
                }
            }
        }
        Box(Modifier.heightIn(min = Space.s4))
    }
}

/** « lundi 8 décembre, 08:00 », with the year when it is not this one. */
internal fun whenLabel(at: Instant, h24: Boolean, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
    val moment = at.atZone(zone)
    val pattern = if (moment.year == now.atZone(zone).year) "EEEE d MMMM" else "EEEE d MMMM yyyy"
    return DateTimeFormatter.ofPattern(pattern, Locale.getDefault()).format(moment) + ", " + clockText(moment.toLocalTime(), h24)
}

@Composable
private fun statusText(m: ScheduledMessage, h24: Boolean, now: Instant): String? = when (m.status) {
    ScheduledSendStatus.SCHEDULED -> when {
        m.sendingNow -> stringResource(R.string.scheduled_status_now)
        m.attempts.toInt() > 0 -> instantOf(m.dueAt)?.let { stringResource(R.string.scheduled_status_retry, whenLabel(it, h24, now)) }
        else -> null
    }
    ScheduledSendStatus.EDITING -> stringResource(R.string.scheduled_status_editing)
    ScheduledSendStatus.SENDING -> stringResource(R.string.scheduled_status_sending)
    ScheduledSendStatus.PAUSED -> stringResource(
        when (m.pauseReason) {
            "needs_reauth" -> R.string.scheduled_status_reauth
            "account_disabled" -> R.string.scheduled_status_account_off
            "restored" -> R.string.scheduled_status_restored
            "overdue" -> R.string.scheduled_status_overdue
            else -> R.string.scheduled_status_paused
        },
    )
    ScheduledSendStatus.FAILED -> {
        val reason = failureReason(m.failureCode)?.let { stringResource(it) }
        // The mail server's own words, as in the composer; never a sentence of Plimail in English.
        val said = m.failureDetail?.trim()?.takeIf(::isSmtpReply)
        listOfNotNull(reason, said).ifEmpty { null }?.let { stringResource(R.string.compose_error_send_detail, it.joinToString(" ")) }
            ?: stringResource(R.string.compose_error_send)
    }
    ScheduledSendStatus.UNCERTAIN -> stringResource(R.string.scheduled_status_uncertain)
    ScheduledSendStatus.CANCELLED -> stringResource(R.string.scheduled_status_cancelled)
    ScheduledSendStatus.SENT -> {
        val sent = instantOf(m.sentAt)?.let { stringResource(R.string.scheduled_status_sent_at, whenLabel(it, h24, now)) } ?: stringResource(R.string.scheduled_status_sent)
        val refused = m.result?.rejected.orEmpty()
        if (refused.isEmpty()) sent else sent + ". " + stringResource(R.string.scheduled_status_rejected, refused.joinToString(", "))
    }
}
