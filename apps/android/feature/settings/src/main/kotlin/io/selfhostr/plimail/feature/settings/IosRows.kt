package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols

// The rows of the iOS settings pages (SettingsPages.swift): a 50 high row on the card, its title in 16, a line under it.

/** The line under a row (iOS `RowDivider`). */
@Composable
internal fun RowLine() = Box(Modifier.fillMaxWidth().height(1.dp).background(PlimailTheme.colors.line))

/** iOS `Footnote`: 13, ink2, 4 in from the cards. */
@Composable
internal fun Footnote(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier = modifier.padding(horizontal = 4.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp), color = PlimailTheme.colors.ink2)

/** The small heading over a card (« Par compte », « Code PIN »): 13 medium, ink2. */
@Composable
internal fun PageLabel(text: String, modifier: Modifier = Modifier) = Text(
    text,
    modifier = modifier.padding(horizontal = 4.dp).semantics { heading() },
    style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
    color = PlimailTheme.colors.ink2,
)

/** A row with its title on the left and [trailing] on the right, 50 high at least. */
@Composable
internal fun PageRow(
    title: String,
    modifier: Modifier = Modifier,
    line: Boolean = true,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, modifier = Modifier.weight(1f), style = TextStyle(fontSize = 16.sp), color = PlimailTheme.colors.ink)
            trailing()
        }
        if (line) RowLine()
    }
}

/** iOS `Toggle` in a row: the whole row switches it; the switch in `info`. */
@Composable
internal fun ToggleRow(title: String, checked: Boolean, enabled: Boolean = true, line: Boolean = true, onChange: (Boolean) -> Unit) {
    PageRow(
        title,
        modifier = Modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .alpha(if (enabled) 1f else 0.5f),
        line = line,
    ) {
        Switch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled,
            colors = SwitchDefaults.colors(checkedTrackColor = PlimailTheme.colors.info, checkedBorderColor = PlimailTheme.colors.info),
        )
    }
}

/**
 * iOS menu `Picker` in a row: the title, then the chosen value in ink2 with its arrows; a tap lists the
 * choices. [options] are the labels, [selected] the index of the current one.
 */
@Composable
internal fun PickerRow(
    title: String,
    options: List<String>,
    selected: Int?,
    enabled: Boolean = true,
    line: Boolean = true,
    onSelect: (Int) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val value = selected?.let(options::getOrNull).orEmpty()
    PageRow(
        title,
        modifier = Modifier.clickable(enabled = enabled, role = Role.DropdownList) { open = true }
            .semantics { stateDescription = value }
            .alpha(if (enabled) 1f else 0.5f),
        line = line,
    ) {
        Box {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(value, style = TextStyle(fontSize = 16.sp), color = PlimailTheme.colors.ink2)
                Icon(Symbols.ExpandMore, contentDescription = null, modifier = Modifier.padding(start = 2.dp).size(18.dp), tint = PlimailTheme.colors.ink2)
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEachIndexed { i, label ->
                    DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            open = false
                            onSelect(i)
                        },
                        trailingIcon = if (i == selected) ({ Icon(Symbols.Check, contentDescription = null, tint = PlimailTheme.colors.info) }) else null,
                    )
                }
            }
        }
    }
}
