package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.SharedWithMe
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ThemedMenu
import io.selfhostr.plimail.core.designsystem.Size

// iOS `AgendaCalendarsSheet` and `CalendarCatalog`: every calendar by account, then the `.ics` subscriptions,
// then what others share, each with a switch to show or hide it. The switch is the server's `visible` flag, so
// the web follows. A subscription or a share is dropped from a long press.

/** Where a calendar of the sheet comes from. */
enum class CalendarKind { Own, Subscription, Shared }

/** A row of the sheet. [share]: the share, to answer it or stop following it (null for the user's own). */
data class CalendarEntry(
    val id: String,
    val name: String,
    val color: String,
    val readOnly: Boolean,
    val visible: Boolean,
    val kind: CalendarKind,
    val share: SharedWithMe? = null,
) {
    /** A share not accepted yet. */
    val pending: Boolean get() = share?.status == SharedWithMe.Status.PENDING

    /** Who shares it. */
    val owner: String? get() = share?.let { s -> s.ownerName?.takeIf { it.isNotBlank() } ?: s.ownerEmail }

    /** A pending share shows nothing yet and an accepted one cannot be hidden: only the others switch. */
    val canToggle: Boolean get() = kind != CalendarKind.Shared
}

/** A section of the sheet: an account ([account] its name), the subscriptions or the shares. */
data class CalendarGroup(val id: String, val kind: CalendarKind, val account: String?, val entries: List<CalendarEntry>)

/**
 * The list of calendars (which also holds the accepted shares, under their owner) and the shares, merged: the
 * shares come from [shares], which know the owner and the share. Calendars ignored on the web are left out.
 */
fun calendarGroups(calendars: List<Calendar>, shares: List<SharedWithMe>): List<CalendarGroup> {
    val sharedIds = shares.map { it.calendarId }.toSet()
    val mine = calendars.filter { !it.ignored && it.id !in sharedIds }
    val groups = mutableListOf<CalendarGroup>()
    mine.filter { it.subscription == null }.groupBy { it.accountId }.forEach { (account, list) ->
        groups += CalendarGroup(account, CalendarKind.Own, list.first().accountName, list.map { it.entry(CalendarKind.Own) })
    }
    val subscriptions = mine.filter { it.subscription != null }
    if (subscriptions.isNotEmpty()) {
        groups += CalendarGroup("subscriptions", CalendarKind.Subscription, null, subscriptions.map { it.entry(CalendarKind.Subscription) })
    }
    if (shares.isNotEmpty()) {
        groups += CalendarGroup(
            "shared",
            CalendarKind.Shared,
            null,
            shares.map { CalendarEntry(it.calendarId, it.name, it.color, readOnly = true, visible = true, kind = CalendarKind.Shared, share = it) },
        )
    }
    return groups
}

private fun Calendar.entry(kind: CalendarKind) = CalendarEntry(id, label, color, readOnly, visible, kind)

/** "Agendas", with "OK" to close it, over the groups, then "S'abonner à un agenda…". */
@Composable
fun CalendarsPanel(state: AgendaUiState, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val groups = calendarGroups(state.calendars, state.shares)
    var subscribing by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 16.dp)) {
            Text(
                stringResource(R.string.agenda_calendars),
                modifier = Modifier.align(Alignment.Center).semantics { heading() },
                fontSize = 17.sp,
                fontWeight = FontWeight.SemiBold,
                color = colors.ink,
            )
            TextButton(onClick = { actions.showCalendars(false) }, modifier = Modifier.align(Alignment.CenterEnd).heightIn(min = Size.touch)) {
                Text(stringResource(R.string.calendars_done), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = colors.ink)
            }
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(top = 8.dp, bottom = 24.dp)) {
            groups.forEach { group ->
                val title = when (group.kind) {
                    CalendarKind.Own -> group.account.orEmpty()
                    CalendarKind.Subscription -> stringResource(R.string.calendars_subscriptions)
                    CalendarKind.Shared -> stringResource(R.string.calendars_shared)
                }
                SectionTitle(title)
                val footnote = group.kind == CalendarKind.Shared
                Card(last = !footnote) {
                    group.entries.forEachIndexed { index, entry ->
                        if (index > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
                        CalendarRow(entry, actions)
                    }
                }
                if (footnote) Note(stringResource(R.string.calendars_shared_hint))
            }
            if (groups.isEmpty() && !state.loading) {
                Text(stringResource(R.string.calendars_none), fontSize = 15.sp, color = colors.ink2, modifier = Modifier.padding(16.dp))
            }
            Card(last = false) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { subscribing = true }.padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(AgendaIcons.Plus, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
                    Text(stringResource(R.string.calendars_subscribe_row), fontSize = 15.sp, color = colors.ink)
                }
            }
            Note(stringResource(R.string.calendars_subscribe_hint))
            WorkingHoursSection(state.workingHours, actions::setWorkingHours)
            state.error?.let { Text(errorText(it), fontSize = 14.sp, color = colors.warningInk, modifier = Modifier.padding(16.dp)) }
        }
    }
    if (subscribing) SubscribeDialog(onDismiss = { subscribing = false }) { url ->
        subscribing = false
        actions.subscribe(url)
    }
}

