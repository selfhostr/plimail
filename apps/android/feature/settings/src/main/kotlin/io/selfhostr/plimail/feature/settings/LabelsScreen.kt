package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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

/**
 * iOS LabelsView: each label with its colour dot, « Nouvelle étiquette » at the end, the note, then the error.
 * A tap edits the name and the colour; iOS deletes by swiping, Android with the bin of the row, after a confirmation.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
internal fun LabelsScreen(state: LabelsUiState, vm: LabelsViewModel, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_labels), onBack = onBack) {
        if (state.labels.isEmpty() && (state.loading || state.error != null)) {
            LoadingOrError(state.loading, state.error, vm::load)
            return@SettingsSubScreen
        }
        SettingsGroup {
            state.labels.forEach { l ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clickable(role = Role.Button) { vm.edit(l) }.padding(start = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(Modifier.size(14.dp).clip(CircleShape).background(parseHex(l.color) ?: colors.ink3))
                    Text(l.name, modifier = Modifier.weight(1f), style = TextStyle(fontSize = 16.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    IconButton(onClick = { vm.askDelete(l) }, modifier = Modifier.size(Size.touch)) {
                        Icon(PlimailIcons.Trash, contentDescription = stringResource(R.string.settings_label_delete_cd, l.name), tint = colors.ink2)
                    }
                }
                GroupDivider()
            }
            SettingsRow(stringResource(R.string.settings_label_new), modifier = Modifier.testTag("newLabelRow"), icon = SettingsIcons.Add, onClick = vm::create)
        }
        Footnote(stringResource(R.string.settings_labels_note))
        ErrorLine(state.error, state.detail)
    }
    state.editing?.let { draft ->
        AlertDialog(
            onDismissRequest = vm::cancelEdit,
            title = { Text(stringResource(if (draft.id == null) R.string.settings_label_new else R.string.settings_label)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                    PlimailTextField(draft.name, vm::onName, stringResource(R.string.settings_label_name), modifier = Modifier.testTag("labelName"))
                    PageLabel(stringResource(R.string.settings_label_color))
                    // iOS: four to a row, 34 wide, a white check on the chosen one.
                    FlowRow(
                        maxItemsInEachRow = 4,
                        horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalArrangement = Arrangement.spacedBy(Space.s4),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        LabelsViewModel.COLORS.forEach { hex ->
                            val selected = hex.equals(draft.color, ignoreCase = true)
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier.size(Size.touch)
                                    .semantics { role = Role.RadioButton; this.selected = selected; contentDescription = hex }
                                    .clickable(role = Role.RadioButton) { vm.onColor(hex) },
                            ) {
                                Box(Modifier.size(34.dp).clip(CircleShape).background(parseHex(hex) ?: Color.Gray), contentAlignment = Alignment.Center) {
                                    if (selected) Icon(SettingsIcons.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
                                }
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
            confirmButton = { TextButton(onClick = vm::delete) { Text(stringResource(R.string.settings_label_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = vm::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}
