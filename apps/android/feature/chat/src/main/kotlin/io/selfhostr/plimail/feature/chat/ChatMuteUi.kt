package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu

/** The bell struck through of a muted conversation. */
@Composable
internal fun MutedBell(modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.chat_muted)
    Box(modifier.size(14.dp).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Icon(Symbols.Notifications, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(14.dp))
        val line = colors.ink3
        Canvas(Modifier.size(14.dp)) {
            drawLine(line, Offset(size.width * 0.12f, size.height * 0.1f), Offset(size.width * 0.88f, size.height * 0.9f), strokeWidth = 1.5.dp.toPx(), cap = StrokeCap.Round)
        }
    }
}

/** The dot of a muted or hidden conversation in which something is unread, or ([label]) of a channel not opened yet. */
@Composable
internal fun NewDot(modifier: Modifier = Modifier, label: String = stringResource(R.string.chat_has_new)) {
    Box(modifier.size(8.dp).background(PlimailTheme.colors.info, CircleShape).semantics { contentDescription = label })
}

/** The menu of a row (a long press): where it notifies, then hide or show. [onChoose] gets what changes. */
@Composable
internal fun ConversationSettingsMenu(c: ChatConversation, expanded: Boolean, usual: String?, onDismiss: () -> Unit, onChoose: (notifications: String?, hidden: Boolean?) -> Unit) {
    val labels = mapOf(
        NOTIFY_ALL to stringResource(R.string.chat_notify_all),
        NOTIFY_COMPUTER to stringResource(R.string.chat_notify_computer),
        NOTIFY_PHONE to stringResource(R.string.chat_notify_phone),
        NOTIFY_NONE to stringResource(R.string.chat_notify_none),
    )
    val marker = stringResource(R.string.chat_notify_usual)
    ThemedMenu(
        expanded = expanded,
        onDismiss = onDismiss,
        sections = listOf(
            NOTIFY_CHOICES.map { choice ->
                MenuAction(markedLabel(labels.getValue(choice), choice, usual, marker), checked = c.notifications == choice, onClick = { onChoose(choice, null) })
            },
            // The bot channel is muted, not hidden (as on the web).
            if (c.bots) emptyList() else listOf(MenuAction(stringResource(if (c.hidden) R.string.chat_show else R.string.chat_hide), onClick = { onChoose(null, !c.hidden) })),
        ).filter { it.isNotEmpty() },
    )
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

/** The bell of an open conversation's top bar: the same choices as the row's menu (the bot channel is mute-only). */
@Composable
internal fun ThreadBell(c: ChatConversation, usual: String?, actions: ChatThreadActions) {
    var open by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.chat_notifications)
    Box {
        Box(
            Modifier.size(48.dp).clickable(role = Role.Button) { open = true }.semantics { contentDescription = label }.testTag("notifyButton"),
            contentAlignment = Alignment.Center,
        ) {
            if (c.muted) MutedBell(Modifier.size(22.dp)) else Icon(Symbols.Notifications, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp))
        }
        ConversationSettingsMenu(c, open, usual, { open = false }) { n, h -> actions.setSettings(n, h) }
    }
}
