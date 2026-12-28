package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space

@Composable
fun AccountFormRoute(onDone: () -> Unit, onSignInAgain: () -> Unit, viewModel: AccountFormViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onDone() }
    // Back from signing in again: the error it cured is gone, and what the server now has shows.
    LifecycleResumeEffect(Unit) {
        viewModel.refreshAfterSignIn()
        onPauseOrDispose {}
    }
    AccountFormScreen(
        state,
        viewModel,
        onBack = onDone,
        onSignInAgain = {
            viewModel.leaveToSignIn()
            onSignInAgain()
        },
    )
}

private val EMAIL = KeyboardOptions(keyboardType = KeyboardType.Email)
private val URI = KeyboardOptions(keyboardType = KeyboardType.Uri)
private val NUMBER = KeyboardOptions(keyboardType = KeyboardType.Number)

/**
 * Edit a mail account: its servers are tried before saving ("Tester la connexion"), and the account is removed after
 * a confirmation. [onSignInAgain]: for an account of Google or Microsoft, or one whose connection is refused.
 */
@Composable
internal fun AccountFormScreen(state: AccountFormUiState, vm: AccountFormViewModel, onBack: () -> Unit, onSignInAgain: () -> Unit = {}) {
    val colors = PlimailTheme.colors
    val f = state.form
    val busy = state.busy || state.testing
    SettingsSubScreen(
        stringResource(R.string.settings_account_edit),
        onBack = onBack,
        action = { SaveAction(state.busy, enabled = !state.loading && f.valid(), onClick = vm::save) },
    ) {
        if (state.loading || (state.error == SettingsError.NotFound) || (f.email.isEmpty() && state.error != null)) {
            LoadingOrError(state.loading, state.error, vm::load)
            return@SettingsSubScreen
        }
        ErrorLine(state.error)
        Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_account_email), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                Text(f.email, style = TextStyle(fontSize = FontSize.input), color = colors.ink)
            }
            PlimailTextField(f.name, { v -> vm.edit { it.copy(name = v) } }, stringResource(R.string.settings_account_name))
            PlimailTextField(f.senderName, { v -> vm.edit { it.copy(senderName = v) } }, stringResource(R.string.settings_account_sender))
        }
        if (f.oauthLocked || state.refused) {
            SecondaryButton(
                stringResource(R.string.settings_account_sign_in_again),
                onClick = onSignInAgain,
                modifier = Modifier.testTag("signInAgain"),
                enabled = !busy,
            )
        }
        if (f.oauthLocked) {
            FootNote(stringResource(R.string.settings_account_oauth_locked))
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                Text(stringResource(R.string.settings_account_imap), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                PlimailTextField(f.imapHost, { v -> vm.edit { it.copy(imapHost = v) } }, stringResource(R.string.settings_account_server), keyboardOptions = URI)
                PlimailTextField(f.imapPort, { v -> vm.edit { it.copy(imapPort = v.filter(Char::isDigit)) } }, stringResource(R.string.settings_account_port), keyboardOptions = NUMBER)
                PlimailTextField(f.user, { v -> vm.edit { it.copy(user = v) } }, stringResource(R.string.settings_account_user), keyboardOptions = EMAIL)
                PlimailTextField(
                    f.password,
                    { v -> vm.edit { it.copy(password = v) } },
                    stringResource(R.string.settings_account_password_keep),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                )
                SettingsGroup { SwitchRow(stringResource(R.string.settings_account_skip_tls), f.skipTlsVerify, { v -> vm.edit { it.copy(skipTlsVerify = v) } }) }
            }
            Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                Text(stringResource(R.string.settings_account_smtp), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                PlimailTextField(f.smtpHost, { v -> vm.edit { it.copy(smtpHost = v) } }, stringResource(R.string.settings_account_server), keyboardOptions = URI)
                PlimailTextField(f.smtpPort, { v -> vm.edit { it.copy(smtpPort = v.filter(Char::isDigit)) } }, stringResource(R.string.settings_account_port), keyboardOptions = NUMBER)
                PickerField(
                    stringResource(R.string.settings_account_security),
                    listOf("SSL" to "SSL/TLS", "STARTTLS" to "STARTTLS"),
                    f.smtpSecurity,
                    { v -> vm.edit { it.copy(smtpSecurity = v ?: "SSL") } },
                )
                PlimailTextField(f.smtpUser, { v -> vm.edit { it.copy(smtpUser = v) } }, stringResource(R.string.settings_account_smtp_user), keyboardOptions = EMAIL)
                PlimailTextField(
                    f.smtpPassword,
                    { v -> vm.edit { it.copy(smtpPassword = v) } },
                    stringResource(R.string.settings_account_smtp_password),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                SecondaryButton(stringResource(R.string.settings_account_test), onClick = vm::test, enabled = !busy && f.valid())
                state.result?.let { r ->
                    val text = if (r.ok) stringResource(R.string.settings_account_test_ok) else stringResource((r.error ?: SettingsError.SignInRefused).message)
                    Text(text, style = TextStyle(fontSize = FontSize.md), color = if (r.ok) colors.ink2 else colors.warningInk)
                }
            }
        }
        PrimaryButton(
            stringResource(R.string.settings_save),
            onClick = vm::save,
            enabled = !state.loading && f.valid(),
            loading = state.busy,
        )
        SecondaryButton(stringResource(R.string.settings_account_delete), onClick = vm::askDelete, enabled = !busy)
    }
    if (state.confirmDelete) {
        AlertDialog(
            onDismissRequest = vm::cancelDelete,
            title = { Text(stringResource(R.string.settings_account_delete_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                    Text(stringResource(R.string.settings_account_delete_body))
                    if (state.offersStop) StopFiltersRow(state.stopFilters, vm::setStopFilters)
                }
            },
            confirmButton = { TextButton(onClick = vm::delete) { Text(stringResource(R.string.settings_delete), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = vm::cancelDelete) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
    if (state.filtersLeft) {
        AlertDialog(
            onDismissRequest = vm::filtersLeftRead,
            title = { Text(stringResource(R.string.settings_account_deleted_title)) },
            text = { Text(stringResource(R.string.settings_account_filters_left)) },
            confirmButton = { TextButton(onClick = vm::filtersLeftRead) { Text(stringResource(R.string.settings_ok)) } },
        )
    }
}

@Composable
internal fun StopFiltersRow(checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).testTag("stopFilters").toggleable(checked, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Spacer(Modifier.size(Space.s5))
        Text(stringResource(R.string.settings_account_stop_filters), Modifier.weight(1f))
    }
}
