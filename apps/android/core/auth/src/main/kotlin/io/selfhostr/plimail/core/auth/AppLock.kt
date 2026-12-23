package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthRemoveLockPinRequest
import io.selfhostr.plimail.api.models.AuthSetLockPinRequest
import io.selfhostr.plimail.api.models.AuthUnlockRequest
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt as StringOrNumber
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.time.Clock
import javax.crypto.Cipher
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

/** What the lock screen's biometric prompt asks for. */
sealed interface BiometricRequest {
    /** `BIOMETRIC_STRONG`, bound to the Keystore key through this cipher (the prompt's CryptoObject). */
    class Strong(val cipher: Cipher) : BiometricRequest

    /** `BIOMETRIC_WEAK | DEVICE_CREDENTIAL`, with no key: the phone has no strong biometric. */
    data object Weak : BiometricRequest
}

/** Why a PIN change failed, sorted for the screen. */
enum class PinError { Format, CurrentWrong, Network, Failed }

class PinException(val error: PinError) : Exception(error.name)

/**
 * The app's own screen lock. The server lock (`auth.lock`) is for browser sessions: with a device token it
 * answers `403 device_session`, so the app locks itself after `autoLockMinutes` in the background, and checks
 * the PIN with `auth.unlock` (specs/api/auth.md#authunlock): the 5th wrong PIN in 15 minutes signs the device
 * out on the server, and here. Without a PIN nothing locks (the web clears the delay when the PIN goes).
 */
