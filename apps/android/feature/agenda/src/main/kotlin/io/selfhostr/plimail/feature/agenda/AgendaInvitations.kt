package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.uses24Hour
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space

/**
 * The bell's sheet: the invitations not answered yet, soonest first, each with Accepter, Refuser and Plus tard.
 * Those put off are listed under them, still answerable, and left out of the bell's number for a day.
 */
@Composable
fun InvitationsPanel(state: AgendaUiState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val waiting = state.invitations.filter { it.key !in state.later }
    val putOff = state.invitations.filter { it.key in state.later }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Space.s8).padding(bottom = Space.s12),
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        Text(
            stringResource(R.string.invitations_title),
            modifier = Modifier.semantics { heading() }.padding(bottom = Space.s2),
            fontSize = FontSize.navTitle,
            fontWeight = FontWeight.SemiBold,
            color = colors.ink,
        )
        state.error?.let { Text(errorText(it), fontSize = FontSize.md, color = colors.warningInk) }
        if (state.invitations.isEmpty()) FootNote(stringResource(R.string.invitations_empty))
        waiting.forEach { InvitationCard(state, it, actions, later = true) }
        if (putOff.isNotEmpty()) {
            Text(
                stringResource(R.string.invitations_later_section),
                modifier = Modifier.padding(top = Space.s4).semantics { heading() },
                fontSize = FontSize.md,
                fontWeight = FontWeight.Medium,
                color = colors.ink2,
            )
            putOff.forEach { InvitationCard(state, it, actions, later = false) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InvitationCard(state: AgendaUiState, invitation: PendingInvitation, actions: AgendaActions, later: Boolean) {
    val colors = PlimailTheme.colors
    val busy = state.answering != null
    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.surfaceRaised, RoundedCornerShape(14.dp))
            .border(1.dp, colors.line, RoundedCornerShape(14.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            invitation.summary.ifBlank { stringResource(R.string.event_untitled) },
            fontSize = FontSize.lg,
            fontWeight = FontWeight.Medium,
            color = colors.ink,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Text(invitation.whenLabel(state.zone, stringResource(R.string.agenda_all_day), uses24Hour()), fontSize = FontSize.md, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        invitation.location?.takeIf { it.isNotBlank() }?.let { Text(it, fontSize = FontSize.md, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        val organizer = invitation.organizer.name?.takeIf { it.isNotBlank() } ?: invitation.organizer.email
        if (organizer != null) Text(stringResource(R.string.invitations_from, organizer), fontSize = FontSize.md, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (invitation.verified != true) Text(stringResource(R.string.invitations_unverified), fontSize = FontSize.sm, color = colors.warningInk)
        invitation.conflicts.takeIf { it.isNotEmpty() }?.let { conflicts ->
            Text(stringResource(R.string.invitations_conflict, conflicts.joinToString(", ") { it.summary }), fontSize = FontSize.sm, color = colors.advisory)
        }
        FlowRow(
            Modifier.padding(top = Space.s4),
            horizontalArrangement = Arrangement.spacedBy(Space.s4),
            verticalArrangement = Arrangement.spacedBy(Space.s2),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            InviteButton(stringResource(R.string.agenda_accept), filled = true, ink = colors.onPrimary, enabled = !busy) { actions.answerInvitation(invitation, Answer.Accepted) }
            InviteButton(stringResource(R.string.agenda_decline), filled = false, ink = colors.warningInk, enabled = !busy) { actions.answerInvitation(invitation, Answer.Declined) }
            if (later) InviteButton(stringResource(R.string.invitations_later), filled = false, ink = colors.ink, enabled = !busy) { actions.later(invitation) }
            if (state.answering == invitation.key) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
        }
    }
}

@Composable
private fun InviteButton(text: String, filled: Boolean, ink: Color, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier
            .heightIn(min = Size.touch)
            .background(if (filled) colors.primary else Color.Transparent, RoundedCornerShape(8.dp))
            .then(if (filled) Modifier else Modifier.border(1.dp, colors.lineStrong, RoundedCornerShape(8.dp)))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) { Text(text, fontSize = FontSize.md, fontWeight = FontWeight.Medium, color = ink) }
}
