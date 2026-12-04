package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthRemoveLockPinRequest
import io.selfhostr.plimail.api.models.AuthSetLockPinRequest
import io.selfhostr.plimail.api.models.AuthUnlockRequest
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt as StringOrNumber
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.time.Clock
import javax.inject.Inject
import javax.inject.Singleton

/** The lock settings of this user and phone, for Réglages > Verrouillage and the lock screen. */
data class LockSettings(
    val hasPin: Boolean = false,
    val autoLockMinutes: Int = 0,
    val pinLength: Int? = null,
    val biometric: Boolean = false,
) {
    /** The app locks itself only with a PIN to open it again and a delay set. */
    val enabled: Boolean get() = hasPin && autoLockMinutes > 0
}

enum class UnlockResult { Unlocked, WrongPin, SignedOut, Network, Failed }

/** Why a PIN change failed, sorted for the screen. */
enum class PinError { Format, CurrentWrong, Network, Failed }

class PinException(val error: PinError) : Exception(error.name)

/**
 * The app's own screen lock. The server lock (`auth.lock`) is for browser sessions: with a device token it
 * answers `400 device_session`, so the app locks itself after `autoLockMinutes` in the background, and checks
 * the PIN with `auth.unlock` (specs/api/auth.md#authunlock): the 5th wrong PIN in 15 minutes signs the device
 * out on the server, and here. Without a PIN nothing locks (the web clears the delay when the PIN goes).
 */
