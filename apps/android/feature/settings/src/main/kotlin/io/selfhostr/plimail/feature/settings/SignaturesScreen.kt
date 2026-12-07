package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.RadioButton
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

interface SignaturesActions {
    fun back() {}
    fun retry() {}
    fun open(id: String) {}
    fun create() {}
    fun pick(target: SignatureTarget?) {}
    fun assign(target: SignatureTarget, signatureId: String?) {}
}

@Composable
fun SignaturesRoute(onBack: () -> Unit, onOpen: (String?) -> Unit, viewModel: SignaturesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.load()
        onPauseOrDispose {}
    }
    SignaturesScreen(
        state,
        object : SignaturesActions {
            override fun back() = onBack()
            override fun retry() = viewModel.load()
            override fun open(id: String) = onOpen(id)
            override fun create() = onOpen(null)
            override fun pick(target: SignatureTarget?) = viewModel.pick(target)
            override fun assign(target: SignatureTarget, signatureId: String?) = viewModel.assign(target, signatureId)
        },
    )
}

/** The signature library of the user, and which signature each account (and alias) sends with. */
@Composable
fun SignaturesScreen(state: SignaturesUiState, actions: SignaturesActions) {
    SettingsSubScreen(
        stringResource(R.string.settings_signatures),
        onBack = actions::back,
        action = {
            IconButton(onClick = actions::create, modifier = Modifier.size(Size.touch)) {
                Icon(SettingsIcons.Add, contentDescription = stringResource(R.string.settings_signature_new), tint = PlimailTheme.colors.ink)
            }
        },
    ) {
        ErrorLine(state.error.takeIf { state.signatures.isNotEmpty() })
        if (state.targets.isNotEmpty() && state.signatures.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_signatures_per_account), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.ink2)
                SettingsGroup {
                    state.targets.forEachIndexed { i, t ->
                        if (i > 0) GroupDivider()
                        val chosen = state.signatures.firstOrNull { it.id == t.signatureId }?.name
                        SettingsRow(
                            t.label,
                            supporting = t.address,
                            value = chosen ?: stringResource(if (t.aliasId == null) R.string.settings_signature_none else R.string.settings_signature_inherit),
                            chevron = true,
                            onClick = { actions.pick(t) },
                        )
                    }
                }
                FootNote(stringResource(R.string.settings_signatures_note))
            }
        }
        if (state.signatures.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_signatures_empty))
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_signatures_library), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.ink2)
                SettingsGroup {
                    state.signatures.forEachIndexed { i, s ->
                        if (i > 0) GroupDivider()
                        SettingsRow(s.name, supporting = s.preview.ifEmpty { null }, chevron = true, onClick = { actions.open(s.id) })
                    }
                }
            }
        }
    }
    val picking = state.picking
    if (picking != null) {
        AlertDialog(
            onDismissRequest = { actions.pick(null) },
            title = { Text(picking.label) },
            text = {
                Column {
                    val none = stringResource(if (picking.aliasId == null) R.string.settings_signature_none else R.string.settings_signature_inherit)
                    SignatureChoice(none, picking.signatureId == null) { actions.assign(picking, null) }
                    state.signatures.forEach { s -> SignatureChoice(s.name, picking.signatureId == s.id) { actions.assign(picking, s.id) } }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { actions.pick(null) }) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}

@Composable
private fun SignatureChoice(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected = selected, role = Role.RadioButton, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(label, style = TextStyle(fontSize = FontSize.input), color = PlimailTheme.colors.ink)
    }
}

interface SignatureEditActions {
    fun back() {}
    fun onName(value: String) {}
    fun onText(value: String) {}
    fun save() {}
    fun askDelete() {}
    fun cancelDelete() {}
    fun delete() {}
    fun askEditAsText() {}
    fun cancelEditAsText() {}
    fun confirmEditAsText() {}
}

@Composable
fun SignatureEditRoute(onDone: () -> Unit, viewModel: SignatureEditViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onDone() }
    SignatureEditScreen(
        state,
        object : SignatureEditActions {
            override fun back() = onDone()
            override fun onName(value: String) = viewModel.onName(value)
            override fun onText(value: String) = viewModel.onText(value)
            override fun save() = viewModel.save()
            override fun askDelete() = viewModel.askDelete()
            override fun cancelDelete() = viewModel.cancelDelete()
            override fun delete() = viewModel.delete()
            override fun askEditAsText() = viewModel.askEditAsText()
            override fun cancelEditAsText() = viewModel.cancelEditAsText()
            override fun confirmEditAsText() = viewModel.confirmEditAsText()
        },
    )
}

@Composable
fun SignatureEditScreen(state: SignatureEditUiState, actions: SignatureEditActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(
        stringResource(if (state.isNew) R.string.settings_signature_new else R.string.settings_signature_edit),
        onBack = actions::back,
        action = {
            TextButton(onClick = actions::save, enabled = !state.saving && !state.loading, modifier = Modifier.heightIn(min = Size.touch)) {
                if (state.saving) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text(stringResource(R.string.settings_save), color = colors.info, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold))
                }
            }
        },
    ) {
        if (state.loading) {
            LoadingOrError(loading = true, error = null, retry = {})
            return@SettingsSubScreen
        }
        ErrorLine(state.error)
        PlimailTextField(state.name, actions::onName, stringResource(R.string.settings_signature_name))
        if (!state.editable) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_signature_preview), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                SignaturePreview(state.previewHtml.orEmpty())
                SecondaryButton(stringResource(R.string.settings_signature_edit_as_text), onClick = actions::askEditAsText, enabled = !state.saving)
                FootNote(stringResource(R.string.settings_signature_formatted))
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_signature_text), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                OutlinedTextField(
                    value = state.text,
                    onValueChange = actions::onText,
                    minLines = 5,
                    textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
                    shape = RoundedCornerShape(Radius.field),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2,
                        unfocusedContainerColor = colors.surface2,
                        unfocusedBorderColor = colors.lineStrong,
                        focusedBorderColor = colors.ink2,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        if (!state.isNew) SecondaryButton(stringResource(R.string.settings_delete), onClick = actions::askDelete, enabled = !state.saving)
    }
    if (state.confirmText) {
        AlertDialog(
            onDismissRequest = actions::cancelEditAsText,
            title = { Text(stringResource(R.string.settings_signature_text_title)) },
            text = { Text(stringResource(R.string.settings_signature_text_body)) },
            confirmButton = { TextButton(onClick = actions::confirmEditAsText) { Text(stringResource(R.string.settings_signature_text_confirm), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::cancelEditAsText) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
    if (state.confirmDelete) {
        AlertDialog(
            onDismissRequest = actions::cancelDelete,
            title = { Text(stringResource(R.string.settings_signature_delete_title)) },
            text = { Text(stringResource(R.string.settings_signature_delete_body)) },
            confirmButton = { TextButton(onClick = actions::delete) { Text(stringResource(R.string.settings_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}
