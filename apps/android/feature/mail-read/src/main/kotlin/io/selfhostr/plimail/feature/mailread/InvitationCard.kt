package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.ui.appLanguage
import io.selfhostr.plimail.core.ui.dateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.CalendarGetMessageInvitation200ResponseInvitation as Invitation
import io.selfhostr.plimail.api.models.CalendarReplyInvitationRequest
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.LookFailedException
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.isBusy
import io.selfhostr.plimail.core.network.knowWhoWasTold
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.look
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.inject.Inject

/** What the card of one mail's invitation (`calendar.getMessageInvitation`) shows. */
data class InvitationCardState(
    val invitation: Invitation? = null,
    val busy: Boolean = false,
    /** The answer could not be sent. */
    val failed: Boolean = false,
    /** The same answer went before without one itself, and the server cannot be asked whether it arrived: not sent again. */
    val unchecked: Boolean = false,
    /** The server says the invitation is no longer open (cancelled or replaced by a later mail): nothing to answer. */
    val gone: Boolean = false,
    /** The answer went, but no agenda takes the event: nothing was put in an agenda. */
    val noCalendar: Boolean = false,
    /** The answer is kept, but its mail to the organizer did not go. */
    val untold: Boolean = false,
    /** The server is still sending an answer to this invitation: this one was not taken. */
    val sending: Boolean = false,
)

/**
 * The invitation an iMIP mail carries, above its body, as on the web: its own card, so a change from a sender nothing
 * vouches for can be read and answered here (`messageId` of `calendar.replyInvitation`), never applied by itself.
 * An older server, or a failed read, shows no card.
 */
@HiltViewModel
class InvitationCardViewModel @Inject constructor(
    private val calendar: CalendarApi,
    private val createKeys: CreateKeys = CreateKeys { false },
) : ViewModel() {
    private val _state = MutableStateFlow(InvitationCardState())
    val state: StateFlow<InvitationCardState> = _state.asStateFlow()
    private var messageId: String? = null

    /** The last answer sent that had none itself. */
    private var doubtful: CalendarReplyInvitationRequest.Status? = null

    fun load(id: String) {
        if (messageId == id) return
        messageId = id
        read(id)
    }

    private fun read(id: String) {
        viewModelScope.launch {
            try {
                val found = calendar.calendarGetMessageInvitation(id).bodyOrThrow().invitation
                _state.update { it.copy(invitation = found) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // No card: the mail reads as it did.
            }
        }
    }

    fun answer(status: CalendarReplyInvitationRequest.Status) {
        val id = messageId ?: return
        val i = _state.value.invitation ?: return
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, failed = false, unchecked = false, gone = false, noCalendar = false, untold = false, sending = false) }
        viewModelScope.launch {
            try {
                // Sent once already, to a server that does not know whether the organizer was told: there would be a second
                // mail. Another answer always goes, and one refused as busy too.
                if (doubtful == status && !createKeys.knowWhoWasTold()) {
                    val now = look { calendar.calendarGetMessageInvitation(id).bodyOrThrow().invitation }
                    if (now?.status?.value == status.value) {
                        doubtful = null
                        _state.update { it.copy(busy = false, invitation = now) }
                        return@launch
                    }
                }
                val sent = calendar.calendarReplyInvitation(
                    CalendarReplyInvitationRequest(
                        uid = i.uid,
                        lang = appLanguage(),
                        status = status,
                        recurrenceId = i.recurrenceId,
                        calendarId = i.calendarId,
                        messageId = id,
                        timezone = ZoneId.systemDefault().id,
                    ),
                ).bodyOrThrow()
                doubtful = null
                _state.update {
                    it.copy(
                        busy = false,
                        noCalendar = sent.noCalendar == true && status != CalendarReplyInvitationRequest.Status.DECLINED,
                        untold = sent.inviteError != null || sent.inviteErrorCode != null,
                    )
                }
                read(id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: LookFailedException) {
                _state.update { it.copy(busy = false, unchecked = true) }
            } catch (e: Exception) {
                if (e.leavesDoubt()) doubtful = status
                val gone = e is ApiException && e.payload?.code == "gone"
                _state.update { it.copy(busy = false, failed = !gone && !e.isBusy, gone = gone, sending = e.isBusy) }
                if (e.isBusy) read(id)
            }
        }
    }
}

