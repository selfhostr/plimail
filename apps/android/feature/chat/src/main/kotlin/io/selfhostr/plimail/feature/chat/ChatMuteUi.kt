package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.HeaderButton
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu

/** The bell struck through of a muted conversation. */
@Composable
internal fun MutedBell(size: Dp = 14.dp, tint: Color = PlimailTheme.colors.ink3) {
    val label = stringResource(R.string.chat_muted)
    Box(Modifier.semantics { contentDescription = label }) { BellOff(size, tint) }
}

@Composable
private fun BellOff(size: Dp, tint: Color) {
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Icon(Symbols.Notifications, contentDescription = null, tint = tint, modifier = Modifier.size(size))
        Canvas(Modifier.size(size)) {
            drawLine(tint, Offset(this.size.width * 0.12f, this.size.height * 0.1f), Offset(this.size.width * 0.88f, this.size.height * 0.9f), strokeWidth = 1.5.dp.toPx(), cap = StrokeCap.Round)
        }
    }
}

/** The dot of a muted or hidden conversation in which something is unread, or ([label]) of a channel not opened yet. */
@Composable
internal fun NewDot(modifier: Modifier = Modifier, label: String = stringResource(R.string.chat_has_new)) {
    Box(modifier.size(8.dp).background(PlimailTheme.colors.info, CircleShape).semantics { contentDescription = label })
}

/**
 * The menu of a row (a long press): read or unread, where it notifies, the channel's page (« Gérer » for who may change it),
 * hide, and last what takes the conversation away (leave, delete), each asked first.
 */
@Composable
internal fun ConversationMenu(c: ChatConversation, state: ChatListUiState, expanded: Boolean, onDismiss: () -> Unit, actions: ChatListActions) {
    var notifications by remember { mutableStateOf(false) }
    var ending by remember { mutableStateOf<ConversationEnd?>(null) }
    val canManage = c.canBeManaged(state.myId, state.admin)
    val usual = state.usual
    ThemedMenu(
        expanded = expanded,
        onDismiss = onDismiss,
        sections = listOf(
            listOfNotNull(
                if (c.canBeRead) MenuAction(stringResource(R.string.chat_mark_read), Symbols.DoneAll) { actions.markRead(c) } else null,
                if (c.canMarkUnread(state.conversationActions, state.myId)) MenuAction(stringResource(R.string.chat_mark_unread), Symbols.Mail) { actions.markUnread(c) } else null,
            ),
            listOfNotNull(
                MenuAction(stringResource(R.string.chat_notifications), Symbols.Notifications) { notifications = true },
                if (c.isTeam && !c.bots) MenuAction(stringResource(if (canManage) R.string.chat_manage else R.string.chat_members), Symbols.Group) { actions.manage(c) } else null,
                hideAction(c) { actions.setSettings(c, null, it) },
            ),
            listOfNotNull(
                if (c.canLeave(state.conversationActions, state.admin)) MenuAction(stringResource(R.string.chat_leave_channel), ChatIcons.Leave, destructive = true) { ending = ConversationEnd.Leave } else null,
                if (c.canDelete(state.myId, state.admin)) MenuAction(stringResource(R.string.chat_group_delete), Symbols.Delete, destructive = true) { ending = ConversationEnd.Delete } else null,
                if (c.canDeleteDirect(state.conversationActions)) MenuAction(stringResource(R.string.chat_direct_delete), Symbols.Delete, destructive = true) { ending = ConversationEnd.DeleteDirect } else null,
            ),
        ).filter { it.isNotEmpty() },
    )
    if (notifications) NotificationsSheet(c, usual, { notifications = false }) { actions.setSettings(c, it, null) }
    ending?.let { end -> ConversationEndDialog(end, c.name, onDismiss = { ending = null }) { actions.end(c, end) } }
}

/** « Masquer » or « Afficher »; none for the bot channel, which is muted, not hidden (as on the web). */
@Composable
private fun hideAction(c: ChatConversation, onHide: (Boolean) -> Unit): MenuAction? =
    if (c.bots) null else MenuAction(stringResource(if (c.hidden) R.string.chat_show else R.string.chat_hide), if (c.hidden) ChatIcons.On else ChatIcons.Off) { onHide(!c.hidden) }

