package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space

/** A row of a group with a switch at its end; the whole row toggles. */
@Composable
internal fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit, enabled: Boolean = true, supporting: String? = null) {
    SettingsRow(
        label,
        supporting = supporting,
        role = Role.Switch,
        onClick = if (enabled) ({ onChange(!checked) }) else null,
        trailing = { Switch(checked = checked, onCheckedChange = null, enabled = enabled) },
    )
}

/** The save button of a screen's top bar: a spinner while [saving]. */
@Composable
internal fun SaveAction(saving: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = !saving && enabled, modifier = Modifier.heightIn(min = Size.touch)) {
        if (saving) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        } else {
            Text(
                androidx.compose.ui.res.stringResource(R.string.settings_save),
                color = PlimailTheme.colors.info,
                style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold),
            )
        }
    }
}

/** A labelled choice among [options] (value to title), in a menu. */
@Composable
internal fun PickerField(label: String, options: List<Pair<String?, String>>, selected: String?, onSelect: (String?) -> Unit, enabled: Boolean = true) {
    val colors = PlimailTheme.colors
    var open by rememberSaveable { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(label, style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        Surface(
            onClick = { open = true },
            enabled = enabled,
            shape = RoundedCornerShape(12.dp),
            color = colors.surface2,
            border = BorderStroke(1.dp, colors.lineStrong),
            modifier = Modifier.fillMaxWidth().heightIn(min = Size.field),
        ) {
            androidx.compose.foundation.layout.Box(
                contentAlignment = androidx.compose.ui.Alignment.CenterStart,
                modifier = Modifier.heightIn(min = Size.field).padding(horizontal = Space.s7),
            ) {
                Text(options.firstOrNull { it.first == selected }?.second.orEmpty(), style = TextStyle(fontSize = FontSize.input), color = colors.ink)
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    options.forEach { (value, title) ->
                        DropdownMenuItem(text = { Text(title) }, onClick = { open = false; onSelect(value) })
                    }
                }
            }
        }
    }
}

