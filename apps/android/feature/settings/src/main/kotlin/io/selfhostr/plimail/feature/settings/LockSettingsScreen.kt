package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.Space

// ---- Verrouillage ----------------------------------------------------------------------------------------------

interface LockSettingsActions {
    fun back() {}
    fun editPin(mode: PinEditMode) {}
    fun setAutoLock(minutes: Int) {}
    fun setBiometric(on: Boolean) {}
}

@Composable
fun LockSettingsRoute(onBack: () -> Unit, onEditPin: (PinEditMode) -> Unit, viewModel: LockSettingsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    LockSettingsScreen(
        state,
        object : LockSettingsActions {
            override fun back() = onBack()
            override fun editPin(mode: PinEditMode) = onEditPin(mode)
            override fun setAutoLock(minutes: Int) = viewModel.setAutoLock(minutes)
            override fun setBiometric(on: Boolean) = viewModel.setBiometric(on)
        },
    )
}

@Composable
fun LockSettingsScreen(state: LockSettingsUiState, actions: LockSettingsActions) {
    val colors = PlimailTheme.colors
    val lock = state.lock
    SettingsSubScreen(stringResource(R.string.settings_lock), onBack = actions::back) {
        ErrorLine(state.error)
        SettingsGroup {
            SettingsRow(
                stringResource(R.string.settings_lock_pin),
                icon = SettingsIcons.Lock,
                value = stringResource(if (lock.hasPin) R.string.settings_lock_pin_on else R.string.settings_lock_pin_none),
            )
            GroupDivider()
            if (lock.hasPin) {
                SettingsRow(stringResource(R.string.settings_lock_pin_change), chevron = true, onClick = { actions.editPin(PinEditMode.Change) })
                GroupDivider()
                SettingsRow(
                    stringResource(R.string.settings_lock_pin_remove),
                    onClick = { actions.editPin(PinEditMode.Remove) },
                    labelColor = colors.warningInk,
                )
            } else {
                SettingsRow(stringResource(R.string.settings_lock_pin_set), chevron = true, onClick = { actions.editPin(PinEditMode.Set) })
            }
        }
        if (!lock.hasPin) {
            FootNote(stringResource(R.string.settings_lock_no_pin_note))
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_lock_after), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                SettingsGroup {
                    AppLock.AUTO_LOCK_CHOICES.forEachIndexed { i, m ->
                        if (i > 0) GroupDivider()
                        SettingsRow(
                            if (m == 0) stringResource(R.string.settings_lock_never) else stringResource(R.string.settings_lock_minutes, m),
                            role = Role.RadioButton,
                            onClick = if (state.saving == null) ({ actions.setAutoLock(m) }) else null,
                            trailing = {
                                when {
                                    state.saving == m -> CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                                    state.saving == null && m == lock.autoLockMinutes -> Icon(
                                        SettingsIcons.Check,
                                        contentDescription = stringResource(R.string.settings_selected),
                                        modifier = Modifier.size(20.dp),
                                        tint = colors.info,
                                    )
                                }
                            },
                        )
                    }
                }
                FootNote(stringResource(R.string.settings_lock_after_note))
            }
            if (state.biometricAvailable) {
                SettingsGroup {
                    SettingsRow(
                        stringResource(R.string.settings_lock_biometric),
                        supporting = stringResource(R.string.settings_lock_biometric_note),
                        role = Role.Switch,
                        onClick = { actions.setBiometric(!lock.biometric) },
                        trailing = { Switch(checked = lock.biometric, onCheckedChange = null) },
                    )
                }
            }
        }
    }
}

// ---- Code PIN --------------------------------------------------------------------------------------------------

interface PinEditActions {
    fun back() {}
    fun current(v: String) {}
    fun pin(v: String) {}
    fun confirm(v: String) {}
    fun save() {}
}

@Composable
fun PinEditRoute(onDone: () -> Unit, viewModel: PinEditViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onDone() }
    PinEditScreen(
        state,
        object : PinEditActions {
            override fun back() = onDone()
            override fun current(v: String) = viewModel.current(v)
            override fun pin(v: String) = viewModel.pin(v)
            override fun confirm(v: String) = viewModel.confirm(v)
            override fun save() = viewModel.save()
        },
    )
}

@Composable
fun PinEditScreen(state: PinEditUiState, actions: PinEditActions) {
    val title = when (state.mode) {
        PinEditMode.Set -> R.string.settings_lock_pin_set
        PinEditMode.Change -> R.string.settings_lock_pin_change
        PinEditMode.Remove -> R.string.settings_lock_pin_remove
    }
    val pinKeyboard = KeyboardOptions(keyboardType = KeyboardType.NumberPassword)
    val hidden = PasswordVisualTransformation()
    val error = state.error?.let { stringResource(it.message) }
    SettingsSubScreen(stringResource(title), onBack = actions::back) {
        Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
            if (state.mode != PinEditMode.Set) {
                PlimailTextField(
                    state.current,
                    actions::current,
                    label = stringResource(R.string.settings_pin_current),
                    keyboardOptions = pinKeyboard,
                    visualTransformation = hidden,
                    error = error.takeIf { state.error == PinFormError.CurrentWrong },
                )
            }
            if (state.mode != PinEditMode.Remove) {
                PlimailTextField(
                    state.pin,
                    actions::pin,
                    label = stringResource(R.string.settings_pin_new),
                    keyboardOptions = pinKeyboard,
                    visualTransformation = hidden,
                    error = error.takeIf { state.error == PinFormError.Format },
                )
                PlimailTextField(
                    state.confirm,
                    actions::confirm,
                    label = stringResource(R.string.settings_pin_confirm),
                    keyboardOptions = pinKeyboard,
                    visualTransformation = hidden,
                    error = error.takeIf { state.error == PinFormError.Mismatch },
                )
            }
            if (state.error == PinFormError.Network || state.error == PinFormError.Failed) {
                Text(error.orEmpty(), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
            }
            PrimaryButton(
                stringResource(if (state.mode == PinEditMode.Remove) R.string.settings_delete else R.string.settings_save),
                onClick = actions::save,
                enabled = !state.saving,
                loading = state.saving,
            )
            if (state.mode != PinEditMode.Remove) FootNote(stringResource(R.string.settings_pin_note))
        }
    }
}
