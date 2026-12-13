package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space

@Composable
fun LabelsRoute(onBack: () -> Unit, viewModel: LabelsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LabelsScreen(state, viewModel, onBack)
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
/** Étiquettes: touch one to rename or recolour it; the bin removes it from every message after a confirmation. */
@Composable
internal fun LabelsScreen(state: LabelsUiState, vm: LabelsViewModel, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_labels), onBack = onBack) {
        if (state.labels.isEmpty() && (state.loading || state.error != null)) LoadingOrError(state.loading, state.error, vm::load)
        else ErrorLine(state.error, state.detail)
        SettingsGroup {
            state.labels.forEach { l ->
                SettingsRow(
                    l.name,
                    onClick = { vm.edit(l) },
                    trailing = {
                        IconButton(onClick = { vm.askDelete(l) }, modifier = Modifier.size(Size.touch)) {
                            Icon(PlimailIcons.Trash, contentDescription = stringResource(R.string.settings_label_delete_cd, l.name), tint = colors.ink2)
                        }
                    },
                    icon = null,
                )
                GroupDivider()
            }
            SettingsRow(stringResource(R.string.settings_label_new), icon = SettingsIcons.Add, onClick = vm::create)
        }
        FootNote(stringResource(R.string.settings_labels_note))
    }
    state.editing?.let { draft ->
        AlertDialog(
            onDismissRequest = vm::cancelEdit,
            title = { Text(stringResource(if (draft.id == null) R.string.settings_label_new else R.string.settings_label)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                    PlimailTextField(draft.name, vm::onName, stringResource(R.string.settings_label_name))
                    Text(stringResource(R.string.settings_label_color), color = colors.ink2)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.s6), verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                        LabelsViewModel.COLORS.forEach { hex ->
                            val selected = hex.equals(draft.color, ignoreCase = true)
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier.size(Size.touch).clip(CircleShape).background(parseHex(hex) ?: Color.Gray)
                                    .semantics { role = Role.RadioButton; this.selected = selected; contentDescription = hex }
                                    .clickable(role = Role.RadioButton) { vm.onColor(hex) },
                            ) {
                                if (selected) Icon(SettingsIcons.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = vm::save, enabled = draft.name.isNotBlank() && !state.saving) { Text(stringResource(R.string.settings_save)) } },
            dismissButton = { TextButton(onClick = vm::cancelEdit) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
    state.removing?.let {
        AlertDialog(
            onDismissRequest = vm::cancelDelete,
            title = { Text(stringResource(R.string.settings_label_delete_title)) },
            text = { Text(stringResource(R.string.settings_label_delete_body)) },
            confirmButton = { TextButton(onClick = vm::delete) { Text(stringResource(R.string.settings_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = vm::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}
