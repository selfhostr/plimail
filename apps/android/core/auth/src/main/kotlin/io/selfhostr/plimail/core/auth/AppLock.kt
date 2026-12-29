package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthRemoveLockPinRequest
import io.selfhostr.plimail.api.models.AuthSetLockPinRequest
import io.selfhostr.plimail.api.models.AuthUnlockRequest
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt as StringOrNumber
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.NoServerException
import io.selfhostr.plimail.core.network.RedirectRefusedException
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.isInvalidToken
import io.selfhostr.plimail.core.network.meansNoServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import java.time.Clock
import javax.crypto.Cipher
import javax.inject.Inject
import javax.inject.Singleton
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

/** The lock settings of this user and phone, for Réglages > Verrouillage and the lock screen. */
data class LockSettings(
    val hasPin: Boolean = false,
    val autoLockMinutes: Int = 0,
    val pinLength: Int? = null,
    val biometric: Boolean = false,
    /** The fingerprint or face comes back with the next PIN ([LockPrefs.biometricWaits]). */
    val biometricWaits: Boolean = false,
) {
    /** The app locks itself only with a PIN to open it again and a delay set. */
    val enabled: Boolean get() = hasPin && autoLockMinutes > 0
}

sealed interface UnlockResult {
    data object Unlocked : UnlockResult

    /** Refused by the server: [triesLeft] more at least before the sign-out, by its count or the phone's, the lower. */
    data class WrongPin(val triesLeft: Int) : UnlockResult

    /** Refused by the phone, our server not answering: [triesLeft] more before it signs out and erases. */
    data class WrongPinOffline(val triesLeft: Int) : UnlockResult
    data object SignedOut : UnlockResult

    /** Our server does not answer and this phone cannot check the PIN: no verifier yet, or its key is lost. */
    data object Network : UnlockResult
    data object Failed : UnlockResult
}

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
 *
 * When our server does not answer, the phone checks the PIN itself ([PinVault], specs/mobile-offline.md), and
 * its fifth wrong one takes the same way out. An answer of the server, even late, always wins.
 */