@Composable
fun InvitationCard(messageId: String, viewModel: InvitationCardViewModel = hiltViewModel(key = "invitation-$messageId")) {
    LaunchedEffect(messageId) { viewModel.load(messageId) }
    val state by viewModel.state.collectAsState()
    state.invitation?.let { InvitationCardContent(it, state.busy, state.failed, viewModel::answer, gone = state.gone, noCalendar = state.noCalendar, unchecked = state.unchecked, untold = state.untold, sending = state.sending) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun InvitationCardContent(
    i: Invitation,
    busy: Boolean,
    failed: Boolean,
    onAnswer: (CalendarReplyInvitationRequest.Status) -> Unit,
    gone: Boolean = false,
    noCalendar: Boolean = false,
    unchecked: Boolean = false,
    untold: Boolean = false,
    sending: Boolean = false,
) {
    val colors = PlimailTheme.colors
    val cancelled = i.method == Invitation.Method.CANCEL
    val heading = when {
        cancelled -> R.string.invite_cancelled
        i.method == Invitation.Method.REPLY -> R.string.invite_reply
        i.updated -> R.string.invite_updated
        else -> R.string.invite_request
    }
    val small = TextStyle(fontSize = FontSize.sm)
    val medium = TextStyle(fontSize = FontSize.md)
    Column(
        Modifier.fillMaxWidth().background(colors.surfaceRaised, RoundedCornerShape(14.dp)).border(1.dp, colors.line, RoundedCornerShape(14.dp)).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(stringResource(heading), style = TextStyle(fontSize = FontSize.sm, fontWeight = FontWeight.Medium), color = colors.ink2)
        // A very long title shows three lines; a tap shows it whole (TalkBack reads it whole either way).
        var expanded by remember { mutableStateOf(false) }
        Text(
            i.summary.ifBlank { stringResource(R.string.invite_untitled) },
            style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.Medium), color = colors.ink,
            maxLines = if (expanded) Int.MAX_VALUE else 3,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clickable { expanded = !expanded }.testTag("invitationTitle"),
        )
        Text(invitationWhen(i.start, i.allDay), style = medium, color = colors.ink2)
        if (i.updated && !cancelled) {
            i.previousStart?.let { Text(stringResource(R.string.invite_previous, invitationWhen(it, i.allDay)), style = medium, color = colors.ink2) }
        }
        i.location?.takeIf { it.isNotBlank() }?.let { place ->
            // As the title: three lines, then cut; a tap shows it whole.
            var placeOpen by remember { mutableStateOf(false) }
            Text(
                place, style = medium, color = colors.ink2,
                maxLines = if (placeOpen) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.clickable { placeOpen = !placeOpen }.testTag("invitationPlace"),
            )
        }
        val name = i.organizer.name?.takeIf { it.isNotBlank() }
        val email = i.organizer.email?.takeIf { it.isNotBlank() }
        // The address beside the name: the name is only what the mail says.
        val who = if (name != null && email != null) "$name ($email)" else name ?: email
        if (who != null) Text(stringResource(R.string.invite_from, who), style = medium, color = colors.ink2)
        if (i.verified != true) {
            val why = when (i.method) {
                Invitation.Method.REQUEST -> R.string.invite_unverified_request
                Invitation.Method.CANCEL -> R.string.invite_unverified_cancel
                Invitation.Method.REPLY -> R.string.invite_unverified_reply
            }
            Text(stringResource(why), style = small, color = colors.warningInk)
        }
        if (i.method == Invitation.Method.REPLY) {
            i.replier?.let {
                val who2 = it.name?.takeIf { n -> n.isNotBlank() } ?: it.email
                Text(stringResource(R.string.invite_replier, who2, replierWord(it.status)), style = medium, color = colors.ink2)
            }
        }
        if (!cancelled && i.conflicts.isNotEmpty()) {
            Text(stringResource(R.string.invite_conflicts, i.conflicts.joinToString(", ") { it.summary }), style = small, color = colors.ink2)
        }
        if (i.method == Invitation.Method.REQUEST && !gone) {
            val can = !busy && !i.readOnly
            FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Answer(R.string.invite_accept, i.status == Invitation.Status.ACCEPTED, primary = true, enabled = can) { onAnswer(CalendarReplyInvitationRequest.Status.ACCEPTED) }
                Answer(R.string.invite_maybe, i.status == Invitation.Status.TENTATIVE, primary = false, enabled = can) { onAnswer(CalendarReplyInvitationRequest.Status.TENTATIVE) }
                Answer(R.string.invite_decline, i.status == Invitation.Status.DECLINED, primary = false, enabled = can) { onAnswer(CalendarReplyInvitationRequest.Status.DECLINED) }
            }
            val answered = when (i.status) {
                Invitation.Status.ACCEPTED -> R.string.invite_answered_accepted
                Invitation.Status.TENTATIVE -> R.string.invite_answered_maybe
                Invitation.Status.DECLINED -> R.string.invite_answered_declined
                Invitation.Status.NEEDS_ACTION -> null
            }
            if (answered != null) Text(stringResource(answered), style = small, color = colors.ink2)
        }
        if (noCalendar) Text(stringResource(R.string.invite_no_calendar), style = small, color = colors.ink2, modifier = Modifier.testTag("invitationNoCalendar"))
        if (gone) Text(stringResource(R.string.invite_gone), style = small, color = colors.warningInk, modifier = Modifier.testTag("invitationGone"))
        if (untold) Text(stringResource(R.string.invite_untold), style = small, color = colors.warningInk, modifier = Modifier.testTag("invitationUntold"))
        if (sending) Text(stringResource(R.string.invite_sending), style = small, color = colors.warningInk, modifier = Modifier.testTag("invitationSending"))
        if (failed) Text(stringResource(R.string.invite_failed), style = small, color = colors.warningInk)
        if (unchecked) Text(stringResource(R.string.invite_unchecked), style = small, color = colors.warningInk, modifier = Modifier.testTag("invitationUnchecked"))
    }
}

