package io.selfhostr.plimail.feature.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.QrLoginRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.DeviceName
import io.selfhostr.plimail.core.auth.QrApproval
import io.selfhostr.plimail.core.auth.QrClaim
import io.selfhostr.plimail.core.auth.QrError
import io.selfhostr.plimail.core.auth.QrException
import io.selfhostr.plimail.core.auth.QrPairing
import io.selfhostr.plimail.core.auth.QrPayload
import io.selfhostr.plimail.core.auth.SessionRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import javax.inject.Inject

/** Where the QR screen stands: the camera, then flow A (pair this phone) or flow B (approve a browser). */
sealed interface QrStep {
    data object Scanning : QrStep

    /** A: the origin of the QR, shown before anything is sent (specs/api/auth.md#threat-model). */
    data class PairConfirm(val server: String) : QrStep

    /** A: claimed, the computer must confirm this phone. */
    data class PairWaiting(val server: String, val deviceName: String) : QrStep

    /** A: the device token is stored; the app leaves the sign-in. */
    data object PairDone : QrStep

    /** B: the scan call is running. */
    data object Loading : QrStep
    data class Approve(val id: String, val info: ApprovalInfo) : QrStep
    data object Approved : QrStep
    data object Refused : QrStep
    data class Failed(val error: QrError) : QrStep
}

/** What a scanned code is not, shown over the camera while it keeps scanning. */
enum class ScanError {
    /** Not a Plimail sign-in code. */
    NotPlimail,

    /** A browser sign-in code (B) on a phone that is not signed in. */
    NeedsSignIn,

    /** A pairing code (A) on a phone already signed in. */
    AlreadySignedIn,
}

/** The approval screen of flow B (the mobile mockup Approve), from `QrRequester`. */
data class ApprovalInfo(
    val browser: String?,
    val os: String?,
    val ip: String?,
    val city: String?,
    val country: String?,
    /** As reported by the requesting device: never shown as verified. */
    val userAgent: String?,
    val sameNetwork: Boolean,
    val account: String,
    val requestedAt: Instant?,
    val pinRequired: Boolean,
)

data class QrUiState(
    val step: QrStep = QrStep.Scanning,
    val scanError: ScanError? = null,
    val pin: String = "",
    /** [QrError.PinRequired] or [QrError.WrongPin], under the PIN field. */
    val pinError: QrError? = null,
    val busy: Boolean = false,
    val torch: Boolean = false,
    /** "Ce n'était pas moi": the request is refused, the app now opens Sessions et appareils (once). */
    val openSessions: Boolean = false,
    /** Signed in, the scan approves a browser (B); signed out, it pairs this phone (A). Sets the hint under the camera. */
    val signedIn: Boolean = false,
)

