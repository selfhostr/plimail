package io.selfhostr.plimail.feature.settings

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.ui.secretClip
import kotlinx.coroutines.launch

internal const val GOOGLE_TWO_STEPS_URL = "https://myaccount.google.com/signinoptions/two-step-verification"
internal const val GOOGLE_APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords"
internal const val OUTLOOK_URL = "https://outlook.live.com/mail/"

interface AccountSignInActions {
    fun close() {}
    fun editEmail(email: String) {}
    fun next() {}
    fun changeAddress() {}
    fun load() {}
    fun edit(change: (AccountForm) -> AccountForm) {}
    fun toggleServers() {}
    fun submit() {}
    fun restart() {}
    fun checkNow() {}
    fun retryConnection() {}
}

private fun Context.isChangingConfigurations(): Boolean {
    var c: Context? = this
    while (c is ContextWrapper) {
        if (c is Activity) return c.isChangingConfigurations
        c = c.baseContext
    }
    return false
}

@Composable
fun AccountSignInRoute(onDone: () -> Unit, viewModel: AccountSignInViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    // The window is hidden from screenshots while a secret step shows here, and shown again once this is closed. A
    // rotation is not a closing: the flag stays (in doubt it stays).
    val context = LocalContext.current
    DisposableEffect(viewModel) {
        viewModel.screenOpened()
        onDispose { if (!context.isChangingConfigurations()) viewModel.screenClosed() }
    }
    // The server is asked only while this shows, and at once on the way back from the browser.
    LifecycleStartEffect(viewModel) {
        viewModel.front(true)
        onStopOrDispose { viewModel.front(false) }
    }
    // Once the code is of no use, and once the window has the focus: back from the browser it comes after the start.
    val focused = LocalWindowInfo.current.isWindowFocused
    val waiting = state.step is SignInStep.Code
    LaunchedEffect(focused, waiting) { if (focused && !waiting) viewModel.forgetCopiedCode() }
    AccountSignInScreen(
        state,
        object : AccountSignInActions {
            override fun close() = onDone()
            override fun editEmail(email: String) = viewModel.editEmail(email)
            override fun next() = viewModel.next()
            override fun changeAddress() = viewModel.changeAddress()
            override fun load() = viewModel.load()
            override fun edit(change: (AccountForm) -> AccountForm) = viewModel.edit(change)
            override fun toggleServers() = viewModel.toggleServers()
            override fun submit() = viewModel.submit()
            override fun restart() = viewModel.restart()
            override fun checkNow() = viewModel.checkNow()
            override fun retryConnection() = viewModel.retryConnection()
        },
    )
}

/** Adds an account, or signs one in again: one step at a time, each a sentence or two and one main button. */
@Composable
fun AccountSignInScreen(state: AccountSignInUiState, actions: AccountSignInActions) {
    SettingsSubScreen(
        stringResource(if (state.repair) R.string.settings_account_sign_in_again else R.string.settings_account_add),
        onBack = actions::close,
    ) {
        when (val step = state.step) {
            is SignInStep.Address -> AddressStep(state.email, step, actions)
            is SignInStep.Loading -> LoadingOrError(step.error == null, step.error, actions::load)
            is SignInStep.Password -> PasswordStep(state, step, actions)
            SignInStep.Preparing -> Busy(stringResource(R.string.settings_signin_preparing))
            is SignInStep.Code -> CodeStep(state.email, step, actions)
            SignInStep.Connecting -> Busy(stringResource(R.string.settings_signin_connecting))
            is SignInStep.ImapOff -> ImapOffStep(step, actions)
            is SignInStep.NotOpened -> {
                Say(stringResource(R.string.settings_signin_not_opened, state.email))
                ErrorLine(step.error)
                PrimaryButton(stringResource(R.string.settings_retry), onClick = actions::retryConnection, modifier = Modifier.testTag("signInRetry"))
                SecondaryButton(stringResource(R.string.settings_signin_close), onClick = actions::close)
            }
            is SignInStep.Unavailable -> {
                Say(if (step.work) stringResource(R.string.settings_signin_work_off, state.email) else stringResource(R.string.settings_signin_personal_off))
                OtherAddress(state.repair, actions)
            }
            is SignInStep.OnWeb -> OnWebStep(state, step, actions)
            is SignInStep.Failed -> FailedStep(step, actions)
            is SignInStep.Done -> {
                Say(stringResource(if (step.repaired) R.string.settings_signin_done_again else R.string.settings_signin_done_new, step.email))
                PrimaryButton(stringResource(R.string.settings_signin_done), onClick = actions::close, modifier = Modifier.testTag("signInDone"))
            }
        }
    }
}

