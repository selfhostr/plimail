package io.selfhostr.plimail.feature.settings

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.components.SingletonComponent
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.BiometricSupport
import io.selfhostr.plimail.core.auth.LockSettings
import io.selfhostr.plimail.core.auth.PinError
import io.selfhostr.plimail.core.auth.PinException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Is a strong biometric enrolled on this phone; a seam for the tests. */
fun interface BiometricAvailability {
    fun available(): Boolean
}

data class LockSettingsUiState(
    val lock: LockSettings = LockSettings(),
    val biometricAvailable: Boolean = false,
    /** The delay being saved. */
    val saving: Int? = null,
    val error: SettingsError? = null,
    /** « Nouveau code » and « Code actuel, s'il y en a un », typed in the page as on iOS. */
    val newPin: String = "",
    val currentPin: String = "",
    val pinBusy: Boolean = false,
    val pinError: PinFormError? = null,
    val done: PinDone? = null,
) {
    val canSavePin: Boolean get() = newPin.length >= 4 && !pinBusy
}

/** « Code enregistré. » or « Code supprimé. » */
enum class PinDone(val message: Int) {
    Saved(R.string.settings_pin_saved),
    Removed(R.string.settings_pin_removed),
}

enum class PinFormError(val message: Int) {
    Format(R.string.settings_pin_error_format),
    CurrentWrong(R.string.settings_pin_error_current),
    Network(R.string.settings_error_network),
    Failed(R.string.settings_error_save),
}

/**
 * Réglages > Verrouillage (iOS LockSettingsView): « Verrouiller après », the PIN typed in the page (saved or
 * removed with the current one), and the fingerprint or face, Android's own way to open the lock.
 */
@HiltViewModel
class LockSettingsViewModel @Inject constructor(
    private val appLock: AppLock,
    biometric: BiometricAvailability,
) : ViewModel() {
    private val _state = MutableStateFlow(LockSettingsUiState(biometricAvailable = biometric.available()))
    val state: StateFlow<LockSettingsUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch { appLock.settings.collect { l -> _state.update { it.copy(lock = l) } } }
    }

    /** Each time the screen shows: the PIN may have been set or removed on the web. */
    fun refresh() {
        viewModelScope.launch { appLock.sync() }
    }

    fun setAutoLock(minutes: Int) {
        if (_state.value.saving != null || minutes == _state.value.lock.autoLockMinutes) return
        _state.update { it.copy(saving = minutes, error = null) }
        viewModelScope.launch {
            val error = try {
                appLock.setAutoLock(minutes)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: PinException) {
                if (e.error == PinError.Network) SettingsError.Network else SettingsError.Save
            }
            _state.update { it.copy(saving = null, error = error) }
        }
    }

    fun setBiometric(on: Boolean) = appLock.setBiometric(on)

    private fun digits(v: String) = v.filter(Char::isDigit).take(AppLock.PIN_MAX)

    fun newPin(v: String) = _state.update { it.copy(newPin = digits(v), pinError = null, done = null) }
    fun currentPin(v: String) = _state.update { it.copy(currentPin = digits(v), pinError = null, done = null) }

    /** « Enregistrer le code »: sets the PIN, or changes it with the current one. */
    fun savePin() {
        val s = _state.value
        if (!s.canSavePin) return
        if (!AppLock.PIN.matches(s.newPin)) {
            _state.update { it.copy(pinError = PinFormError.Format, done = null) }
            return
        }
        pinCall(PinDone.Saved) { appLock.setPin(s.newPin, current = s.currentPin.ifEmpty { null }) }
    }

    /** « Supprimer le code »: needs the current one. */
    fun removePin() {
        val s = _state.value
        if (s.pinBusy) return
        if (s.currentPin.isEmpty()) {
            _state.update { it.copy(pinError = PinFormError.CurrentWrong, done = null) }
            return
        }
        pinCall(PinDone.Removed) { appLock.removePin(s.currentPin) }
    }

    private fun pinCall(done: PinDone, block: suspend () -> Unit) {
        _state.update { it.copy(pinBusy = true, pinError = null, done = null) }
        viewModelScope.launch {
            val failed = try {
                block()
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: PinException) {
                when (e.error) {
                    PinError.Format -> PinFormError.Format
                    PinError.CurrentWrong -> PinFormError.CurrentWrong
                    PinError.Network -> PinFormError.Network
                    PinError.Failed -> PinFormError.Failed
                }
            }
            _state.update {
                if (failed == null) {
                    it.copy(pinBusy = false, newPin = "", currentPin = "", done = done)
                } else {
                    it.copy(pinBusy = false, pinError = failed)
                }
            }
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object BiometricModule {
    @Provides
    fun biometricAvailability(@ApplicationContext context: Context): BiometricAvailability =
        BiometricAvailability { BiometricSupport.available(context) }
}
