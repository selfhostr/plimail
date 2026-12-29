package io.selfhostr.plimail.feature.lock

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.BiometricRequest
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.UnlockResult
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.ui.share.ShareStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.crypto.Cipher
import javax.inject.Inject

enum class LockError { WrongPin, WrongPinOffline, Network, Failed }

data class LockUiState(
    /** The first letter of the user name, in the round avatar. */
    val initial: String = "",
    /** The PIN's length when this phone knows it (set or typed here); else the dots grow up to 6. */
    val pinLength: Int? = null,
    val entered: Int = 0,
    val busy: Boolean = false,
    val error: LockError? = null,
    /** The tries left before the phone signs out and erases its mail; 0 when none was used, or not known. */
    val triesLeft: Int = 0,
    val biometric: Boolean = false,
    /** The fingerprint or face is off until the PIN is typed once. */
    val biometricWaits: Boolean = false,
    val signingOut: Boolean = false,
    /** What other apps shared and is not sent yet: the confirmation says a sign-out deletes it. */
    val waitingShares: Int = 0,
    /** What is being moved and a sign-out would lose. Only how many: locked, nothing is named, nor sent to end it. */
    val movesAtStake: Int = 0,
) {
    /** The dots shown: the known length, else 4 growing with the digits typed, up to 6. */
    val dots: Int get() = pinLength ?: entered.coerceIn(MIN, MAX)

    /**
     * The PIN's length comes from the server (`lockPinLength`), so its last digit sends it, no button. Only a PIN
     * of unknown length (set before the server counted them) shows "Déverrouiller" once 4 digits are in, so that
     * it never burns one of the 5 tries at its 4th digit; the 6th sends it (as iOS).
     */
    val canSubmit: Boolean get() = pinLength == null && entered >= MIN && !busy

    companion object {
        const val MIN = 4
        const val MAX = 6
    }
}

/**
 * The lock screen (the mobile mockup Lock): the PIN pad sends the PIN to `auth.unlock` at its last
 * digit; without the server, the phone checks it itself ([AppLock.unlock]). The digits stay in this view model, never in the state the screen draws.
 */
@HiltViewModel
class LockViewModel @Inject constructor(
    private val appLock: AppLock,
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
    private val shares: ShareStore? = null,
    private val moves: KeptMoves? = null,
) : ViewModel() {
    private val digits = StringBuilder()
    private val _state = MutableStateFlow(LockUiState())
    val state: StateFlow<LockUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            appLock.settings.collect { s ->
                _state.update { it.copy(pinLength = s.pinLength, biometric = s.biometric && s.hasPin, biometricWaits = s.biometricWaits && s.hasPin) }
            }
        }
        viewModelScope.launch { shares?.items?.collect { _ -> _state.update { it.copy(waitingShares = shares.waiting(sessions.state.value.shareOwner)) } } }
        // The server refused, late, the PIN the phone had accepted: the lock is back, and says why.
        viewModelScope.launch { appLock.refusedLate.collect { late -> if (late) _state.update { it.copy(error = LockError.WrongPin, triesLeft = appLock.triesLeft()) } } }
        // From the first drawing, and at each lock: this model outlives the screen.
        viewModelScope.launch { appLock.locked.collect { locked -> if (locked) _state.update { it.copy(triesLeft = appLock.triesLeft()) } } }
        _state.update { it.copy(triesLeft = appLock.triesLeft()) }
        _state.update { it.copy(initial = sessions.session?.username?.firstOrNull()?.uppercase().orEmpty()) }
    }

    fun digit(d: Int) {
        val s = _state.value
        if (s.busy || digits.length >= (s.pinLength ?: LockUiState.MAX)) return
        digits.append(d)
        _state.update { it.copy(entered = digits.length, error = null) }
        if (digits.length == (s.pinLength ?: LockUiState.MAX)) submit()
    }

    fun delete() {
        if (_state.value.busy || digits.isEmpty()) return
        digits.setLength(digits.length - 1)
        _state.update { it.copy(entered = digits.length) }
    }

    fun submit() {
        if (_state.value.busy || digits.length < LockUiState.MIN) return
        val pin = digits.toString()
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val result = appLock.unlock(pin)
            wipe()
            _state.update {
                it.copy(
                    busy = false,
                    triesLeft = when (result) {
                        is UnlockResult.WrongPin -> result.triesLeft
                        is UnlockResult.WrongPinOffline -> result.triesLeft
                        else -> appLock.triesLeft()
                    },
                    entered = 0,
                    error = when (result) {
                        is UnlockResult.WrongPin -> LockError.WrongPin
                        is UnlockResult.WrongPinOffline -> LockError.WrongPinOffline
                        UnlockResult.Network -> LockError.Network
                        UnlockResult.Failed -> LockError.Failed
                        UnlockResult.Unlocked, UnlockResult.SignedOut -> null
                    },
                )
            }
        }
    }

    /** Emptied and overwritten: `setLength` alone leaves the digits in the buffer. */
    private fun wipe() {
        for (i in digits.indices) digits.setCharAt(i, '0')
        digits.setLength(0)
    }

    override fun onCleared() = wipe()

    /** What the prompt asks for: the strong kind bound to its cipher, or the weak kind; null: the PIN only. */
    fun biometricRequest(): BiometricRequest? = appLock.biometricRequest()

    /** The prompt succeeded: the strong kind unlocks only when its cipher, now authenticated, works. */
    fun biometricSucceeded(cipher: Cipher?) {
        appLock.unlockWithBiometric(cipher)
    }

    /** The question of the sign-out opens. */
    fun askSignOut() {
        viewModelScope.launch { moves?.countAtStake()?.let { n -> _state.update { it.copy(movesAtStake = n) } } }
    }

    /** "Se déconnecter": revokes the device token when the server answers, then forgets it either way. */
    fun signOut() {
        if (_state.value.signingOut) return
        _state.update { it.copy(signingOut = true) }
        // First: whatever ends the session during the call, the user asked for a sign-out.
        val owner = sessions.state.value.shareOwner
        shares?.erase(owner)
        viewModelScope.launch {
            // [last]: shared since, while the server answered.
            appLock.leave(last = { shares?.erase(owner) }) { authApi.authLogout(AuthLogoutRequest()) }
            _state.update { it.copy(signingOut = false) }
        }
    }
}