/** What the step says, read out when it changes. */
@Composable
private fun Say(text: String, strong: Boolean = false) = Text(
    text,
    modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    style = TextStyle(fontSize = FontSize.input, lineHeight = FontSize.input * 1.45f, fontWeight = if (strong) FontWeight.SemiBold else null),
    color = PlimailTheme.colors.ink,
)

@Composable
private fun Busy(text: String) {
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        Text(text, modifier = Modifier.weight(1f), style = TextStyle(fontSize = FontSize.base), color = PlimailTheme.colors.ink2)
    }
}

/** Another address for a new account; a repaired one has only its own. */
@Composable
private fun OtherAddress(repair: Boolean, actions: AccountSignInActions) {
    if (repair) SecondaryButton(stringResource(R.string.settings_signin_close), onClick = actions::close)
    else SecondaryButton(stringResource(R.string.settings_signin_change_address), onClick = actions::changeAddress)
}

@Composable
private fun AddressStep(email: String, step: SignInStep.Address, actions: AccountSignInActions) {
    PlimailTextField(
        email,
        actions::editEmail,
        stringResource(R.string.settings_account_email),
        error = step.error?.let { stringResource(it.message) },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
        keyboardActions = KeyboardActions(onNext = { actions.next() }),
        fieldModifier = Modifier.testTag("signInEmail"),
    )
    Text(stringResource(R.string.settings_signin_address_hint), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.ink2)
    PrimaryButton(
        stringResource(R.string.settings_signin_next),
        onClick = actions::next,
        modifier = Modifier.testTag("signInNext"),
        enabled = email.isNotBlank(),
        loading = step.busy,
    )
}

@Composable
private fun PasswordStep(state: AccountSignInUiState, step: SignInStep.Password, actions: AccountSignInActions) {
    val f = step.form
    Text(state.email, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    if (step.google) {
        Say(stringResource(R.string.settings_signin_google_intro))
        Column {
            Link(stringResource(R.string.settings_signin_google_step1), GOOGLE_TWO_STEPS_URL)
            Link(stringResource(R.string.settings_signin_google_step2), GOOGLE_APP_PASSWORDS_URL)
        }
    }
    PlimailTextField(
        f.password,
        { v -> actions.edit { it.copy(password = v) } },
        stringResource(if (step.google) R.string.settings_signin_app_password else R.string.settings_signin_password),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { actions.submit() }),
        fieldModifier = Modifier.testTag("signInPassword"),
    )
    if (step.showServers) Servers(f, actions)
    ErrorLine(step.error)
    PrimaryButton(
        stringResource(if (state.repair) R.string.settings_account_sign_in_again else R.string.settings_signin_add),
        onClick = actions::submit,
        modifier = Modifier.testTag("signInSubmit"),
        enabled = step.ready,
        loading = step.busy,
    )
    if (!step.busy) {
        if (!step.google) {
            TextButton(onClick = actions::toggleServers) {
                Text(stringResource(if (step.showServers) R.string.settings_signin_servers_hide else R.string.settings_signin_servers_show))
            }
        }
        OtherAddress(state.repair, actions)
    }
}

