package io.selfhostr.plimail.feature.login

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTextField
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
    fun continueWithPassword() {}
    fun changeServer() {}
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
        override fun continueWithPassword() = viewModel.continueWithPassword()
        override fun changeServer() = viewModel.changeServer()
        override fun submitCredentials() = viewModel.submitCredentials()
        override fun submitCode() = viewModel.submitCode()
        override fun resend() = viewModel.resend()
        override fun toggleRecovery() = viewModel.toggleRecovery()
        override fun restart() = viewModel.restart()
        override fun scanQr() = onScanQr()
    }
    LoginScreen(state, actions)
}

/** The sign-in of docs/design/mobile/Main.dc.html, then the password and second factor steps in its style. */
@Composable
fun LoginScreen(state: LoginUiState, actions: LoginActions) {
    AuthFrame {
        when (val step = state.step) {
            LoginStep.Server -> ServerStep(state, actions)
            LoginStep.Credentials, LoginStep.Done -> Credentials(state, actions)
            is LoginStep.Totp -> SecondFactor(state, actions, step.recovery, email = null)
            is LoginStep.EmailCode -> SecondFactor(state, actions, recovery = false, email = step)
            LoginStep.Enrollment -> Enrollment(actions)
        }
    }
}

/** Full height column, 24 on the sides, scrollable above the keyboard. Steps put a top group and a bottom group. */
@Composable
internal fun AuthFrame(content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            val viewport = maxHeight
            Box(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
                // The first child sits at the top, the last at the bottom (the buttons), as in the mockups.
                Column(
                    modifier = Modifier.widthIn(max = 440.dp).fillMaxWidth().heightIn(min = viewport)
                        .padding(start = Space.s12, end = Space.s12, top = 72.dp, bottom = 40.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                    content = content,
                )
            }
        }
    }
}

/** Logo, "Plimail" and the line under it, centred. */
@Composable
private fun Brand(subtitle: String) {
    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.s8)) {
        Icon(PlimailIcons.Logo, contentDescription = null, modifier = Modifier.size(64.dp), tint = PlimailTheme.colors.ink)
        Text(
            "Plimail",
            modifier = Modifier.semantics { heading() },
            style = TextStyle(fontSize = FontSize.display, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
        )
        Text(subtitle, style = TextStyle(fontSize = FontSize.lg, textAlign = TextAlign.Center), color = PlimailTheme.colors.ink2)
    }
}

@Composable
private fun ColumnScope.ServerStep(state: LoginUiState, actions: LoginActions) {
    Column {
        Brand(stringResource(R.string.login_tagline))
        Spacer(Modifier.height(48.dp))
        PlimailTextField(
            value = state.server,
            onValueChange = actions::onServer,
            label = stringResource(R.string.login_server),
            placeholder = stringResource(R.string.login_server_placeholder),
            error = state.serverError?.let { stringResource(it.message()) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
            keyboardActions = KeyboardActions(onNext = { actions.continueWithPassword() }),
        )
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.login_scan_qr), onClick = actions::scanQr, icon = PlimailIcons.ScanQr)
        SecondaryButton(stringResource(R.string.login_with_password), onClick = actions::continueWithPassword)
        FootNote(stringResource(R.string.login_qr_where), modifier = Modifier.fillMaxWidth().padding(top = Space.s4), center = true)
    }
}

@Composable
private fun ColumnScope.Credentials(state: LoginUiState, actions: LoginActions) {
    Column {
        var showPassword by rememberSaveable { mutableStateOf(false) }
        Brand(stringResource(R.string.login_on_server, state.server.trim()))
        Spacer(Modifier.height(40.dp))
        Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
            PlimailTextField(
                value = state.username,
                onValueChange = actions::onUsername,
                label = stringResource(R.string.login_username),
                error = state.usernameError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next, autoCorrectEnabled = false),
                fieldModifier = Modifier.semantics { contentType = ContentType.Username },
            )
            PlimailTextField(
                value = state.password,
                onValueChange = actions::onPassword,
                label = stringResource(R.string.login_password),
                error = state.passwordError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { actions.submitCredentials() }),
                visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                fieldModifier = Modifier.semantics { contentType = ContentType.Password },
                trailing = {
                    val description = stringResource(if (showPassword) R.string.login_hide_password else R.string.login_show_password)
                    TextButton(
                        onClick = { showPassword = !showPassword },
                        modifier = Modifier.semantics { contentDescription = description },
                    ) { Text(stringResource(if (showPassword) R.string.login_hide else R.string.login_show)) }
                },
            )
            ErrorText(state.error)
        }
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.login_submit), onClick = actions::submitCredentials, loading = state.loading)
        SecondaryButton(stringResource(R.string.login_change_server), onClick = actions::changeServer, enabled = !state.loading)
    }
}

@Composable
private fun ColumnScope.SecondFactor(state: LoginUiState, actions: LoginActions, recovery: Boolean, email: LoginStep.EmailCode?) {
    Column {
        val hint = when {
            email != null && email.resent -> stringResource(R.string.second_resent, email.emailHint)
            email != null -> stringResource(R.string.second_email_hint, email.emailHint)
            recovery -> stringResource(R.string.second_recovery_hint)
            else -> stringResource(R.string.second_totp_hint)
        }
        Title(stringResource(R.string.second_title), hint)
        Spacer(Modifier.height(Space.s12))
        Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
            PlimailTextField(
                value = state.code,
                onValueChange = actions::onCode,
                label = stringResource(if (recovery) R.string.second_recovery_code else R.string.second_code),
                error = state.codeError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword,
                    imeAction = ImeAction.Done,
                    autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onDone = { actions.submitCode() }),
                fieldModifier = if (recovery) Modifier else Modifier.semantics { contentType = ContentType.SmsOtpCode },
            )
            ErrorText(state.error)
        }
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.second_submit), onClick = actions::submitCode, loading = state.loading)
        if (email != null) {
            SecondaryButton(stringResource(R.string.second_resend), onClick = actions::resend, enabled = !state.loading)
        } else {
            SecondaryButton(
                stringResource(if (recovery) R.string.second_use_totp else R.string.second_use_recovery),
                onClick = actions::toggleRecovery,
                enabled = !state.loading,
            )
        }
        TextButton(onClick = actions::restart, enabled = !state.loading, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.second_back), color = PlimailTheme.colors.ink2)
        }
    }
}

@Composable
private fun ColumnScope.Enrollment(actions: LoginActions) {
    Column {
        Title(stringResource(R.string.enroll_title), stringResource(R.string.enroll_hint))
    }
    Spacer(Modifier.height(40.dp))
    SecondaryButton(stringResource(R.string.back_to_login), onClick = actions::restart)
}

@Composable
private fun Title(title: String, hint: String) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(
            title,
            modifier = Modifier.semantics { heading() },
            style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
        )
        Text(hint, style = TextStyle(fontSize = FontSize.lg), color = PlimailTheme.colors.ink2)
    }
}

@Composable
private fun ErrorText(error: SignInError?) {
    if (error == null) return
    Text(stringResource(error.message()), color = PlimailTheme.colors.warningInk, style = TextStyle(fontSize = FontSize.base))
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