@Composable
private fun SectionTitle(text: String) = Text(
    text,
    modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).semantics { heading() },
    fontSize = 13.sp,
    fontWeight = FontWeight.Medium,
    color = PlimailTheme.colors.ink2,
)

/** The grey line under a card; the card above then keeps only a little room. */
@Composable
private fun Note(text: String) = Text(
    text,
    modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
    fontSize = 13.sp,
    color = PlimailTheme.colors.ink2,
)

/** The rounded block of a group's rows. [last]: nothing follows it in its group, the full gap under it. */
@Composable
private fun Card(last: Boolean, content: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(14.dp)
    Column(
        Modifier
            .padding(start = 16.dp, end = 16.dp, bottom = if (last) 24.dp else 8.dp)
            .fillMaxWidth()
            .background(colors.surface2, shape)
            .border(1.dp, colors.line, shape),
    ) { content() }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CalendarRow(entry: CalendarEntry, actions: AgendaActions) {
    val colors = PlimailTheme.colors
    val caption = when {
        entry.owner != null && entry.pending -> stringResource(R.string.calendars_shared_by_pending, entry.owner.orEmpty())
        entry.owner != null -> stringResource(R.string.calendars_shared_by, entry.owner.orEmpty())
        entry.readOnly -> stringResource(R.string.agenda_read_only)
        else -> null
    }
    // Dropped from a long press, as iOS's context menu: a subscription, or a share already followed.
    val drop: Pair<String, () -> Unit>? = when {
        entry.kind == CalendarKind.Subscription -> stringResource(R.string.calendars_unsubscribe) to { actions.unsubscribe(entry.id) }
        entry.kind == CalendarKind.Shared && !entry.pending -> entry.share?.let { share -> stringResource(R.string.calendars_leave) to { actions.leaveShare(share) } }
        else -> null
    }
    var menu by remember { mutableStateOf(false) }
    val toggleLabel = stringResource(R.string.agenda_show_calendar, entry.name)
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .then(
                    when {
                        entry.canToggle -> Modifier.combinedClickable(
                            role = Role.Switch,
                            onLongClick = drop?.let { { menu = true } },
                            onClick = { actions.toggleCalendar(entry.id) },
                        )
                        drop != null -> Modifier.combinedClickable(onLongClick = { menu = true }, onClick = {})
                        else -> Modifier
                    },
                )
                .semantics {
                    if (entry.canToggle) toggleableState = ToggleableState(entry.visible)
                    if (drop != null) customActions = listOf(CustomAccessibilityAction(drop.first) { drop.second(); true })
                }
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.size(12.dp).background(parseColor(entry.color, colors.info), CircleShape))
            Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(entry.name, fontSize = 15.sp, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                caption?.let { Text(it, fontSize = 13.sp, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
            when {
                entry.pending -> entry.share?.let { share ->
                    TextButton(onClick = { actions.answerShare(share, false) }, modifier = Modifier.heightIn(min = Size.touch)) { Text(stringResource(R.string.calendars_refuse), color = colors.ink2) }
                    TextButton(onClick = { actions.answerShare(share, true) }, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(R.string.calendars_accept), color = colors.ink, fontWeight = FontWeight.Medium)
                    }
                }
                entry.canToggle -> Switch(
                    checked = entry.visible,
                    onCheckedChange = null,
                    modifier = Modifier.semantics { contentDescription = toggleLabel },
                    colors = SwitchDefaults.colors(checkedTrackColor = colors.signal, checkedBorderColor = colors.signal),
                )
            }
        }
        // iOS 0.1.17 `themedContextMenu`.
        ThemedMenu(
            expanded = menu,
            onDismiss = { menu = false },
            sections = listOfNotNull(drop?.let { (label, run) -> listOf(MenuAction(label, destructive = true, onClick = run)) }),
        )
    }
}

/** iOS alert "S'abonner à un agenda": the `.ics` address. */
@Composable
private fun SubscribeDialog(onDismiss: () -> Unit, onSubscribe: (String) -> Unit) {
    val colors = PlimailTheme.colors
    var address by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.calendars_subscribe_title)) },
        text = {
            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                singleLine = true,
                placeholder = { Text("https://…/agenda.ics") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            TextButton(onClick = { onSubscribe(address) }, enabled = address.isNotBlank()) {
                Text(stringResource(R.string.calendars_subscribe), color = colors.ink, fontWeight = FontWeight.SemiBold)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.event_cancel), color = colors.ink) } },
        containerColor = colors.surfaceRaised,
    )
}