@Composable
private fun Servers(f: AccountForm, actions: AccountSignInActions) {
    val uri = KeyboardOptions(keyboardType = KeyboardType.Uri)
    val number = KeyboardOptions(keyboardType = KeyboardType.Number)
    val colors = PlimailTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        Text(stringResource(R.string.settings_account_imap), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        PlimailTextField(f.imapHost, { v -> actions.edit { it.copy(imapHost = v) } }, stringResource(R.string.settings_account_server), keyboardOptions = uri)
        PlimailTextField(f.imapPort, { v -> actions.edit { it.copy(imapPort = v.filter(Char::isDigit)) } }, stringResource(R.string.settings_account_port), keyboardOptions = number)
        PlimailTextField(f.user, { v -> actions.edit { it.copy(user = v) } }, stringResource(R.string.settings_account_user))
        Text(stringResource(R.string.settings_account_smtp), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        PlimailTextField(f.smtpHost, { v -> actions.edit { it.copy(smtpHost = v) } }, stringResource(R.string.settings_account_server), keyboardOptions = uri)
        PlimailTextField(f.smtpPort, { v -> actions.edit { it.copy(smtpPort = v.filter(Char::isDigit)) } }, stringResource(R.string.settings_account_port), keyboardOptions = number)
        PickerField(
            stringResource(R.string.settings_account_security),
            listOf("SSL" to "SSL/TLS", "STARTTLS" to "STARTTLS"),
            f.smtpSecurity,
            { v -> actions.edit { it.copy(smtpSecurity = v ?: "SSL") } },
        )
    }
}

/** The browser, or false without one: `openUri` throws then. */
private fun UriHandler.open(url: String): Boolean = try {
    openUri(url)
    true
} catch (_: IllegalArgumentException) {
    false
} catch (_: android.content.ActivityNotFoundException) {
    false
}

@Composable
private fun Link(label: String, url: String) {
    val links = LocalUriHandler.current
    var failed by remember { mutableStateOf(false) }
    TextButton(onClick = { failed = !links.open(url) }) { Text(label) }
    if (failed) Text(stringResource(R.string.settings_signin_no_browser, url), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
}

@Composable
private fun CodeStep(email: String, step: SignInStep.Code, actions: AccountSignInActions) {
    val colors = PlimailTheme.colors
    val links = LocalUriHandler.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val code = step.userCode
    var noBrowser by remember { mutableStateOf(false) }
    if (code == null) {
        Say(stringResource(R.string.settings_signin_code_gone))
    } else {
        var copied by remember(code) { mutableStateOf(false) }
        Say(stringResource(R.string.settings_signin_how, email))
        // Letter by letter for a screen reader: it is no word.
        val spoken = stringResource(R.string.settings_signin_code_label, code.toList().joinToString(" "))
        Text(
            code,
            modifier = Modifier.fillMaxWidth().testTag("signInCode").semantics { contentDescription = spoken },
            style = TextStyle(fontSize = 34.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.Monospace, letterSpacing = 2.sp),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        SecondaryButton(
            stringResource(if (copied) R.string.settings_signin_copied else R.string.settings_signin_copy),
            onClick = {
                scope.launch {
                    clipboard.setClipEntry(ClipEntry(secretClip(code)))
                    copied = true
                }
            },
            modifier = Modifier.testTag("signInCopy"),
        )
    }
    if (step.page != null) {
        PrimaryButton(
            stringResource(R.string.settings_signin_open),
            onClick = { noBrowser = !links.open(step.page) },
            modifier = Modifier.testTag("signInOpen"),
        )
        if (noBrowser) Text(stringResource(R.string.settings_signin_no_browser, step.page), style = TextStyle(fontSize = FontSize.md), color = colors.warningInk)
    }
    if (step.lost) {
        Say(stringResource(R.string.settings_signin_lost))
        SecondaryButton(stringResource(R.string.settings_retry), onClick = actions::checkNow, modifier = Modifier.testTag("signInCheckNow"))
    } else {
        Busy(stringResource(R.string.settings_signin_waiting))
    }
    if (code == null) SecondaryButton(stringResource(R.string.settings_signin_new_code), onClick = actions::restart)
}

@Composable
private fun ImapOffStep(step: SignInStep.ImapOff, actions: AccountSignInActions) {
    Say(stringResource(R.string.settings_signin_imap_off), strong = true)
    Say(stringResource(R.string.settings_signin_imap_how))
    Link(stringResource(R.string.settings_signin_open_outlook), OUTLOOK_URL)
    ErrorLine(step.error)
    PrimaryButton(stringResource(R.string.settings_retry), onClick = actions::retryConnection, modifier = Modifier.testTag("signInRetry"))
}

@Composable
private fun OnWebStep(state: AccountSignInUiState, step: SignInStep.OnWeb, actions: AccountSignInActions) {
    val links = LocalUriHandler.current
    var noBrowser by remember { mutableStateOf(false) }
    Say(stringResource(R.string.settings_signin_on_web, state.email))
    if (step.url != null) {
        PrimaryButton(stringResource(R.string.settings_signin_open_web), onClick = { noBrowser = !links.open(step.url) }, modifier = Modifier.testTag("signInWeb"))
        if (noBrowser) Text(stringResource(R.string.settings_signin_no_browser_web), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
    }
    OtherAddress(state.repair, actions)
}

@Composable
private fun FailedStep(step: SignInStep.Failed, actions: AccountSignInActions) {
    val named = step.why == SignInFailure.WrongAccount && step.signedInAs != null && step.expected != null
    Say(
        if (named) stringResource(R.string.settings_signin_failed_wrong_account_named, step.signedInAs.orEmpty(), step.expected.orEmpty())
        else stringResource(step.why.message),
    )
    PrimaryButton(
        stringResource(step.why.action.label),
        onClick = if (step.why.action == FailureAction.Close) actions::close else actions::restart,
        modifier = Modifier.testTag("signInFailedAction"),
    )
}
