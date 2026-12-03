package io.selfhostr.plimail.feature.login

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

/** What the sign-in screen can do; the ViewModel in the app, no-ops in screenshot tests. */
interface LoginActions {
    fun onServer(value: String) {}
    fun onUsername(value: String) {}
    fun onPassword(value: String) {}
    fun onCode(value: String) {}
    fun submitCredentials() {}
    fun submitCode() {}
    fun resend() {}
    fun toggleRecovery() {}
    fun restart() {}
    fun scanQr() {}
}

@Composable
fun LoginRoute(onScanQr: () -> Unit, viewModel: LoginViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = object : LoginActions {
        override fun onServer(value: String) = viewModel.onServer(value)
        override fun onUsername(value: String) = viewModel.onUsername(value)
        override fun onPassword(value: String) = viewModel.onPassword(value)
        override fun onCode(value: String) = viewModel.onCode(value)
        override fun submitCredentials() = viewModel.submitCredentials()
        override fun submitCode() = viewModel.submitCode()
        override fun resend() = viewModel.resend()
        override fun toggleRecovery() = viewModel.toggleRecovery()
        override fun restart() = viewModel.restart()
        override fun scanQr() = onScanQr()
    }
    LoginScreen(state, actions)
}

@Composable
fun LoginScreen(state: LoginUiState, actions: LoginActions) {
    AuthFrame {
        when (val step = state.step) {
            LoginStep.Credentials, LoginStep.Done -> Credentials(state, actions)
            is LoginStep.Totp -> SecondFactor(state, actions, step.recovery, email = null)
            is LoginStep.EmailCode -> SecondFactor(state, actions, recovery = false, email = step)
            LoginStep.Enrollment -> Enrollment(actions)
        }
    }
}

/** The centred column of the auth screens, scrollable above the keyboard. */
@Composable
internal fun AuthFrame(content: @Composable () -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(
            modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                modifier = Modifier.widthIn(max = 400.dp).fillMaxWidth().padding(horizontal = Space.s12, vertical = 48.dp),
                verticalArrangement = Arrangement.spacedBy(Space.s6),
            ) {
                Text("Plimail", style = MaterialTheme.typography.titleMedium, color = PlimailTheme.colors.ink2)
                Spacer(Modifier.height(Space.s8))
                content()
            }
        }
    }
}

@Composable
private fun Heading(title: String, hint: String) {
    Text(title, style = MaterialTheme.typography.headlineSmall)
    Text(hint, style = MaterialTheme.typography.bodyMedium, color = PlimailTheme.colors.ink2)
    Spacer(Modifier.height(Space.s4))
}

@Composable
private fun Credentials(state: LoginUiState, actions: LoginActions) {
    var showPassword by rememberSaveable { mutableStateOf(false) }
    Heading(stringResource(R.string.login_title), stringResource(R.string.login_hint))
    Field(
        value = state.server,
        onChange = actions::onServer,
        label = R.string.login_server,
        placeholder = stringResource(R.string.login_server_placeholder),
        error = state.serverError,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
    )
    Field(
        value = state.username,
        onChange = actions::onUsername,
        label = R.string.login_username,
        error = state.usernameError,
        keyboard = KeyboardOptions(imeAction = ImeAction.Next, autoCorrectEnabled = false),
        modifier = Modifier.semantics { contentType = ContentType.Username },
    )
    Field(
        value = state.password,
        onChange = actions::onPassword,
        label = R.string.login_password,
        error = state.passwordError,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        onDone = actions::submitCredentials,
        visual = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
        modifier = Modifier.semantics { contentType = ContentType.Password },
        trailing = {
            val description = stringResource(if (showPassword) R.string.login_hide_password else R.string.login_show_password)
            TextButton(
                onClick = { showPassword = !showPassword },
                modifier = Modifier.semantics { contentDescription = description },
            ) { Text(stringResource(if (showPassword) R.string.login_hide else R.string.login_show)) }
        },
    )
    ErrorText(state.error)
    PrimaryButton(stringResource(R.string.login_submit), onClick = actions::submitCredentials, loading = state.loading)
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = Space.s4)) {
        HorizontalDivider(Modifier.weight(1f))
        Text(stringResource(R.string.login_or), modifier = Modifier.padding(horizontal = Space.s6), color = PlimailTheme.colors.ink3)
        HorizontalDivider(Modifier.weight(1f))
    }
    SecondaryButton(stringResource(R.string.login_scan_qr), onClick = actions::scanQr, enabled = !state.loading)
}

