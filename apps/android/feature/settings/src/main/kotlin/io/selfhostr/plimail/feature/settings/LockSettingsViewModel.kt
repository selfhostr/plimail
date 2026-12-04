package io.selfhostr.plimail.feature.settings

import android.content.Context
import androidx.lifecycle.SavedStateHandle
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
)

/** Réglages > Verrouillage: the PIN (set, change, remove), the auto-lock delay, the biometric unlock. */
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
        if (_state.value.saving != null || !_state.value.lock.hasPin) return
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
}

@Module
@InstallIn(SingletonComponent::class)
object BiometricModule {
    @Provides
    fun biometricAvailability(@ApplicationContext context: Context): BiometricAvailability =
        BiometricAvailability { BiometricSupport.available(context) }
}

enum class PinEditMode { Set, Change, Remove }

enum class PinFormError(val message: Int) {
    Format(R.string.settings_pin_error_format),
    Mismatch(R.string.settings_pin_error_mismatch),
    CurrentWrong(R.string.settings_pin_error_current),
    Network(R.string.settings_error_network),
    Failed(R.string.settings_error_save),
}

data class PinEditUiState(
    val mode: PinEditMode = PinEditMode.Set,
    val current: String = "",
    val pin: String = "",
    val confirm: String = "",
    val saving: Boolean = false,
    val error: PinFormError? = null,
    val done: Boolean = false,
)

@HiltViewModel
class PinEditViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val appLock: AppLock,
) : ViewModel() {
    // The field of [PinEditDestination], read by name so the JVM tests need no navigation runtime.
    private val _state = MutableStateFlow(
        PinEditUiState(mode = PinEditMode.entries.firstOrNull { it.name == savedState.get<String>("mode") } ?: PinEditMode.Set),
    )
    val state: StateFlow<PinEditUiState> = _state.asStateFlow()

    private fun digits(v: String) = v.filter(Char::isDigit).take(6)

    fun current(v: String) = _state.update { it.copy(current = digits(v), error = null) }
    fun pin(v: String) = _state.update { it.copy(pin = digits(v), error = null) }
    fun confirm(v: String) = _state.update { it.copy(confirm = digits(v), error = null) }

    fun save() {
        val s = _state.value
        if (s.saving) return
        val error = when {
            s.mode != PinEditMode.Set && s.current.isEmpty() -> PinFormError.CurrentWrong
            s.mode != PinEditMode.Remove && !AppLock.PIN.matches(s.pin) -> PinFormError.Format
            s.mode != PinEditMode.Remove && s.pin != s.confirm -> PinFormError.Mismatch
            else -> null
        }
        if (error != null) {
            _state.update { it.copy(error = error) }
            return
        }
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            val failed = try {
                when (s.mode) {
                    PinEditMode.Set -> appLock.setPin(s.pin, current = null)
                    PinEditMode.Change -> appLock.setPin(s.pin, current = s.current)
                    PinEditMode.Remove -> appLock.removePin(s.current)
                }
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
            _state.update { it.copy(saving = false, error = failed, done = failed == null) }
        }
    }
}