@Singleton
class AppLock @Inject constructor(
    private val prefs: LockPrefs,
    private val sessions: SessionRepository,
    private val api: AuthApi,
    private val clock: Clock,
    private val uptime: Uptime = Uptime { 0L },
    private val biometricKeys: BiometricKeys = InMemoryBiometricKeys(),
    private val pins: PinVault = PinVault.inMemory(),
    private val moves: KeptMoves = KeptMoves(),
) {
    /** Hashes and tries outlive the screen that asked for them, and stay off the main thread. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val oneTry = Mutex()

    @Volatile
    private var trying = false

    /** The server's answer to a try the phone decided on its own. */
    private var late: Job? = null

    @Volatile
    private var timesAway = 0

    /** [leave] is running in this process. */
    @Volatile
    private var leaving = false

    /** How long the server has to answer before the phone checks the PIN itself. */
    internal var serverMillis = 2_000L

    /** The same when only the server can tell. */
    internal var serverAloneMillis = 10_000L

    private val _refusedLate = MutableStateFlow(false)

    /** The lock came back: the server refused, late, the PIN the phone had accepted (changed on the web). */
    val refusedLate: StateFlow<Boolean> = _refusedLate.asStateFlow()

    /**
     * Which `lockPinVersion` goes with the verifier. An answer of `auth.me` counts only when it was asked after the last
     * PIN the server accepted ([accepts]): asked before, it may tell of another PIN than the verifier's.
     */
    private inner class Versions {
        private var accepts = 0

        /** The last PIN accepted whose verifier is in place, and the one whose version is known. */
        private var kept = 0
        private var learned = 0
        private var last: String? = null
        private var sure = true

        @Synchronized
        fun now(): Int = accepts

        /** The server accepted a PIN; [changed]: a new one, the version seen before is not its own. */
        @Synchronized
        fun accepted(changed: Boolean): Int {
            if (changed) last = null
            return ++accepts
        }

        /** For a new verifier, until the answer asked after it: what was seen before, wrong at worst (it then goes). */
        @Synchronized
        fun lastSeen(): String? = last

        /** The verifier of [accept] is written, or could not be ([ok] false). True: its version is still to be asked. */
        @Synchronized
        fun kept(accept: Int, device: String, ok: Boolean): Boolean {
            if (accept != accepts) return false
            kept = accept
            sure = ok
            if (!ok) learned = accept
            if (learned != accept) return true
            last?.let { if (ok) pins.bind(device, it) else pins.match(device, it, sure = false) }
            return false
        }

        /** `auth.me`, asked when [now] was [asked], says [version]; null: no answer, or an older server. */
        @Synchronized
        fun seen(asked: Int, device: String, version: String?, since: Int) {
            if (asked != accepts || moved(device, since)) return
            if (version == null) {
                // Not learned by a much later answer: that one is compared.
                if (kept == accepts) learned = accepts
                return
            }
            last = version
            val first = learned != accepts
            learned = accepts
            // The verifier is being made: [kept] does the rest.
            if (kept != accepts) return
            if (first) pins.bind(device, version) else pins.match(device, version, sure)
        }

        @Synchronized
        fun reset() {
            accepts++
            kept = accepts
            learned = accepts
            last = null
            sure = true
        }
    }

    private val versions = Versions()

    /** False until the first [onForeground] of this process. */
    private var started = false

    /**
     * The app came back before the server ever said whether there is a PIN (the first [sync] after the sign-in failed):
     * whether that time away was too long, for the delay it will give.
     */
    private var unsure: ((minutes: Int) -> Boolean)? = null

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

    private fun read() = LockSettings(prefs.hasPin, prefs.autoLockMinutes, prefs.pinLength, prefs.biometric, prefs.biometricWaits)

    private fun publish() {
        _settings.value = read()
    }

    private fun setLocked(value: Boolean) {
        prefs.locked = value
        _locked.value = value
    }

    /** The app went to the background (all its screens stopped). */
    fun onBackground() {
        timesAway++
        if (sessions.session != null) {
            prefs.backgroundAt = clock.millis()
            prefs.backgroundUptime = uptime.millis()
        }
    }

    /**
     * What a process killed on the way left undone, at every start before anything shows: a sign-out the user
     * asked for, and the fifth try, noted and never answered, which stays a wrong one.
     */
    fun finishInterrupted() {
        val device = sessions.session?.deviceId
        val asked = prefs.signingOut && !leaving
        if (asked) moves.clear()
        if (asked || (device != null && !trying && pins.spent(device))) signedOut()
    }

    /** The app came back (or started): locks when it stayed away at least `autoLockMinutes`. */
    fun onForeground() {
        finishInterrupted()
        // The session is stored but unreadable for now: the lock and the time away wait for it, untouched.
        if (sessions.state.value is AuthState.Unavailable) return
        val away = prefs.backgroundAt
        val awayUptime = prefs.backgroundUptime
        prefs.backgroundAt = null
        prefs.backgroundUptime = null
        val coldStart = !started
        started = true
        if (sessions.session == null) {
            unsure = null
            if (_locked.value) setLocked(false)
            return
        }
        if (prefs.locked) {
            _locked.value = true
            return
        }
        val wall = away?.let { clock.millis() - it }
        // The wall clock can be set back by hand; the time since boot cannot, and a reboot restarts it.
        val sinceBoot = awayUptime?.let { uptime.millis() - it }
        val tooLong = { minutes: Int ->
            val limit = minutes * 60_000L
            // Gone without a trace (the process died in the foreground): the time away is unknown.
            if (wall == null) coldStart else wall < 0 || wall >= limit || (sinceBoot != null && (sinceBoot < 0 || sinceBoot >= limit))
        }
        val s = _settings.value
        if (s.enabled) {
            if (tooLong(s.autoLockMinutes)) setLocked(true)
        } else if (!prefs.known) {
            val before = unsure
            unsure = { before?.invoke(it) == true || tooLong(it) }
        }
    }

    /**
     * Reads `hasLockPin`, `lockPinLength` and `autoLockMinutes` from the server; offline, the last values stay.
     * The length lets the lock screen send the PIN at its last digit, with no button, as on iOS and the web.
     */
    suspend fun sync() {
        val device = sessions.session?.deviceId ?: return
        val since = pins.generation
        val asked = versions.now()
        val me = runCatching { api.authMe().bodyOrThrow().user }.onFailure { if (it is CancellationException) throw it }.getOrNull()
        // Not our server (the login page of a Wi-Fi), or no network: the last values stay.
        if (me == null) return
        // Asked before the PIN was set here, or for a session that ended: it would undo the lock, or give it to another.
        if (moved(device, since)) return
        // Another version: the PIN changed elsewhere, the old one must not open the phone without the server.
        if (me.hasLockPin && me.lockPinVersion != null) withContext(Dispatchers.Default) { versions.seen(asked, device, me.lockPinVersion, since) }
        val minutes = runCatching { api.authGetPreferences().bodyOrThrow().autoLockMinutes }
            .onFailure { if (it is CancellationException) throw it }
        if (moved(device, since)) return
        val known = me.lockPinLength?.takeIf { me.hasLockPin && it in PIN_MIN..PIN_MAX }
        if (prefs.hasPin && !me.hasLockPin) prefs.pinLength = null
        prefs.hasPin = me.hasLockPin
        if (known != null) {
            prefs.pinLength = known
            // Another length says the same, from a server that does not give the version.
            withContext(Dispatchers.Default) { pins.forgetUnlessLength(device, known) }
        }
        // A PIN removed elsewhere: nothing could open the lock any more.
        if (!me.hasLockPin) {
            pins.clear()
            if (prefs.biometric || prefs.biometricWaits) disableBiometric()
            if (_locked.value) setLocked(false)
        }
        minutes.onSuccess { prefs.autoLockMinutes = parseMinutes(it) }
        publish()
        if (minutes.isSuccess) {
            prefs.known = true
            val s = _settings.value
            if (s.enabled && unsure?.invoke(s.autoLockMinutes) == true) setLocked(true)
            unsure = null
        }
    }

    /**
     * Checks [pin] with the server, or on the phone when our server does not answer in time ([PinVault]). The try
     * is written to the disk before anyone sees it. It ends even when the caller goes away: a try left half done
     * would count as a wrong one.
     */
    suspend fun unlock(pin: String): UnlockResult = scope.async {
        oneTry.withLock {
            trying = true
            try {
                attempt(pin)
            } finally {
                trying = false
            }
        }
    }.await()

    /**
     * Before any try here: how many are left when some were used already (the app killed since), one at least, or 0 with
     * the full number. By the phone's count: the server's is only known by its answer to a wrong one.
     */
    fun triesLeft(): Int {
        val used = sessions.session?.deviceId?.let(pins::tries) ?: 0
        return if (used == 0) 0 else (PinVault.MAX_TRIES - used).coerceAtLeast(1)
    }

    /** What the server said of a PIN. */
    private sealed interface Answer {
        data object Right : Answer
        data class Wrong(val triesLeft: Int?) : Answer
        data object SignedOut : Answer

        /** No PIN on the account any more: nothing to check against. */
        data object NoPin : Answer

        /** The API answered without looking at the PIN (too many requests). */
        data object Undecided : Answer

        /** Nobody, or somebody else: no network, a time-out, a 5xx, the login page of a Wi-Fi. */
        data object None : Answer
    }

    private suspend fun ask(pin: String): Answer = try {
        val response = api.authUnlock(AuthUnlockRequest(pin))
        if (response.isSuccessful) {
            if (response.body()?.ok == true) Answer.Right else Answer.None
        } else {
            val said = runCatching { response.bodyOrThrow() }.exceptionOrNull() as? ApiException
            sorted(response.code(), said?.payload)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // No network, a wrong certificate, a 200 that is not the API's JSON.
        Answer.None
    }

    /** Only the API's own words count: what else answers on the way must neither refuse a PIN nor sign out. */
    private fun sorted(status: Int, said: ErrorPayload?): Answer = when {
        said == null || said.error.isBlank() || status >= 500 -> Answer.None
        status == 401 && said.signedOut == true -> Answer.SignedOut
        // The session, not the PIN: it ended already, unless its token was being renewed (SessionRepository).
        status == 401 && said.isInvalidToken -> if (sessions.session == null) Answer.SignedOut else Answer.None
        status == 401 && (said.attemptsLeft != null || said.error == "Incorrect PIN") -> Answer.Wrong(said.attemptsLeft)
        status == 400 && said.error.contains("No lock PIN", ignoreCase = true) -> Answer.NoPin
        // The refusals `auth.unlock` has. Another (a 404) comes from what stands in the place of our server.
        status == 400 || status == 403 || status == 429 -> Answer.Undecided
        else -> Answer.None
    }

    private suspend fun attempt(pin: String): UnlockResult {
        val device = sessions.session?.deviceId ?: return UnlockResult.Failed
        late?.cancelAndJoin()
        late = null
        _refusedLate.value = false
        val since = pins.generation
        val away = timesAway
        val n = pins.begin(device) ?: return UnlockResult.Failed
        val call = scope.async { ask(pin) }
        // Without a verifier only the server can tell: it gets more time.
        val patience = if (pins.hasVerifier(device)) serverMillis else serverAloneMillis
        val answer = withTimeoutOrNull(patience) { call.await() } ?: Answer.None
        if (answer != Answer.None) return decided(answer, device, pin, n, since)

        val check = pins.check(device, pin)
        if (moved(device, since)) return overtaken()
        when (check) {
            PinCheck.Right -> {
                pins.accepted(device)
                rearmBiometric()
                setLocked(false)
                late = scope.launch { followUp(call, device, pin, opened = true, away) }
                return UnlockResult.Unlocked
            }
            PinCheck.Wrong -> {
                if (n < PinVault.MAX_TRIES) {
                    late = scope.launch { followUp(call, device, pin, opened = false, away) }
                    return UnlockResult.WrongPinOffline(PinVault.MAX_TRIES - n)
                }
                // The last one erases: the server, if it is only slow, may still say the PIN is right.
                val last = lastWord(call)
                if (last != Answer.None && last != Answer.Undecided) return decided(last, device, pin, n, since)
                // Or a strong biometric opened meanwhile, and cleared the count: it is the owner.
                if (moved(device, since) || !pins.spent(device)) return overtaken()
                signedOut()
                return UnlockResult.SignedOut
            }
            PinCheck.Unknown, PinCheck.NotWritten -> {
                val last = lastWord(call)
                if (last != Answer.None) return decided(last, device, pin, n, since)
                pins.uncount(device, n)
                return UnlockResult.Network
            }
        }
    }

    private suspend fun lastWord(call: Deferred<Answer>): Answer =
        withTimeoutOrNull(serverAloneMillis) { call.await() } ?: Answer.None.also { call.cancel() }

    /** Signed out, or the PIN changed, while the try was being checked: it says nothing of what is here now. */
    private fun moved(device: String, since: Int) = sessions.session?.deviceId != device || pins.generation != since

    private fun overtaken(): UnlockResult = if (sessions.session == null) UnlockResult.SignedOut else UnlockResult.Failed

    /** The server answered, in time or late: it decides. */
    private fun decided(answer: Answer, device: String, pin: String, n: Int, since: Int): UnlockResult = if (moved(device, since)) overtaken() else when (answer) {
        Answer.Right -> {
            pins.accepted(device)
            prefs.pinLength = pin.length
            rearmBiometric()
            setLocked(false)
            publish()
            keepVerifier(device, pin, since, versions.accepted(changed = false))
            UnlockResult.Unlocked
        }
        Answer.NoPin -> {
            // Removed on the web meanwhile.
            pins.clear()
            prefs.hasPin = false
            prefs.pinLength = null
            if (prefs.biometric || prefs.biometricWaits) disableBiometric()
            setLocked(false)
            publish()
            UnlockResult.Unlocked
        }
        is Answer.Wrong -> {
            // The server alone signs out for a try it refused; past the phone's fifth, a wrong one without it erases.
            pins.settled(device)
            scope.launch { pins.forgetIfOpens(device, pin) }
            UnlockResult.WrongPin(minOf(PinVault.MAX_TRIES - n, answer.triesLeft ?: PinVault.MAX_TRIES).coerceAtLeast(1))
        }
        Answer.SignedOut -> {
            signedOut()
            UnlockResult.SignedOut
        }
        Answer.Undecided, Answer.None -> {
            pins.uncount(device, n)
            UnlockResult.Failed
        }
    }

    private fun keepVerifier(device: String, pin: String, since: Int, accept: Int) {
        scope.launch {
            val ok = pins.keep(device, pin, since, versions::lastSeen)
            if (!versions.kept(accept, device, ok)) return@launch
            // At once, so that a change made elsewhere has no time to come between the PIN and its version.
            val me = try {
                withTimeoutOrNull(LATE_MS) { api.authMe().bodyOrThrow().user }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            versions.seen(accept, device, me?.lockPinVersion, since)
        }
    }

    /**
     * The answer that came after the phone had decided: the same, nothing to see; another, the server's wins. [away]: the
     * count of the times the user left, when the try began.
     */
    private suspend fun followUp(call: Deferred<Answer>, device: String, pin: String, opened: Boolean, away: Int) {
        val since = pins.generation
        val answer = try {
            withTimeoutOrNull(LATE_MS) { call.await() } ?: return
        } finally {
            // Given up, or another try took over.
            call.cancel()
        }
        if (moved(device, since)) return
        when (answer) {
            Answer.Right -> if (opened) {
                pins.accepted(device)
            } else if (away == timesAway) {
                // A PIN changed on the web. Not once the user left: nobody may be there any more.
                decided(answer, device, pin, 0, since)
            }
            is Answer.Wrong -> if (opened) {
                pins.refusedAfterAll(device)
                // It may have let in the fingers and faces of whoever typed it.
                if (prefs.biometric && !prefs.biometricWeak) awaitPin()
                setLocked(true)
                _refusedLate.value = true
            }
            Answer.SignedOut, Answer.NoPin -> decided(answer, device, pin, 0, since)
            Answer.Undecided, Answer.None -> Unit
        }
    }

    /**
     * What the biometric prompt asks for, or null when the biometric unlock is off, or when its strong key is
     * gone (a fingerprint or face enrolled since): then the PIN opens the app, and brings it back.
     */
    fun biometricRequest(): BiometricRequest? {
        if (!prefs.biometric || !prefs.hasPin) return null
        if (prefs.biometricWeak) return BiometricRequest.Weak
        val cipher = try {
            biometricKeys.cipher()
        } catch (_: Exception) {
            // The Keystore does not answer for now: the PIN this time, the fingerprint or face stays on.
            return null
        }
        if (cipher == null) {
            awaitPin()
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
        // The owner, by a key only an enrolled finger or face opens. The weak kind proves less: the count stays.
        if (!prefs.biometricWeak) sessions.session?.deviceId?.let(pins::accepted)
        setLocked(false)
        return true
    }

    /** No finger nor face opens the app before the PIN is accepted again. */
    private fun awaitPin() {
        disableBiometric()
        prefs.biometricWaits = true
        publish()
    }

    /** The PIN was accepted: the fingers and faces the phone knows now are the owner's. Whatever happens, the PIN opens. */
    private fun rearmBiometric() {
        if (!prefs.biometricWaits) return
        val made = runCatching { biometricKeys.create() }.getOrDefault(false)
        prefs.biometricWaits = false
        prefs.biometric = made
        publish()
    }

    private fun disableBiometric() {
        prefs.biometric = false
        prefs.biometricWeak = false
        prefs.biometricWaits = false
        biometricKeys.delete()
    }

    /** "Se déconnecter" on the lock screen, or the PIN failures: the caller revokes the token first if it can. */
    fun signedOut() {
        // The session first: killed between the two, the app starts signed out, never signed in without its lock.
        if (sessions.state.value !is AuthState.SignedOut) sessions.signOut()
        reset()
    }

    /**
     * A sign-out the user asked for: noted first, so that a kill on the way does not undo it, then [tell] (the
     * server, for a few seconds at most), [last], and everything here goes whatever happened.
     */
    suspend fun leave(limitMillis: Long = LEAVE_MS, last: () -> Unit = {}, tell: suspend () -> Unit) {
        leaving = true
        prefs.signingOut = true
        scope.async {
            try {
                withTimeoutOrNull(limitMillis) {
                    try {
                        tell()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Offline or already revoked: the token idles out on the server.
                    }
                }
                last()
            } finally {
                // Before the session: killed in between, the sign-out is finished at the next start. A session the server
                // refuses, or wrong PINs, leave them to the same person.
                moves.clear()
                signedOut()
                // And what was written in between.
                moves.clear()
                sessions.endedByUser()
            }
        }.await()
    }

    /** At sign-out: the next user starts with no lock settings of this one. */
    fun reset() {
        pins.clear()
        versions.reset()
        biometricKeys.delete()
        prefs.clear()
        leaving = false
        unsure = null
        _refusedLate.value = false
        _locked.value = false
        publish()
    }

    /** Sets or changes the PIN (`auth.setLockPin`); [current] is needed when one exists. */
    suspend fun setPin(pin: String, current: String?) {
        if (!PIN.matches(pin)) throw PinException(PinError.Format)
        val device = sessions.session?.deviceId
        val old = device?.let(pins::setAside)
        val since = pins.generation
        call(onUnchanged = { e ->
            if (old?.sealed != null) {
                // « Wrong current PIN », said of the one this phone knows: it changed elsewhere, or by this very call sent twice.
                val gone = current != null && (e as? ApiException)?.status == 403 && withContext(Dispatchers.Default) { pins.opens(device, old, current) }
                if (!gone) pins.putBack(device, old, since)
            }
        }) {
            api.authSetLockPin(AuthSetLockPinRequest(pin = pin, currentPin = current)).bodyOrThrow()
        }
        // The old PIN opens nothing from now on, even if the new one's verifier cannot be made.
        pins.clear()
        if (device == null || sessions.session?.deviceId != device) return
        keepVerifier(device, pin, pins.generation, versions.accepted(changed = true))
        prefs.hasPin = true
        prefs.pinLength = pin.length
        publish()
        // Whoever set it is here now.
        unsure = null
    }

    /** Removes the PIN (`auth.removeLockPin`), and the auto-lock with it, as the web does. */
    suspend fun removePin(current: String) {
        call { api.authRemoveLockPin(AuthRemoveLockPinRequest(currentPin = current)).bodyOrThrow() }
        pins.clear()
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

    /** [onUnchanged]: it failed, and the server cannot have acted on it. */
    private suspend fun call(onUnchanged: suspend (Exception) -> Unit = {}, block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!e.mayHaveBeenDone()) onUnchanged(e)
            // The login page of a Wi-Fi says nothing of the PIN either.
            if (e.meansNoServer()) throw PinException(PinError.Network)
            if (e !is ApiException) throw e
            throw PinException(
                when (e.status) {
                    400 -> PinError.Format
                    403 -> PinError.CurrentWrong
                    else -> PinError.Failed
                },
            )
        }
    }

    /** The answer was lost on the way, not the request: the server may have done it. */
    private fun Throwable.mayHaveBeenDone(): Boolean = when {
        // OkHttp tried again by itself, and only the last try never left.
        suppressed.any { it.mayHaveBeenDone() } -> true
        // The copy coroutines make of an exception when debugging, without what it had suppressed.
        cause?.javaClass == javaClass && cause?.mayHaveBeenDone() == true -> true
        else -> mayHaveBeenSent()
    }

    private fun Throwable.mayHaveBeenSent(): Boolean = when (this) {
        is ApiException -> status >= 500
        is UnknownHostException, is ConnectException, is NoRouteToHostException, is SSLHandshakeException,
        is SSLPeerUnverifiedException, is RedirectRefusedException, is NoServerException,
        -> false
        is IOException -> true
        else -> false
    }

    companion object {
        /** The delays the server keeps (`AUTO_LOCK_MINUTES` of apps/api), as iOS offers them. */
        val AUTO_LOCK_CHOICES = listOf(0, 1, 5, 15, 20, 30, 60)
        val PIN = Regex("^\\d{4,6}$")
        const val PIN_MIN = 4

        /** After it, an answer to a try is not waited for any more. */
        private const val LATE_MS = 60_000L
        private const val LEAVE_MS = 5_000L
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
