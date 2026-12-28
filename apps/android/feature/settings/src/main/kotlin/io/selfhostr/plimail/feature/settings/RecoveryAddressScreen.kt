package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme

interface RecoveryAddressActions {
    fun back() {}
    fun open(form: RecoveryForm) {}
    fun close() {}
    fun address(v: String) {}
    fun password(v: String) {}
    fun submit() {}
    fun cancelPending() {}
    fun retry() {}
}

@Composable
fun RecoveryAddressRoute(onBack: () -> Unit, viewModel: RecoveryAddressViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    RecoveryAddressScreen(
        state,
        object : RecoveryAddressActions {
            override fun back() = onBack()
            override fun open(form: RecoveryForm) = viewModel.open(form)
            override fun close() = viewModel.close()
            override fun address(v: String) = viewModel.address(v)
            override fun password(v: String) = viewModel.password(v)
            override fun submit() = viewModel.submit()
            override fun cancelPending() = viewModel.cancelPending()
            override fun retry() = viewModel.load()
        },
    )
}

/**
 * The group « Adresse de secours » of the web's security settings, same words: what it is for, the address in force, the one
 * waiting for its link (« En attente : ouvrez le lien envoyé à … », send again, cancel), then add, change or remove, each
 * asking for the password. A mailbox connected in this same Plimail is a warning, not a refusal.
 */
@Composable
fun RecoveryAddressScreen(state: RecoveryUiState, actions: RecoveryAddressActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_recovery), onBack = actions::back) {
        Footnote(stringResource(R.string.settings_recovery_intro))
        if (!state.loaded) {
            LoadingOrError(loading = state.loadError == null, error = state.loadError, retry = actions::retry)
            return@SettingsSubScreen
        }
        IosCard {
            PageRow(stringResource(R.string.settings_recovery_current), line = state.pending != null, stacked = true) {
                Text(
                    state.email ?: stringResource(R.string.settings_recovery_none),
                    modifier = Modifier.testTag("recoveryCurrent"),
                    style = TextStyle(fontSize = 16.sp),
                    color = colors.ink2,
                )
            }
            if (state.pending != null) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    Text(stringResource(R.string.settings_recovery_pending_label), style = TextStyle(fontSize = 16.sp), color = colors.ink)
                    Text(
                        stringResource(R.string.settings_recovery_pending, state.pending),
                        modifier = Modifier.testTag("recoveryPending"),
                        style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
                        color = colors.ink2,
                    )
                }
            }
        }
        val form = state.form
        if (form == null) {
            if (state.pending != null) {
                PageButton(stringResource(R.string.settings_recovery_resend), primary = true, enabled = !state.busy, modifier = Modifier.testTag("recoveryResend")) {
                    actions.open(RecoveryForm.Resend)
                }
                PageButton(
                    stringResource(R.string.settings_recovery_cancel_pending),
                    primary = false,
                    enabled = !state.busy,
                    busy = state.busy,
                    modifier = Modifier.testTag("recoveryCancelPending"),
                    onClick = actions::cancelPending,
                )
            }
            if (state.email == null) {
                PageButton(stringResource(R.string.settings_recovery_add), primary = state.pending == null, danger = false, enabled = !state.busy, modifier = Modifier.testTag("recoveryAdd")) {
                    actions.open(RecoveryForm.Add)
                }
            } else {
                PageButton(stringResource(R.string.settings_recovery_change), primary = state.pending == null, danger = false, enabled = !state.busy, modifier = Modifier.testTag("recoveryChange")) {
                    actions.open(RecoveryForm.Change)
                }
                PageButton(stringResource(R.string.settings_recovery_remove), primary = false, enabled = !state.busy, modifier = Modifier.testTag("recoveryRemove")) {
                    actions.open(RecoveryForm.Remove)
                }
            }
        } else {
            PageLabel(
                stringResource(
                    when (form) {
                        RecoveryForm.Add -> R.string.settings_recovery_add_title
                        RecoveryForm.Change -> R.string.settings_recovery_change_title
                        RecoveryForm.Resend -> R.string.settings_recovery_resend_title
                        RecoveryForm.Remove -> R.string.settings_recovery_remove_title
                    },
                ),
            )
            IosCard {
                if (form != RecoveryForm.Remove) {
                    FieldRow(
                        value = state.address,
                        onChange = actions::address,
                        placeholder = stringResource(R.string.settings_recovery_email),
                        modifier = Modifier.testTag("recoveryAddressField"),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    )
                }
                PasswordField(stringResource(R.string.settings_recovery_password), state.password, actions::password, Modifier.testTag("recoveryPasswordField"))
            }
            Footnote(
                stringResource(
                    if (form == RecoveryForm.Remove) R.string.settings_recovery_remove_body else R.string.settings_recovery_dialog_intro,
                ),
            )
            if (state.sameAsCurrent) Footnote(stringResource(R.string.settings_recovery_same_as_current), Modifier.testTag("recoverySame"))
            if (state.ownMailbox) Footnote(stringResource(R.string.settings_recovery_own_mailbox), Modifier.testTag("recoveryOwnMailbox"))
            PageButton(
                stringResource(if (form == RecoveryForm.Remove) R.string.settings_recovery_remove_confirm else R.string.settings_recovery_submit),
                primary = form != RecoveryForm.Remove,
                enabled = state.canSend,
                busy = state.busy,
                modifier = Modifier.testTag("recoverySubmit"),
                onClick = actions::submit,
            )
            PageButton(stringResource(R.string.settings_cancel), primary = false, enabled = !state.busy, modifier = Modifier.testTag("recoveryClose"), onClick = actions::close)
        }
        state.error?.let { Text(stringResource(it.message), modifier = Modifier.testTag("recoveryError"), style = TextStyle(fontSize = 13.sp), color = colors.warningInk) }
        state.done?.let { done ->
            Footnote(
                when (done) {
                    is RecoveryDone.Sent -> stringResource(R.string.settings_recovery_sent, done.email)
                    is RecoveryDone.Saved -> stringResource(R.string.settings_recovery_saved)
                    RecoveryDone.Cancelled -> stringResource(R.string.settings_recovery_cancelled)
                    RecoveryDone.Removed -> stringResource(R.string.settings_recovery_removed)
                },
                Modifier.testTag("recoveryDone"),
            )
        }
    }
}

/** A password on a card: 16, 50 high, dots. */
@Composable
private fun PasswordField(prompt: String, value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
        cursorBrush = SolidColor(colors.ink),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        modifier = modifier.fillMaxWidth().heightIn(min = 49.dp).semantics { contentDescription = prompt },
        decorationBox = { field ->
            Box(
                Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 14.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (value.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink3)
                field()
            }
        },
    )
}