@Singleton
class AppLock @Inject constructor(
    private val prefs: LockPrefs,
    private val sessions: SessionRepository,
    private val api: AuthApi,
    private val clock: Clock,
) {
    private val _locked = MutableStateFlow(prefs.locked && sessions.session != null)
    val locked: StateFlow<Boolean> = _locked.asStateFlow()

    private val _settings = MutableStateFlow(read())
    val settings: StateFlow<LockSettings> = _settings.asStateFlow()

    private fun read() = LockSettings(prefs.hasPin, prefs.autoLockMinutes, prefs.pinLength, prefs.biometric)

    private fun publish() {
        _settings.value = read()
    }

    private fun setLocked(value: Boolean) {
        prefs.locked = value
        _locked.value = value
    }

    /** The app went to the background (all its screens stopped). */
    fun onBackground() {
        if (sessions.session != null) prefs.backgroundAt = clock.millis()
    }

    /** The app came back (or started): locks when it stayed away at least `autoLockMinutes`. */
    fun onForeground() {
        val away = prefs.backgroundAt
        prefs.backgroundAt = null
        if (sessions.session == null) {
            if (_locked.value) setLocked(false)
            return
        }
        if (prefs.locked) {
            _locked.value = true
            return
        }
        val s = _settings.value
        if (s.enabled && away != null && clock.millis() - away >= s.autoLockMinutes * 60_000L) setLocked(true)
    }

    /** Reads `hasLockPin` and `autoLockMinutes` from the server; offline, the last values stay. */
    suspend fun sync() {
        if (sessions.session == null) return
        val me = runCatching { api.authMe().bodyOrThrow().user }.onFailure { if (it is CancellationException) throw it }.getOrNull()
        val minutes = runCatching { api.authGetPreferences().bodyOrThrow().autoLockMinutes }
            .onFailure { if (it is CancellationException) throw it }
        if (me != null) {
            if (prefs.hasPin && !me.hasLockPin) prefs.pinLength = null
            prefs.hasPin = me.hasLockPin
            // A PIN removed elsewhere: nothing could open the lock any more.
            if (!me.hasLockPin && _locked.value) setLocked(false)
        }
        minutes.onSuccess { prefs.autoLockMinutes = parseMinutes(it) }
        publish()
    }

    suspend fun unlock(pin: String): UnlockResult {
        val result = try {
            api.authUnlock(AuthUnlockRequest(pin)).bodyOrThrow()
            prefs.pinLength = pin.length
            UnlockResult.Unlocked
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            when {
                e.status == 401 && e.payload?.signedOut == true -> UnlockResult.SignedOut
                e.status == 401 && e.payload?.code == "invalid_token" -> UnlockResult.SignedOut
                e.status == 401 -> UnlockResult.WrongPin
                // "No lock PIN set": removed on the web meanwhile, nothing to check against.
                e.status == 400 && e.payload?.error?.contains("No lock PIN", ignoreCase = true) == true -> {
                    prefs.hasPin = false
                    prefs.pinLength = null
                    UnlockResult.Unlocked
                }
                else -> UnlockResult.Failed
            }
        } catch (e: IOException) {
            UnlockResult.Network
        } catch (e: kotlinx.serialization.SerializationException) {
            UnlockResult.Failed
        }
        when (result) {
            UnlockResult.Unlocked -> {
                setLocked(false)
                publish()
            }
            UnlockResult.SignedOut -> signedOut()
            else -> Unit
        }
        return result
    }

    /** The biometric prompt succeeded: a local convenience, the PIN stays the way in. */
    fun unlockWithBiometric() {
        if (prefs.biometric && prefs.hasPin) setLocked(false)
    }

    /** "Se déconnecter" on the lock screen, or the PIN failures: the caller revokes the token first if it can. */
    fun signedOut() {
        prefs.clear()
        _locked.value = false
        publish()
        if (sessions.session != null) sessions.signOut()
    }

    /** At sign-out: the next user starts with no lock settings of this one. */
    fun reset() {
        prefs.clear()
        _locked.value = false
        publish()
    }

    /** Sets or changes the PIN (`auth.setLockPin`); [current] is needed when one exists. */
    suspend fun setPin(pin: String, current: String?) {
        if (!PIN.matches(pin)) throw PinException(PinError.Format)
        call { api.authSetLockPin(AuthSetLockPinRequest(pin = pin, currentPin = current)).bodyOrThrow() }
        prefs.hasPin = true
        prefs.pinLength = pin.length
        publish()
    }

    /** Removes the PIN (`auth.removeLockPin`), and the auto-lock with it, as the web does. */
    suspend fun removePin(current: String) {
        call { api.authRemoveLockPin(AuthRemoveLockPinRequest(currentPin = current)).bodyOrThrow() }
        prefs.hasPin = false
        prefs.pinLength = null
        prefs.biometric = false
        if (prefs.autoLockMinutes != 0) runCatching { saveMinutes(0) }.onFailure { if (it is CancellationException) throw it }
        publish()
    }

    /** `autoLockMinutes`: 0 (never), 1, 5, 15 or 30, saved on the server (shared with the web). */
    suspend fun setAutoLock(minutes: Int) {
        require(minutes in AUTO_LOCK_CHOICES)
        call { saveMinutes(minutes) }
        publish()
    }

    fun setBiometric(on: Boolean) {
        prefs.biometric = on && prefs.hasPin
        publish()
    }

    private suspend fun saveMinutes(minutes: Int) {
        // Stored as a string by the server, sent as the web sends it.
        api.authPatchPreferences(mapOf("autoLockMinutes" to JsonPrimitive(minutes.toString()))).bodyOrThrow()
        prefs.autoLockMinutes = minutes
    }

    private suspend fun call(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw PinException(
                when (e.status) {
                    400 -> PinError.Format
                    403 -> PinError.CurrentWrong
                    else -> PinError.Failed
                },
            )
        } catch (e: IOException) {
            throw PinException(PinError.Network)
        }
    }

    companion object {
        val AUTO_LOCK_CHOICES = listOf(0, 1, 5, 15, 30)
        val PIN = Regex("^\\d{4,6}$")

        internal fun parseMinutes(value: StringOrNumber?): Int {
            val n = when (value) {
                is StringOrNumber.StringValue -> value.value.trim().toIntOrNull()
                is StringOrNumber.BigDecimalValue -> value.value.toInt()
                null -> null
            }
            return n?.takeIf { it in AUTO_LOCK_CHOICES } ?: 0
        }
    }
}
