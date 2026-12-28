package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.designsystem.PlimailTheme

// ---- Verrouillage ----------------------------------------------------------------------------------------------

interface LockSettingsActions {
    fun back() {}
    fun setAutoLock(minutes: Int) {}
    fun setBiometric(on: Boolean) {}
    fun newPin(v: String) {}
    fun currentPin(v: String) {}
    fun savePin() {}
    fun removePin() {}
    fun setWidgetsHideContent(hides: Boolean) {}
}

@Composable
fun LockSettingsRoute(onBack: () -> Unit, viewModel: LockSettingsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    LockSettingsScreen(
        state,
        object : LockSettingsActions {
            override fun back() = onBack()
            override fun setAutoLock(minutes: Int) = viewModel.setAutoLock(minutes)
            override fun setBiometric(on: Boolean) = viewModel.setBiometric(on)
            override fun newPin(v: String) = viewModel.newPin(v)
            override fun currentPin(v: String) = viewModel.currentPin(v)
            override fun savePin() = viewModel.savePin()
            override fun removePin() = viewModel.removePin()
            override fun setWidgetsHideContent(hides: Boolean) = viewModel.setWidgetsHideContent(hides)
        },
    )
}

/**
 * iOS LockSettingsView: « Verrouiller après » in a card, then « Code PIN »: the new code and the current one typed
 * in the page, « Enregistrer le code » and « Supprimer le code ». The fingerprint or face row is Android's: iOS
 * offers Face ID on the lock screen by itself, Android needs a Keystore key made here first. Then « Widgets », as
 * on iOS: « Masquer le contenu des widgets », off by default and independent of the PIN; on, the agenda widgets
 * show « Contenu masqué » instead of the events. The footnote is Android's: only the agenda has widgets here, and
 * Android has no setting to hide them on the lock screen.
 */
@Composable
fun LockSettingsScreen(state: LockSettingsUiState, actions: LockSettingsActions) {
    val colors = PlimailTheme.colors
    val lock = state.lock
    SettingsSubScreen(stringResource(R.string.settings_lock), onBack = actions::back) {
        IosCard {
            val choices = AppLock.AUTO_LOCK_CHOICES
            PickerRow(
                stringResource(R.string.settings_lock_after),
                options = choices.map { if (it == 0) stringResource(R.string.settings_lock_never) else stringResource(R.string.settings_lock_minutes, it) },
                selected = choices.indexOf(state.saving ?: lock.autoLockMinutes).takeIf { it >= 0 } ?: 0,
                enabled = state.saving == null,
                line = false,
            ) { actions.setAutoLock(choices[it]) }
        }
        ErrorLine(state.error)
        PageLabel(stringResource(R.string.settings_lock_pin))
        IosCard {
            PinField(stringResource(R.string.settings_pin_new_prompt), state.newPin, actions::newPin, Modifier.testTag("newPinField"))
            RowLine()
            PinField(stringResource(R.string.settings_pin_current_prompt), state.currentPin, actions::currentPin, Modifier.testTag("currentPinField"))
        }
        PageButton(
            stringResource(R.string.settings_pin_save),
            primary = true,
            enabled = state.canSavePin,
            busy = state.pinBusy,
            modifier = Modifier.testTag("savePinButton"),
            onClick = actions::savePin,
        )
        PageButton(
            stringResource(R.string.settings_pin_remove),
            primary = false,
            enabled = !state.pinBusy,
            modifier = Modifier.testTag("removePinButton"),
            onClick = actions::removePin,
        )
        state.done?.let { Footnote(stringResource(it.message)) }
        state.pinError?.let { Text(stringResource(it.message), style = TextStyle(fontSize = 13.sp), color = colors.warningInk) }
        if (state.biometricAvailable && lock.hasPin) {
            IosCard {
                ToggleRow(stringResource(R.string.settings_lock_biometric), lock.biometric, line = false) { actions.setBiometric(it) }
            }
            Footnote(stringResource(R.string.settings_lock_biometric_note))
        }
        PageLabel(stringResource(R.string.settings_lock_widgets))
        IosCard {
            Box(Modifier.testTag("hideWidgetContentToggle")) {
                ToggleRow(stringResource(R.string.settings_lock_widgets_hide), state.widgetsHideContent, line = false) {
                    actions.setWidgetsHideContent(it)
                }
            }
        }
        Footnote(stringResource(R.string.settings_lock_widgets_note))
    }
}

/** iOS `SecureField` with the number pad: 16, 50 high, digits only. */
@Composable
private fun PinField(prompt: String, value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
        cursorBrush = SolidColor(colors.ink),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
        modifier = modifier.fillMaxWidth().heightIn(min = 49.dp).semantics { contentDescription = prompt },
        decorationBox = { field ->
            Box(Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 14.dp), contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink3)
                field()
            }
        },
    )
}

/** The two buttons of the PIN: filled (`primary`, 16 semibold) or on the raised surface in `warningInk`; 50 high, 16 corners. */
@Composable
internal fun PageButton(
    label: String,
    primary: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    /** The warning colour: what takes something away or stops it. A secondary action that does neither says false. */
    danger: Boolean = !primary,
    onClick: () -> Unit,
) {
    val colors = PlimailTheme.colors
    Box(
        modifier.fillMaxWidth().heightIn(min = 50.dp).alpha(if (enabled || busy) 1f else 0.5f)
            .clip(RoundedCornerShape(16.dp))
            .background(if (primary) colors.primary else colors.surfaceRaised)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (busy) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = if (primary) colors.onPrimary else if (danger) colors.warningInk else colors.ink)
        } else {
            Text(
                label,
                style = TextStyle(fontSize = 16.sp, fontWeight = if (primary) FontWeight.SemiBold else FontWeight.Medium),
                color = if (primary) colors.onPrimary else if (danger) colors.warningInk else colors.ink,
            )
        }
    }
}
