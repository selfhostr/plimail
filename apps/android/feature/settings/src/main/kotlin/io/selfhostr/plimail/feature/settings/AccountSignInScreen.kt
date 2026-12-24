package io.selfhostr.plimail.feature.settings

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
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
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.secretClip
import kotlinx.coroutines.launch

internal const val GOOGLE_TWO_STEPS_URL = "https://myaccount.google.com/signinoptions/two-step-verification"
internal const val GOOGLE_APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords"
internal const val OUTLOOK_URL = "https://outlook.live.com/mail/"

interface AccountSignInActions {
    fun close() {}
    fun editEmail(email: String) {}
    fun next() {}
    fun choose(provider: Provider) {}

    /** One step back, or out of the screen. */
    fun back() {}
    fun useMicrosoft365() {}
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
            override fun choose(provider: Provider) = viewModel.choose(provider)
            override fun back() {
                if (!viewModel.back()) onDone()
            }
            override fun useMicrosoft365() = viewModel.useMicrosoft365()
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
    // Closing is the system's own Back.
    BackHandler(enabled = state.backTo != null, onBack = actions::back)
    SettingsSubScreen(stringResource(state.title), onBack = actions::back) {
        when (val step = state.step) {
            is SignInStep.Choice -> ChoiceStep(step, actions)
            is SignInStep.Address -> AddressStep(state.email, step, actions)
            is SignInStep.Loading -> LoadingOrError(step.error == null, step.error, actions::load)
            is SignInStep.Password -> PasswordStep(state, step, actions)
            SignInStep.Preparing -> Busy(stringResource(R.string.settings_signin_preparing))
            is SignInStep.Code -> {
                CodeStep(state, step, actions)
                WorkAccount(state, actions)
            }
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
                AnotherWay(state.repair, actions)
            }
            is SignInStep.OnWeb -> OnWebStep(state, step, actions)
            is SignInStep.Failed -> {
                FailedStep(step, actions)
                WorkAccount(state, actions)
            }
            is SignInStep.Done -> {
                Say(stringResource(if (step.repaired) R.string.settings_signin_done_again else R.string.settings_signin_done_new, step.email))
                PrimaryButton(stringResource(R.string.settings_signin_done), onClick = actions::close, modifier = Modifier.testTag("signInDone"))
            }
        }
    }
}

private val AccountSignInUiState.title: Int
    get() = when {
        repair -> R.string.settings_account_sign_in_again
        step is SignInStep.Password && step.google -> R.string.settings_signin_title_google
        step is SignInStep.OnWeb && step.provider == Provider.Google -> R.string.settings_signin_title_google
        step is SignInStep.OnWeb && step.provider == Provider.Microsoft -> R.string.settings_signin_title_microsoft
        step is SignInStep.Preparing || step is SignInStep.Code || step is SignInStep.Connecting || step is SignInStep.ImapOff ||
            step is SignInStep.NotOpened || step is SignInStep.Unavailable -> R.string.settings_signin_title_microsoft
        step is SignInStep.Failed && step.why != SignInFailure.SessionEnded -> R.string.settings_signin_title_microsoft
        else -> R.string.settings_signin_title
    }

/** Who hosts the mailbox: a whole row to press for each, in the web's order. */
@Composable
private fun ChoiceStep(step: SignInStep.Choice, actions: AccountSignInActions) {
    SettingsGroup {
        ProviderRow(stringResource(R.string.settings_signin_google), stringResource(R.string.settings_signin_google_known), step.busy, { actions.choose(Provider.Google) }) {
            Image(painterResource(R.drawable.settings_logo_google), contentDescription = null, modifier = Modifier.size(LOGO))
        }
        GroupDivider()
        ProviderRow(stringResource(R.string.settings_signin_microsoft), stringResource(R.string.settings_signin_microsoft_known), false, { actions.choose(Provider.Microsoft) }) {
            Image(painterResource(R.drawable.settings_logo_microsoft), contentDescription = null, modifier = Modifier.size(LOGO))
        }
        GroupDivider()
        ProviderRow(stringResource(R.string.settings_signin_other), stringResource(R.string.settings_signin_other_known), false, { actions.choose(Provider.Other) }) {
            Icon(Symbols.Mail, contentDescription = null, modifier = Modifier.size(LOGO), tint = PlimailTheme.colors.ink)
        }
    }
}

private val LOGO = 28.dp

/** [known]: what the provider is better known as. A screen reader says the name alone. */
@Composable
private fun ProviderRow(name: String, known: String, busy: Boolean, onClick: () -> Unit, logo: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    Box(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name }) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 72.dp).padding(horizontal = Space.s8, vertical = Space.s6).clearAndSetSemantics {},
            horizontalArrangement = Arrangement.spacedBy(Space.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            logo()
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(name, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.Medium), color = colors.ink)
                Text(known, style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
            }
            if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            else Icon(SettingsIcons.Chevron, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.ink2)
        }
    }
}

/** A work account does not take the code: Microsoft's page when the server has its own app, else who sets it up. */
@Composable
private fun WorkAccount(state: AccountSignInUiState, actions: AccountSignInActions) {
    if (!state.asksWork || state.microsoft365 == null) return
    HorizontalDivider(color = PlimailTheme.colors.line)
    val line = if (state.microsoft365) R.string.settings_signin_work_ask else R.string.settings_signin_work_line
    Text(stringResource(line), modifier = Modifier.testTag("signInWork"), style = TextStyle(fontSize = FontSize.md, lineHeight = FontSize.md * 1.45f), color = PlimailTheme.colors.ink2)
    if (state.microsoft365) {
        SecondaryButton(stringResource(R.string.settings_signin_work_go), onClick = actions::useMicrosoft365, modifier = Modifier.testTag("signInWorkGo"))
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

/** Another way for a new account; a repaired one has only its own. */
@Composable
private fun AnotherWay(repair: Boolean, actions: AccountSignInActions) {
    if (repair) SecondaryButton(stringResource(R.string.settings_signin_close), onClick = actions::close)
    else SecondaryButton(stringResource(R.string.settings_back), onClick = actions::back, modifier = Modifier.testTag("signInBack"))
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
    if (step.google && !state.repair) {
        PlimailTextField(
            f.email,
            { v -> actions.edit { it.copy(email = v) } },
            stringResource(R.string.settings_account_email),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
            fieldModifier = Modifier.testTag("signInEmail"),
        )
    } else {
        Text(state.email, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    }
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
        AnotherWay(state.repair, actions)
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
private fun CodeStep(state: AccountSignInUiState, step: SignInStep.Code, actions: AccountSignInActions) {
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
        // The address to sign in with, when one was typed; else Microsoft says which it is.
        Say(if (state.repair || state.byAddress) stringResource(R.string.settings_signin_how, state.email) else stringResource(R.string.settings_signin_how_new))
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
    val who = when (step.provider) {
        Provider.Google -> stringResource(R.string.settings_signin_your_google)
        Provider.Microsoft -> stringResource(R.string.settings_signin_your_microsoft)
        else -> state.email
    }
    Say(stringResource(R.string.settings_signin_on_web, who))
    if (step.url != null) {
        PrimaryButton(stringResource(R.string.settings_signin_open_web), onClick = { noBrowser = !links.open(step.url) }, modifier = Modifier.testTag("signInWeb"))
        if (noBrowser) Text(stringResource(R.string.settings_signin_no_browser_web), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
    }
    AnotherWay(state.repair, actions)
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
