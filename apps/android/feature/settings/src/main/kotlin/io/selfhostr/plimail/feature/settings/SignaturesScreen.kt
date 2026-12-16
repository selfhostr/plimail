package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.Symbols
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.RadioButton
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import io.selfhostr.plimail.core.designsystem.PlimailTheme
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

/**
 * iOS SignaturesView: a card of the signatures with « Nouvelle signature » at its end, then « Signature de chaque
 * compte » once there is a signature to choose. Android also lists each alias (none: it sends with its account's).
 */
@Composable
fun SignaturesScreen(state: SignaturesUiState, actions: SignaturesActions) {
    SettingsSubScreen(stringResource(R.string.settings_signatures), onBack = actions::back) {
        if (state.signatures.isEmpty() && (state.loading || state.error != null)) {
            LoadingOrError(state.loading, state.error, actions::retry)
            return@SettingsSubScreen
        }
        IosCard {
            state.signatures.forEach { s ->
                SettingsLinkRow(Symbols.Signature, s.name, onClick = { actions.open(s.id) })
            }
            SettingsLinkRow(
                SettingsIcons.Add,
                stringResource(R.string.settings_signature_new),
                modifier = Modifier.testTag("newSignatureRow"),
                onClick = actions::create,
            )
        }
        if (state.signatures.isNotEmpty() && state.targets.isNotEmpty()) {
            PageLabel(stringResource(R.string.settings_signatures_per_account))
            IosCard {
                state.targets.forEachIndexed { i, t ->
                    val chosen = state.signatures.firstOrNull { it.id == t.signatureId }?.name
                    TargetRow(
                        t,
                        chosen ?: stringResource(if (t.aliasId == null) R.string.settings_signature_none else R.string.settings_signature_inherit),
                        line = i < state.targets.lastIndex,
                        enabled = !state.assigning,
                    ) { actions.pick(t) }
                }
            }
            if (state.targets.any { it.aliasId != null }) Footnote(stringResource(R.string.settings_signatures_note))
        }
        ErrorLine(state.error)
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

/** iOS: the account's chip, its address, then the chosen signature; a tap lists the choices. */
@Composable
private fun TargetRow(target: SignatureTarget, value: String, line: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.DropdownList, onClick = onClick)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AccountChip(MailAccount(target.accountId, target.label, target.address, target.color), 28.dp)
            Column(Modifier.weight(1f)) {
                Text(target.address, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (target.aliasId != null) {
                    Text(target.label, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Text(value, style = TextStyle(fontSize = 15.sp), color = colors.ink2, maxLines = 1)
            Icon(Symbols.ExpandMore, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.ink2)
        }
        if (line) RowLine()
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

/**
 * iOS SignatureEditor: the name on a card, the text on a card, the delete button under them; « Enregistrer » in the
 * bar, off while the name is empty. A signature with formatting or images is shown rendered: Android can still
 * turn it into plain text after a warning, where iOS only renames it.
 */
@Composable
fun SignatureEditScreen(state: SignatureEditUiState, actions: SignatureEditActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(
        stringResource(if (state.isNew) R.string.settings_signature_new else R.string.settings_signature),
        onBack = actions::back,
        action = {
            TextButton(
                onClick = actions::save,
                enabled = !state.saving && !state.loading && state.name.isNotBlank(),
                modifier = Modifier.heightIn(min = Size.touch).testTag("saveSignatureButton"),
            ) {
                if (state.saving) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text(
                        stringResource(R.string.settings_save),
                        color = if (state.name.isNotBlank()) colors.info else colors.ink3,
                        style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold),
                    )
                }
            }
        },
    ) {
        if (state.loading) {
            LoadingOrError(loading = true, error = null, retry = {})
            return@SettingsSubScreen
        }
        IosCard {
            FieldRow(state.name, actions::onName, stringResource(R.string.settings_signature_name), Modifier.testTag("signatureNameField"), line = false)
        }
        if (!state.editable) {
            SignaturePreview(state.previewHtml.orEmpty())
            Footnote(stringResource(R.string.settings_signature_formatted))
            SecondaryButton(stringResource(R.string.settings_signature_edit_as_text), onClick = actions::askEditAsText, enabled = !state.saving)
        } else {
            IosCard {
                FieldRow(
                    state.text,
                    actions::onText,
                    placeholder = "",
                    modifier = Modifier.testTag("signatureTextField"),
                    minLines = 7,
                    description = stringResource(R.string.settings_signature_text),
                    line = false,
                )
            }
        }
        ErrorLine(state.error)
        if (!state.isNew) {
            PageButton(
                stringResource(R.string.settings_signature_delete),
                primary = false,
                enabled = !state.saving,
                modifier = Modifier.testTag("deleteSignatureButton"),
                onClick = actions::askDelete,
            )
        }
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
            confirmButton = { TextButton(onClick = actions::delete) { Text(stringResource(R.string.settings_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}