@Composable
private fun replierWord(status: String): String = stringResource(
    when (status) {
        "ACCEPTED" -> R.string.invite_replier_accepted
        "TENTATIVE" -> R.string.invite_replier_maybe
        "DECLINED" -> R.string.invite_replier_declined
        else -> R.string.invite_replier_other
    },
)

@Composable
private fun Answer(label: Int, current: Boolean, primary: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        Modifier.heightIn(min = 48.dp)
            .background(if (primary) colors.primary else Color.Transparent, RoundedCornerShape(8.dp))
            .border(if (primary) 0.dp else 1.dp, if (current) colors.ink else colors.lineStrong, RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            stringResource(label), style = TextStyle(fontSize = FontSize.md, fontWeight = if (current) FontWeight.SemiBold else FontWeight.Medium),
            color = if (primary) colors.onPrimary else colors.ink,
        )
    }
}

private val DayTime: DateTimeFormatter get() = dateFormat("EEEE d MMMM yyyy, HH:mm")
private val DayOnly: DateTimeFormatter get() = dateFormat("EEEE d MMMM yyyy")

/** « jeudi 3 décembre 2026, 10:00 » in the phone's zone, or the day alone for an all-day event. */
internal fun invitationWhen(start: String, allDay: Boolean, zone: ZoneId = ZoneId.systemDefault()): String {
    if (allDay) runCatching { LocalDate.parse(start.take(10)) }.getOrNull()?.let { return it.format(DayOnly) }
    return runCatching { Instant.parse(start).atZone(zone).format(DayTime) }.getOrDefault(start)
}