/** Where a conversation notifies: four choices, the current one ticked, a tap chooses and closes. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NotificationsSheet(c: ChatConversation, usual: String?, onDismiss: () -> Unit, onChoose: (String) -> Unit) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 16.dp).testTag("notificationsSheet")) {
            Text(
                stringResource(R.string.chat_notifications),
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp).semantics { heading() },
            )
            Column(Modifier.selectableGroup()) {
                NOTIFY_CHOICES.forEach { choice ->
                    NotifyRow(choice, chosen = c.notifications == choice, usual = choice == usual) { onDismiss(); onChoose(choice) }
                }
            }
        }
    }
}

@Composable
private fun NotifyRow(choice: String, chosen: Boolean, usual: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = stringResource(
        when (choice) {
            NOTIFY_ALL -> R.string.chat_notify_all
            NOTIFY_COMPUTER -> R.string.chat_notify_computer
            NOTIFY_PHONE -> R.string.chat_notify_phone
            else -> R.string.chat_notify_none
        },
    )
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).selectable(selected = chosen, role = Role.RadioButton, onClick = onClick).padding(horizontal = 20.dp).testTag("notify-$choice"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            when (choice) {
                NOTIFY_NONE -> BellOff(22.dp, colors.ink2)
                NOTIFY_COMPUTER -> Icon(Symbols.Computer, contentDescription = null, tint = colors.ink2)
                NOTIFY_PHONE -> Icon(Symbols.Smartphone, contentDescription = null, tint = colors.ink2)
                else -> Icon(Symbols.Notifications, contentDescription = null, tint = colors.ink2)
            }
        }
        Column(Modifier.weight(1f)) {
            Text(label, style = TextStyle(fontSize = 16.sp, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal), color = colors.ink)
            if (usual) Text(stringResource(R.string.chat_notify_usual), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
        }
        if (chosen) Icon(Symbols.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
    }
}

/** « Salons masqués (n) » at the foot of the list: folded, each row with « Afficher ». */
@Composable
internal fun HiddenHeader(count: Int, open: Boolean, onToggle: () -> Unit) {
    val colors = PlimailTheme.colors
    Text(
        stringResource(R.string.chat_hidden_section, count) + if (open) " ▾" else " ▸",
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = colors.ink2,
        modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onToggle).padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 8.dp).testTag("hiddenHeader"),
    )
}

@Composable
internal fun HiddenRow(name: String, hasNew: Boolean, id: String, onOpen: () -> Unit, onShow: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = 20.dp, vertical = 8.dp).testTag("hidden-$id"), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = TextStyle(fontSize = 15.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (hasNew) NewDot(Modifier.padding(start = 8.dp))
        Box(Modifier.weight(1f))
        val name = stringResource(R.string.chat_show_name, name)
        Text(
            stringResource(R.string.chat_show),
            style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
            color = colors.info,
            modifier = Modifier.clickable(role = Role.Button, onClick = onShow).padding(8.dp).semantics { contentDescription = name }.testTag("show-$id"),
        )
    }
}

/** The bell of an open conversation's top bar: where it notifies. */
@Composable
internal fun ThreadBell(c: ChatConversation, usual: String?, actions: ChatThreadActions) {
    var open by remember { mutableStateOf(false) }
    HeaderButton(stringResource(R.string.chat_notifications), { open = true }, Modifier.testTag("notifyButton")) {
        if (c.muted) MutedBell(size = 22.dp, tint = PlimailTheme.colors.ink)
        else Icon(Symbols.Notifications, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp))
    }
    if (open) NotificationsSheet(c, usual, { open = false }, actions::setNotifications)
}

/** An eye, an eye struck through and the way out (Material `visibility`, `visibility_off`, `logout`, Apache 2.0, 24 dp viewport). */
internal object ChatIcons {
    val On: ImageVector by lazy {
        icon("On", "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z")
    }
    val Off: ImageVector by lazy {
        icon("Off", "M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78l3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01z")
    }

    val Leave: ImageVector by lazy {
        icon("Leave", "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z")
    }

    private fun icon(name: String, path: String) = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        .addPath(PathParser().parsePathString(path).toNodes(), fill = SolidColor(Color.Black)).build()
}
