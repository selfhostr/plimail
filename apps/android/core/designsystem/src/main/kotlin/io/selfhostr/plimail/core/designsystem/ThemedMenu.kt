package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

// iOS `ThemedMenu`, `themedContextMenu` and `themedConfirmation` (Components.swift, 0.1.17): menus and confirmations
// drawn in the app's theme rather than the system's.

/** One choice of a themed menu or confirmation. [dot]: a colour in the icon's place (a calendar, an account). */
data class MenuAction(
    val title: String,
    val icon: ImageVector? = null,
    val dot: Color? = null,
    /** The current choice, ticked on the right. */
    val checked: Boolean = false,
    val destructive: Boolean = false,
    val enabled: Boolean = true,
    /** A line of explanation under the title. */
    val subtitle: String? = null,
    val onClick: () -> Unit,
)

/**
 * The menu next to the button that opened it: the rows on the raised surface, 14 rounded, a fine line around,
 * [sections] parted by a thicker line. A choice closes it ([onDismiss]) before it runs.
 */
@Composable
fun ThemedMenu(expanded: Boolean, onDismiss: () -> Unit, sections: List<List<MenuAction>>, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        modifier = modifier.widthIn(min = 200.dp),
        shape = RoundedCornerShape(14.dp),
        containerColor = colors.surfaceRaised,
        border = androidx.compose.foundation.BorderStroke(0.5.dp, colors.lineStrong),
    ) {
        sections.forEachIndexed { index, section ->
            if (index > 0) Box(Modifier.fillMaxWidth().height(6.dp).background(colors.line))
            section.forEachIndexed { row, action ->
                if (row > 0) Box(Modifier.padding(start = 14.dp).fillMaxWidth().height(0.5.dp).background(colors.line))
                MenuRow(action, centered = false) {
                    onDismiss()
                    action.onClick()
                }
            }
        }
    }
}

/**
 * The confirmation from the bottom (iOS `themedConfirmation`): [title] and [message], the [actions] on one card,
 * [cancel] on its own under it. A choice or "Annuler" closes it.
 */
@Composable
fun ThemedConfirmation(
    title: String?,
    actions: List<MenuAction>,
    cancel: String,
    onDismiss: () -> Unit,
    message: String? = null,
) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(16.dp)
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().clickable(onClick = onDismiss, indication = null, interactionSource = null), contentAlignment = Alignment.BottomCenter) {
            Column(
                Modifier.navigationBarsPadding().padding(horizontal = 10.dp, vertical = 10.dp).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.fillMaxWidth().clip(shape).background(colors.surfaceRaised).border(0.5.dp, colors.lineStrong, shape)) {
                    if (title != null || message != null) {
                        Column(
                            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            title?.let {
                                Text(it, modifier = Modifier.semantics { heading() }, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = colors.ink, textAlign = TextAlign.Center)
                            }
                            message?.let { Text(it, fontSize = 13.sp, color = colors.ink2, textAlign = TextAlign.Center) }
                        }
                    }
                    actions.forEachIndexed { index, action ->
                        if (index > 0 || title != null || message != null) Box(Modifier.fillMaxWidth().height(0.5.dp).background(colors.line))
                        MenuRow(action, centered = true) {
                            onDismiss()
                            action.onClick()
                        }
                    }
                }
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 54.dp)
                        .clip(shape)
                        .background(colors.surfaceRaised)
                        .border(0.5.dp, colors.lineStrong, shape)
                        .clickable(role = Role.Button, onClick = onDismiss),
                    contentAlignment = Alignment.Center,
                ) { Text(cancel, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = colors.ink) }
            }
        }
    }
}

@Composable
private fun MenuRow(action: MenuAction, centered: Boolean, choose: () -> Unit) {
    val colors = PlimailTheme.colors
    val tint = if (action.destructive) colors.warningInk else colors.ink
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = if (centered) 54.dp else 48.dp)
            .clickable(enabled = action.enabled, role = Role.Button, onClick = choose)
            .semantics { selected = action.checked }
            .alpha(if (action.enabled) 1f else 0.4f)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        when {
            action.dot != null -> Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) { Box(Modifier.size(10.dp).background(action.dot, CircleShape)) }
            action.icon != null -> Icon(action.icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(
                action.title,
                fontSize = if (centered) 16.sp else 15.sp,
                fontWeight = if (action.checked) FontWeight.SemiBold else FontWeight.Normal,
                color = tint,
                textAlign = if (centered) TextAlign.Center else TextAlign.Start,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
            action.subtitle?.let {
                Text(it, fontSize = 12.sp, color = colors.ink2, modifier = Modifier.fillMaxWidth().widthIn(max = 240.dp))
            }
        }
        if (action.checked) Icon(Symbols.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
    }
}
