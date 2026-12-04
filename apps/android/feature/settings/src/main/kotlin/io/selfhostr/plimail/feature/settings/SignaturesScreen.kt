package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
        },
    )
}

/** The signature library of the user, shared with the web; which account uses which is set on the web. */
@Composable
fun SignaturesScreen(state: SignaturesUiState, actions: SignaturesActions) {
    SettingsSubScreen(
        stringResource(R.string.settings_signatures),
        onBack = actions::back,
        action = {
            IconButton(onClick = actions::create, modifier = Modifier.size(44.dp)) {
                Icon(SettingsIcons.Add, contentDescription = stringResource(R.string.settings_signature_new), tint = PlimailTheme.colors.ink)
            }
        },
    ) {
        if (state.signatures.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_signatures_empty))
        } else {
            SettingsGroup {
                state.signatures.forEachIndexed { i, s ->
                    if (i > 0) GroupDivider()
                    SettingsRow(s.name, supporting = s.preview.ifEmpty { null }, chevron = true, onClick = { actions.open(s.id) })
                }
            }
        }
        FootNote(stringResource(R.string.settings_signatures_note))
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
            TextButton(onClick = actions::save, enabled = !state.saving && !state.loading, modifier = Modifier.heightIn(min = 44.dp)) {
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
        Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
            Text(stringResource(R.string.settings_signature_text), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
            OutlinedTextField(
                value = state.text,
                onValueChange = actions::onText,
                readOnly = !state.editable,
                minLines = 5,
                textStyle = TextStyle(fontSize = FontSize.input, color = if (state.editable) colors.ink else colors.ink2),
                shape = RoundedCornerShape(Radius.field),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2,
                    unfocusedContainerColor = colors.surface2,
                    unfocusedBorderColor = colors.lineStrong,
                    focusedBorderColor = colors.ink2,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            if (!state.editable) FootNote(stringResource(R.string.settings_signature_formatted))
        }
        if (!state.isNew) SecondaryButton(stringResource(R.string.settings_delete), onClick = actions::askDelete, enabled = !state.saving)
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