@HiltViewModel
class QrViewModel @Inject constructor(
    private val pairing: QrPairing,
    private val approval: QrApproval,
    private val sessions: SessionRepository,
    private val deviceName: DeviceName,
    private val lock: AppLock,
) : ViewModel() {
    private val _state = MutableStateFlow(QrUiState(signedIn = sessions.state.value is AuthState.SignedIn))
    val state: StateFlow<QrUiState> = _state.asStateFlow()

    private var pendingPair: QrPayload.Pair? = null
    private var pairOrigin: String = ""
    private var claim: QrClaim? = null
    private var job: Job? = null

    /** A code read by the camera. Ignored unless the camera step is shown (frames keep coming). */
    fun onScanned(text: String) {
        if (_state.value.step != QrStep.Scanning) return
        val payload = QrPayload.parse(text)
        val signedIn = sessions.state.value as? AuthState.SignedIn
        when {
            payload == null -> _state.update { it.copy(scanError = ScanError.NotPlimail) }
            payload is QrPayload.Pair && signedIn != null -> _state.update { it.copy(scanError = ScanError.AlreadySignedIn) }
            payload is QrPayload.Login && signedIn == null -> _state.update { it.copy(scanError = ScanError.NeedsSignIn) }
            payload is QrPayload.Pair -> {
                pendingPair = payload
                pairOrigin = payload.origin
                _state.update { it.copy(step = QrStep.PairConfirm(payload.origin), scanError = null, torch = false) }
            }
            payload is QrPayload.Login -> scan(payload, signedIn!!.session.username)
        }
    }

    fun toggleTorch() = _state.update { it.copy(torch = !it.torch) }

    /** Back to the camera, from a confirmation, a result or an error. */
    fun scanAgain() {
        job?.cancel()
        pendingPair = null
        claim = null
        _state.value = QrUiState(signedIn = sessions.state.value is AuthState.SignedIn)
    }

    // ---- Flow A ---------------------------------------------------------------------------------------------

    fun confirmPair() {
        val payload = pendingPair ?: return
        if (_state.value.busy) return
        val name = deviceName.get()
        _state.update { it.copy(busy = true) }
        job = viewModelScope.launch {
            val claimed = try {
                pairing.claim(payload, name)
            } catch (e: QrException) {
                fail(e.error)
                return@launch
            }
            claim = claimed
            _state.update { it.copy(busy = false, step = QrStep.PairWaiting(payload.origin, name)) }
            waitForComputer(claimed)
        }
    }

    /** After a network error while waiting: the claim lives 120 s, the exchange can resume. */
    fun retry() {
        val claimed = claim
        val step = _state.value.step
        if (claimed == null || step !is QrStep.Failed || step.error != QrError.Unreachable) {
            scanAgain()
            return
        }
        _state.update { it.copy(step = QrStep.PairWaiting(pairOrigin, deviceName.get())) }
        job = viewModelScope.launch { waitForComputer(claimed) }
    }

    private suspend fun waitForComputer(claimed: QrClaim) {
        try {
            pairing.await(claimed)
        } catch (e: QrException) {
            fail(e.error)
            return
        }
        claim = null
        _state.update { it.copy(step = QrStep.PairDone) }
    }

    // ---- Flow B ---------------------------------------------------------------------------------------------

    private fun scan(payload: QrPayload.Login, account: String) {
        _state.update { it.copy(step = QrStep.Loading, scanError = null, torch = false) }
        job = viewModelScope.launch {
            val request = try {
                approval.scan(payload)
            } catch (e: QrException) {
                fail(e.error)
                return@launch
            }
            _state.update { it.copy(step = QrStep.Approve(request.id, request.toInfo(account))) }
        }
    }

    /** The lock PIN of [AppLock] (Réglages > Verrouillage): its length when known, 12 digits at most. */
    fun onPin(value: String) = _state.update {
        it.copy(pin = value.filter(Char::isDigit).take(lock.settings.value.pinLength ?: 12), pinError = null)
    }

    fun approve() {
        val s = _state.value
        val step = s.step as? QrStep.Approve ?: return
        if (s.busy) return
        if (step.info.pinRequired && s.pin.isEmpty()) {
            _state.update { it.copy(pinError = QrError.PinRequired) }
            return
        }
        _state.update { it.copy(busy = true, pinError = null) }
        job = viewModelScope.launch {
            try {
                approval.approve(step.id, s.pin.takeIf { step.info.pinRequired })
            } catch (e: QrException) {
                when (e.error) {
                    QrError.PinRequired, QrError.WrongPin -> _state.update { it.copy(busy = false, pin = "", pinError = e.error) }
                    else -> fail(e.error)
                }
                return@launch
            }
            _state.update { it.copy(busy = false, pin = "", step = QrStep.Approved) }
        }
    }

    /** "Ce n'était pas moi": refuse, then show the sessions and devices so the user can end what they do not know. */
    fun notMe() = deny(openSessions = true)

    /** The route opened Sessions et appareils after [notMe]. */
    fun sessionsOpened() = _state.update { it.copy(openSessions = false) }

    fun deny(openSessions: Boolean = false) {
        val s = _state.value
        val step = s.step as? QrStep.Approve ?: return
        if (s.busy) return
        _state.update { it.copy(busy = true) }
        job = viewModelScope.launch {
            try {
                approval.deny(step.id)
            } catch (e: QrException) {
                // Already decided or gone: nothing will be signed in either way.
                if (e.error != QrError.Expired && e.error != QrError.AlreadyDecided) {
                    fail(e.error)
                    return@launch
                }
            }
            _state.update { it.copy(busy = false, pin = "", step = QrStep.Refused, openSessions = openSessions) }
        }
    }

    private fun fail(error: QrError) = _state.update { it.copy(busy = false, pin = "", pinError = null, step = QrStep.Failed(error)) }

    private fun QrLoginRequest.toInfo(account: String) = ApprovalInfo(
        browser = requester.browser,
        os = requester.os,
        ip = requester.ip,
        city = requester.location?.city,
        country = requester.location?.country,
        userAgent = requester.userAgent,
        sameNetwork = requester.sameNetwork,
        account = account,
        requestedAt = runCatching { Instant.parse(createdAt) }.getOrNull(),
        // The server says whether the account has a lock PIN; the app's own lock (AppLock) may know it first.
        // The PIN is checked by `auth.qrLoginApprove` on the same `unlock:<userId>` budget as the lock screen.
        pinRequired = pinRequired || lock.settings.value.hasPin,
    )
}
