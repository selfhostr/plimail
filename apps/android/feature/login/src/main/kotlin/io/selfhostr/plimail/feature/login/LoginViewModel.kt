package io.selfhostr.plimail.feature.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.DeviceName
import io.selfhostr.plimail.core.auth.DeviceSignIn
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.auth.SignInException
import io.selfhostr.plimail.core.auth.SignInStep
import io.selfhostr.plimail.core.auth.TotpSetup
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.ui.SecretClipboard
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The step the sign-in screen shows. */
sealed interface LoginStep {
    /** The first screen: scan the QR code (it carries the server) or sign in with credentials. No server field. */
    data object Welcome : LoginStep

    /** Server, username and password; the server is only contacted when this form is sent. */
    data object Credentials : LoginStep
    data class Totp(val challenge: String, val recovery: Boolean = false) : LoginStep
    data class EmailCode(val challenge: String, val emailHint: String, val resent: Boolean = false) : LoginStep

    /**
     * The server asks for a second factor the user has not set up. [enrollmentToken] null: an older server, enrollment
     * is done on the web. Otherwise the app shows the [setup] (null while it loads) and asks for the first code.
     */
    data class Enrollment(val enrollmentToken: String?, val setup: TotpSetup? = null) : LoginStep

    /** The recovery codes of the new authenticator, shown once; the device signs in when they are noted. */
    data class RecoveryCodes(val codes: List<String>) : LoginStep
    data object Done : LoginStep
}

/** A field left empty or invalid, shown under it. */
enum class FieldError { Required, ServerUrl }

data class LoginUiState(
    val step: LoginStep = LoginStep.Welcome,
    val server: String = "",
    val username: String = "",
    val password: String = "",
    val code: String = "",
    val loading: Boolean = false,
    /** "Je les ai notés", ticked on the recovery codes step. */
    val codesNoted: Boolean = false,
    val error: SignInError? = null,
    /** The server ended the last session: the welcome says so. */
    val sessionEnded: Boolean = false,
    val serverError: FieldError? = null,
    val usernameError: FieldError? = null,
    val passwordError: FieldError? = null,
    val codeError: FieldError? = null,
)

