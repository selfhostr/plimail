package io.selfhostr.plimail.feature.chat

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

/**
 * « Mon profil de messagerie », from the user's avatar: the status the others see (Automatique, En ligne, Absent, Ne
 * pas déranger, Hors ligne), do-not-disturb during the events of their calendar, and their chat photo, which shows
 * nowhere but in the chat.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProfileSheet(mine: MyChat, actions: ChatListActions, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) { ProfilePanel(mine, actions) }
}

@Composable
internal fun ProfilePanel(mine: MyChat, actions: ChatListActions) {
    val colors = PlimailTheme.colors
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) actions.setPhoto(uri.toString()) }
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = Space.s8).testTag("profileSheet")) {
        Row(Modifier.padding(horizontal = Space.s8), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s8)) {
            ChatAvatar("", size = 64, glyph = Symbols.Person, photoPath = mine.photo, status = mine.effective)
            Column(Modifier.weight(1f)) {
                Text(
                    stringResource(R.string.chat_photo_title),
                    style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.semantics { heading() },
                )
                Text(stringResource(R.string.chat_photo_hint), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
            }
            if (mine.busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
        }
        Row(Modifier.padding(horizontal = Space.s8, vertical = Space.s4), horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
            val pick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
            TextAction(stringResource(if (mine.photo == null) R.string.chat_photo_change else R.string.chat_photo_replace), !mine.busy, pick)
            if (mine.photo != null) TextAction(stringResource(R.string.chat_photo_remove), !mine.busy, actions::removePhoto)
        }
        mine.error?.let { ChatNotice(stringResource(it.message)) }

        SheetTitle(stringResource(R.string.chat_status_title))
        Column(Modifier.selectableGroup()) {
            StatusRow(null, stringResource(R.string.chat_status_auto), stringResource(R.string.chat_status_auto_hint), mine.chosen == null && mine.userId != null, !mine.busy) {
                actions.setStatus(null)
            }
            ChatStatus.entries.forEach { status ->
                StatusRow(status, stringResource(status.label), null, mine.chosen == status, !mine.busy) { actions.setStatus(status) }
            }
        }
        Row(
            Modifier.fillMaxWidth().heightIn(min = Size.touch)
                .toggleable(value = mine.calendarDnd, enabled = !mine.busy, role = Role.Switch, onValueChange = actions::setCalendarDnd)
                .padding(horizontal = Space.s8, vertical = Space.s4).testTag("calendarDnd"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s6),
        ) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.chat_calendar_dnd), style = TextStyle(fontSize = 15.sp), color = colors.ink)
                Text(stringResource(R.string.chat_calendar_dnd_hint), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
            }
            Switch(
                checked = mine.calendarDnd,
                onCheckedChange = null,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
            )
        }
    }
}

@Composable
private fun SheetTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s8, bottom = Space.s2).semantics { heading() },
    )
}

@Composable
private fun TextAction(label: String, enabled: Boolean, onClick: () -> Unit) {
    Box(Modifier.heightIn(min = Size.touch).clickable(enabled = enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.CenterStart) {
        Text(label, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = if (enabled) PlimailTheme.colors.info else PlimailTheme.colors.ink3)
    }
}

@Composable
private fun StatusRow(status: ChatStatus?, label: String, hint: String?, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = Space.s8, vertical = Space.s2).testTag("status-row-${status?.wire ?: "auto"}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            if (status != null) {
                Box(Modifier.size(12.dp).background(status.color(colors), androidx.compose.foundation.shape.CircleShape))
            } else {
                Icon(Symbols.Sync, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(label, style = TextStyle(fontSize = 15.sp), color = colors.ink)
            if (hint != null) Text(hint, style = TextStyle(fontSize = 13.sp), color = colors.ink2)
        }
        if (selected) Icon(Symbols.Check, contentDescription = null, tint = colors.info, modifier = Modifier.size(20.dp))
    }
}
