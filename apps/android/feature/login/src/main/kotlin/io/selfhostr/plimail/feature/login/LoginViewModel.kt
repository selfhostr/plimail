package io.selfhostr.plimail.feature.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.auth.DeviceName
import io.selfhostr.plimail.core.auth.DeviceSignIn
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.auth.SignInException
import io.selfhostr.plimail.core.auth.SignInStep
import io.selfhostr.plimail.core.network.ServerUrl
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The step the sign-in screen shows. */
sealed interface LoginStep {
    data object Credentials : LoginStep
    data class Totp(val challenge: String, val recovery: Boolean = false) : LoginStep
    data class EmailCode(val challenge: String, val emailHint: String, val resent: Boolean = false) : LoginStep
    data object Enrollment : LoginStep
    data object Done : LoginStep
}

/** A field left empty or invalid, shown under it. */
enum class FieldError { Required, ServerUrl }

data class LoginUiState(
    val step: LoginStep = LoginStep.Credentials,
    val server: String = "",
    val username: String = "",
    val password: String = "",
    val code: String = "",
    val loading: Boolean = false,
    val error: SignInError? = null,
    val serverError: FieldError? = null,
    val usernameError: FieldError? = null,
    val passwordError: FieldError? = null,
    val codeError: FieldError? = null,
)

@HiltViewModel
class LoginViewModel @Inject constructor(
    private val signIn: DeviceSignIn,
    private val deviceName: DeviceName,
) : ViewModel() {
    private val _state = MutableStateFlow(LoginUiState())
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    fun onServer(value: String) = _state.update { it.copy(server = value, serverError = null, error = null) }
    fun onUsername(value: String) = _state.update { it.copy(username = value, usernameError = null, error = null) }
    fun onPassword(value: String) = _state.update { it.copy(password = value, passwordError = null, error = null) }
    fun onCode(value: String) = _state.update { it.copy(code = value, codeError = null, error = null) }

    fun submitCredentials() {
        val s = _state.value
        if (s.loading) return
        val url = ServerUrl.parse(s.server)
        val serverError = when {
            s.server.isBlank() -> FieldError.Required
            url == null -> FieldError.ServerUrl
            else -> null
        }
        val usernameError = if (s.username.isBlank()) FieldError.Required else null
        val passwordError = if (s.password.isEmpty()) FieldError.Required else null
        if (serverError != null || usernameError != null || passwordError != null) {
            _state.update { it.copy(serverError = serverError, usernameError = usernameError, passwordError = passwordError) }
            return
        }
        run { signIn.start(url!!, s.username.trim(), s.password, deviceName.get()) }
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
            _state.update { it.copy(codeError = FieldError.Required) }
            return
        }
        run { signIn.verify(challenge, s.code, email) }
    }

    fun resend() {
        val step = _state.value.step as? LoginStep.EmailCode ?: return
        if (_state.value.loading) return
        run { signIn.resend(step.challenge) }
    }

    fun toggleRecovery() = _state.update { s ->
        val step = s.step as? LoginStep.Totp ?: return@update s
        s.copy(step = step.copy(recovery = !step.recovery), code = "", codeError = null, error = null)
    }

    /** Back to the first step, keeping the server and the username. */
    fun restart() = _state.update {
        it.copy(step = LoginStep.Credentials, password = "", code = "", error = null, codeError = null, loading = false)
    }

    private fun run(call: suspend () -> SignInStep) {
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val next = try {
                call()
            } catch (e: SignInException) {
                _state.update { s ->
                    // A dead challenge cannot be retried: back to the password.
                    val step = if (e.error == SignInError.TimedOut) LoginStep.Credentials else s.step
                    s.copy(loading = false, error = e.error, step = step, code = if (step != s.step) "" else s.code)
                }
                return@launch
            }
            _state.update { s -> apply(s, next) }
        }
    }

    private fun apply(s: LoginUiState, next: SignInStep): LoginUiState {
        val base = s.copy(loading = false, error = null, code = "")
        return when (next) {
            is SignInStep.SignedIn -> base.copy(step = LoginStep.Done, password = "")
            is SignInStep.NeedsTotp -> base.copy(step = LoginStep.Totp(next.challenge), password = "")
            is SignInStep.NeedsEmailCode -> base.copy(step = LoginStep.EmailCode(next.challenge, next.emailHint), password = "")
            SignInStep.NeedsEnrollment -> base.copy(step = LoginStep.Enrollment, password = "")
            is SignInStep.CodeResent -> {
                val step = s.step as? LoginStep.EmailCode
                base.copy(step = step?.copy(emailHint = next.emailHint.ifEmpty { step.emailHint }, resent = true) ?: s.step)
            }
        }
    }
}