@Composable
private fun SecondFactor(state: LoginUiState, actions: LoginActions, recovery: Boolean, email: LoginStep.EmailCode?) {
    val hint = when {
        email != null && email.resent -> stringResource(R.string.second_resent, email.emailHint)
        email != null -> stringResource(R.string.second_email_hint, email.emailHint)
        recovery -> stringResource(R.string.second_recovery_hint)
        else -> stringResource(R.string.second_totp_hint)
    }
    Heading(stringResource(R.string.second_title), hint)
    Field(
        value = state.code,
        onChange = actions::onCode,
        label = if (recovery) R.string.second_recovery_code else R.string.second_code,
        error = state.codeError,
        keyboard = KeyboardOptions(
            keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword,
            imeAction = ImeAction.Done,
            autoCorrectEnabled = false,
        ),
        onDone = actions::submitCode,
        modifier = if (recovery) Modifier else Modifier.semantics { contentType = ContentType.SmsOtpCode },
    )
    ErrorText(state.error)
    PrimaryButton(stringResource(R.string.second_submit), onClick = actions::submitCode, loading = state.loading)
    if (email != null) {
        TextButton(onClick = actions::resend, enabled = !state.loading) { Text(stringResource(R.string.second_resend)) }
    } else {
        TextButton(onClick = actions::toggleRecovery, enabled = !state.loading) {
            Text(stringResource(if (recovery) R.string.second_use_totp else R.string.second_use_recovery))
        }
    }
    TextButton(onClick = actions::restart, enabled = !state.loading) { Text(stringResource(R.string.second_back)) }
}

@Composable
private fun Enrollment(actions: LoginActions) {
    Heading(stringResource(R.string.enroll_title), stringResource(R.string.enroll_hint))
    SecondaryButton(stringResource(R.string.back_to_login), onClick = actions::restart)
}

@Composable
private fun Field(
    value: String,
    onChange: (String) -> Unit,
    @StringRes label: Int,
    error: FieldError?,
    keyboard: KeyboardOptions,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    onDone: (() -> Unit)? = null,
    visual: VisualTransformation = VisualTransformation.None,
    trailing: (@Composable () -> Unit)? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(stringResource(label)) },
        placeholder = placeholder?.let { { Text(it) } },
        isError = error != null,
        supportingText = error?.let { { Text(stringResource(it.message())) } },
        singleLine = true,
        keyboardOptions = keyboard,
        keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
        visualTransformation = visual,
        trailingIcon = trailing,
        shape = MaterialTheme.shapes.small,
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
private fun ErrorText(error: SignInError?) {
    if (error == null) return
    Text(stringResource(error.message()), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
}

@StringRes
internal fun FieldError.message(): Int = when (this) {
    FieldError.Required -> R.string.error_required
    FieldError.ServerUrl -> R.string.error_server_url
}

@StringRes
internal fun SignInError.message(): Int = when (this) {
    SignInError.Credentials -> R.string.error_credentials
    SignInError.InvalidCode -> R.string.error_code
    SignInError.InvalidEmailCode -> R.string.error_email_code
    SignInError.TooManyAttempts -> R.string.error_too_many
    SignInError.TimedOut -> R.string.error_timed_out
    SignInError.PasswordSignInDisabled -> R.string.error_password_off
    SignInError.TooManyDevices -> R.string.error_too_many_devices
    SignInError.SmtpDisabled -> R.string.error_smtp_off
    SignInError.ResendWait -> R.string.error_resend_wait
    SignInError.NotPlimail -> R.string.error_not_plimail
    SignInError.Unreachable -> R.string.error_unreachable
    SignInError.Server -> R.string.error_server
}