@HiltViewModel
class LoginViewModel @Inject constructor(
    private val signIn: DeviceSignIn,
    private val deviceName: DeviceName,
    sessions: SessionRepository,
    private val appLock: AppLock,
    private val clipboard: SecretClipboard? = null,
) : ViewModel() {
    private val _state = MutableStateFlow(LoginUiState())
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    /** See [LoginUiState.sessionEnded]. */
    val sessionEnded: StateFlow<Boolean> = sessions.ended

    /**
     * The secret of the authenticator and the recovery codes stay out of screenshots and of the recents: the window is
     * hidden before their step is published, and shown again only after another has replaced it. The copied secret goes
     * with its step; the copied codes stay (they may not be pasted anywhere yet, and are shown only once).
     */
    private fun update(change: (LoginUiState) -> LoginUiState) {
        val before = _state.value
        val next = change(before)
        if (next.step.secret) appLock.setSecret(this, true)
        _state.value = next
        if (!next.step.secret) appLock.setSecret(this, false)
        if (before.step is LoginStep.Enrollment && next.step !is LoginStep.Enrollment) clipboard?.forget()
    }

    private val LoginStep.secret: Boolean get() = this is LoginStep.Enrollment || this is LoginStep.RecoveryCodes

    override fun onCleared() = appLock.setSecret(this, false)

    fun onServer(value: String) = update { it.copy(server = value, serverError = null, error = null) }
    fun onUsername(value: String) = update { it.copy(username = value, usernameError = null, error = null) }
    fun onPassword(value: String) = update { it.copy(password = value, passwordError = null, error = null) }
    fun onCode(value: String) = update { it.copy(code = value, codeError = null, error = null) }

    /** "Se connecter avec mes identifiants": the form with the server, nothing is sent yet. */
    fun useCredentials() = update { it.copy(step = LoginStep.Credentials, error = null) }

    /** Back to the welcome screen ("Retour"), keeping what was typed except the password. */
    fun backToWelcome() = update {
        it.copy(
            step = LoginStep.Welcome, password = "", code = "", error = null, loading = false,
            serverError = null, usernameError = null, passwordError = null,
        )
    }

    /** Every field is checked first (all errors shown at once); only then is the server contacted. */
    fun submitCredentials() {
        val s = _state.value
        if (s.loading) return
        val serverError = serverError(s.server)
        val usernameError = if (s.username.isBlank()) FieldError.Required else null
        val passwordError = if (s.password.isEmpty()) FieldError.Required else null
        val url = ServerUrl.parse(s.server)
        if (url == null || usernameError != null || passwordError != null) {
            update { it.copy(serverError = serverError, usernameError = usernameError, passwordError = passwordError) }
            return
        }
        run { signIn.start(url, s.username.trim(), s.password, deviceName.get()) }
    }

    private fun serverError(server: String): FieldError? = when {
        server.isBlank() -> FieldError.Required
        ServerUrl.parse(server) == null -> FieldError.ServerUrl
        else -> null
    }

    fun submitCode() {
        val s = _state.value
        if (s.loading) return
        val (challenge, email) = when (val step = s.step) {
            is LoginStep.Totp -> step.challenge to false
            is LoginStep.EmailCode -> step.challenge to true
            else -> return
        }
        if (s.code.isBlank()) {
            update { it.copy(codeError = FieldError.Required) }
            return
        }
        run { signIn.verify(challenge, s.code, email) }
    }

    fun resend() {
        val step = _state.value.step as? LoginStep.EmailCode ?: return
        if (_state.value.loading) return
        run { signIn.resend(step.challenge) }
    }

    fun toggleRecovery() = update { s ->
        val step = s.step as? LoginStep.Totp ?: return@update s
        s.copy(step = step.copy(recovery = !step.recovery), code = "", codeError = null, error = null)
    }

    fun onCodesNoted(value: Boolean) = update { it.copy(codesNoted = value) }

    /** The first code of the new authenticator. */
    fun submitEnrollment() {
        val s = _state.value
        val step = s.step as? LoginStep.Enrollment ?: return
        val token = step.enrollmentToken ?: return
        if (s.loading || step.setup == null) return
        if (s.code.isBlank()) {
            update { it.copy(codeError = FieldError.Required) }
            return
        }
        update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            try {
                val enrolled = signIn.enrollmentEnable(token, s.code)
                update { it.copy(loading = false, code = "", codesNoted = false, step = LoginStep.RecoveryCodes(enrolled.recoveryCodes)) }
            } catch (e: SignInException) {
                update { it.withEnrollmentError(e.error) }
            }
        }
    }

    /** The codes are noted (the box is ticked): the device signs in. */
    fun finishEnrollment() {
        val s = _state.value
        if (s.step !is LoginStep.RecoveryCodes || !s.codesNoted) return
        signIn.finishEnrollment()
        update { it.copy(step = LoginStep.Done, codesNoted = false) }
    }

    /** A wrong code is retyped; a dead or exhausted token cannot be retried: back to the password. */
    private fun LoginUiState.withEnrollmentError(error: SignInError): LoginUiState =
        if (error == SignInError.InvalidCode || error == SignInError.Unreachable || error == SignInError.Server) {
            copy(loading = false, error = error)
        } else {
            copy(loading = false, error = error, step = LoginStep.Credentials, code = "", password = "")
        }

    private fun loadSetup(token: String) {
        viewModelScope.launch {
            try {
                val setup = signIn.enrollmentSetup(token)
                update { s -> (s.step as? LoginStep.Enrollment)?.let { s.copy(step = it.copy(setup = setup)) } ?: s }
            } catch (e: SignInException) {
                update { it.withEnrollmentError(e.error) }
            }
        }
    }

    /** Back to the password step, keeping the server and the username ("Utiliser un autre compte"). */
    fun restart() = update {
        it.copy(step = LoginStep.Credentials, password = "", code = "", error = null, codeError = null, loading = false)
    }

    private fun run(call: suspend () -> SignInStep) {
        update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val next = try {
                call()
            } catch (e: SignInException) {
                update { s ->
                    // A dead challenge cannot be retried: back to the password.
                    val step = if (e.error == SignInError.TimedOut) LoginStep.Credentials else s.step
                    s.copy(loading = false, error = e.error, step = step, code = if (step != s.step) "" else s.code)
                }
                return@launch
            }
            update { s -> apply(s, next) }
            (next as? SignInStep.NeedsEnrollment)?.enrollmentToken?.let { loadSetup(it) }
        }
    }

    private fun apply(s: LoginUiState, next: SignInStep): LoginUiState {
        val base = s.copy(loading = false, error = null, code = "")
        return when (next) {
            is SignInStep.SignedIn -> base.copy(step = LoginStep.Done, password = "")
            is SignInStep.NeedsTotp -> base.copy(step = LoginStep.Totp(next.challenge), password = "")
            is SignInStep.NeedsEmailCode -> base.copy(step = LoginStep.EmailCode(next.challenge, next.emailHint), password = "")
            is SignInStep.NeedsEnrollment -> base.copy(step = LoginStep.Enrollment(next.enrollmentToken), password = "")
            is SignInStep.Enrolled -> base.copy(step = LoginStep.RecoveryCodes(next.recoveryCodes))
            is SignInStep.CodeResent -> {
                val step = s.step as? LoginStep.EmailCode
                base.copy(step = step?.copy(emailHint = next.emailHint.ifEmpty { step.emailHint }, resent = true) ?: s.step)
            }
        }
    }
}