@Singleton
class AppLock @Inject constructor(
    private val prefs: LockPrefs,
    private val sessions: SessionRepository,
    private val api: AuthApi,
    private val clock: Clock,
    private val uptime: Uptime = Uptime { 0L },
    private val biometricKeys: BiometricKeys = InMemoryBiometricKeys(),
) {
    /** False until the first [onForeground] of this process. */
    private var started = false

    private val _locked = MutableStateFlow(prefs.locked && sessions.session != null)
    val locked: StateFlow<Boolean> = _locked.asStateFlow()

    private val _settings = MutableStateFlow(read())
    val settings: StateFlow<LockSettings> = _settings.asStateFlow()

    /** Who shows a secret now ([setSecret]). */
    private val secrets = MutableStateFlow(emptySet<Any>())

    /**
     * The window hides its content from screenshots and the recents thumbnail (FLAG_SECURE) whenever a PIN is
     * set, and always while the lock screen shows: the thumbnail is taken on leaving, before the lock engages.
     */
    val secure: Flow<Boolean> = combine(settings, locked, secrets) { s, l, n -> s.hasPin || l || n.isNotEmpty() }.distinctUntilChanged()

    fun secureNow(): Boolean = _settings.value.hasPin || _locked.value || secrets.value.isNotEmpty()

    /** [owner] shows a secret (a sign-in code, a password being typed), or no longer: hidden the same way, PIN or not. */
    fun setSecret(owner: Any, shown: Boolean) = secrets.update { if (shown) it + owner else it - owner }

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
        if (sessions.session != null) {
            prefs.backgroundAt = clock.millis()
            prefs.backgroundUptime = uptime.millis()
        }
    }

    /** The app came back (or started): locks when it stayed away at least `autoLockMinutes`. */
    fun onForeground() {
        // The session is stored but unreadable for now: the lock and the time away wait for it, untouched.
        if (sessions.state.value is AuthState.Unavailable) return
        val away = prefs.backgroundAt
        val awayUptime = prefs.backgroundUptime
        prefs.backgroundAt = null
        prefs.backgroundUptime = null
        val coldStart = !started
        started = true
        if (sessions.session == null) {
            if (_locked.value) setLocked(false)
            return
        }
        if (prefs.locked) {
            _locked.value = true
            return
        }
        val s = _settings.value
        if (!s.enabled) return
        val limit = s.autoLockMinutes * 60_000L
        val lock = if (away == null) {
            // Gone without a trace (the process died in the foreground): the time away is unknown.
            coldStart
        } else {
            val wall = clock.millis() - away
            // The wall clock can be set back by hand; the time since boot cannot, and a reboot restarts it.
            val sinceBoot = awayUptime?.let { uptime.millis() - it }
            wall < 0 || wall >= limit || (sinceBoot != null && (sinceBoot < 0 || sinceBoot >= limit))
        }
        if (lock) setLocked(true)
    }

    /**
     * Reads `hasLockPin`, `lockPinLength` and `autoLockMinutes` from the server; offline, the last values stay.
     * The length lets the lock screen send the PIN at its last digit, with no button, as on iOS and the web.
     */
    suspend fun sync() {
        if (sessions.session == null) return
        val me = runCatching { api.authMe().bodyOrThrow().user }.onFailure { if (it is CancellationException) throw it }.getOrNull()
        val minutes = runCatching { api.authGetPreferences().bodyOrThrow().autoLockMinutes }
            .onFailure { if (it is CancellationException) throw it }
        if (me != null) {
            if (prefs.hasPin && !me.hasLockPin) prefs.pinLength = null
            prefs.hasPin = me.hasLockPin
            me.lockPinLength?.takeIf { me.hasLockPin && it in PIN_MIN..PIN_MAX }?.let { prefs.pinLength = it }
            // A PIN removed elsewhere: nothing could open the lock any more.
            if (!me.hasLockPin) {
                if (prefs.biometric) disableBiometric()
                if (_locked.value) setLocked(false)
            }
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

    /**
     * What the biometric prompt asks for, or null when the biometric unlock is off, or when its strong key is
     * gone (a fingerprint or face enrolled since): then it turns itself off, the PIN opens the app.
     */
    fun biometricRequest(): BiometricRequest? {
        if (!prefs.biometric || !prefs.hasPin) return null
        if (prefs.biometricWeak) return BiometricRequest.Weak
        val cipher = biometricKeys.cipher()
        if (cipher == null) {
            disableBiometric()
            publish()
            return null
        }
        return BiometricRequest.Strong(cipher)
    }

    /**
     * The biometric prompt succeeded: the strong kind unlocks only when the Keystore key accepts [cipher], the
     * weak kind (no key, [cipher] null) on the prompt's word.
     */
    fun unlockWithBiometric(cipher: Cipher?): Boolean {
        if (!prefs.biometric || !prefs.hasPin || !_locked.value) return false
        if (!prefs.biometricWeak && !biometricKeys.verify(cipher)) return false
        setLocked(false)
        return true
    }

    private fun disableBiometric() {
        prefs.biometric = false
        prefs.biometricWeak = false
        biometricKeys.delete()
    }

    /** "Se déconnecter" on the lock screen, or the PIN failures: the caller revokes the token first if it can. */
    fun signedOut() {
        biometricKeys.delete()
        prefs.clear()
        _locked.value = false
        publish()
        if (sessions.session != null) sessions.signOut()
    }

    /** At sign-out: the next user starts with no lock settings of this one. */
    fun reset() {
        biometricKeys.delete()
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
        disableBiometric()
        if (prefs.autoLockMinutes != 0) runCatching { saveMinutes(0) }.onFailure { if (it is CancellationException) throw it }
        publish()
    }

    /** `autoLockMinutes`: 0 (never) or one of [AUTO_LOCK_CHOICES], saved on the server (shared with the web). */
    suspend fun setAutoLock(minutes: Int) {
        require(minutes in AUTO_LOCK_CHOICES)
        call { saveMinutes(minutes) }
        publish()
    }

    /**
     * On with a [level] of [BiometricLevel.Strong] makes the Keystore key (it stays off if the key cannot be
     * made); [BiometricLevel.Weak] needs no key; off, or [BiometricLevel.None], destroys it.
     */
    fun setBiometric(on: Boolean, level: BiometricLevel = BiometricLevel.Strong) {
        disableBiometric()
        if (on && prefs.hasPin) {
            when (level) {
                BiometricLevel.Strong -> if (biometricKeys.create()) prefs.biometric = true
                BiometricLevel.Weak -> {
                    prefs.biometric = true
                    prefs.biometricWeak = true
                }
                BiometricLevel.None -> Unit
            }
        }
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
        /** The delays the server keeps (`AUTO_LOCK_MINUTES` of apps/api), as iOS offers them. */
        val AUTO_LOCK_CHOICES = listOf(0, 1, 5, 15, 20, 30, 60)
        val PIN = Regex("^\\d{4,6}$")
        const val PIN_MIN = 4
        const val PIN_MAX = 6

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
